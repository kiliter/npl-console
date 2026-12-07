import 'dart:convert';
import 'package:flutter/foundation.dart' hide Category;
import 'package:http/http.dart' as http;
import 'local_config.dart';
import 'contracts.dart';
import 'jwt_signer.dart';
import 'query_cache.dart';
import 'key_vault.dart';
import 'request_log_store.dart';
import 'sign_pic_reupload.dart';

/// 内存接口记录，绝不记录认证头、密钥或文件字节。
class CallLog {
  final DateTime time = DateTime.now();
  final String url, requestBody;
  final bool binary;

  /// 非默认的 Content-Type（目前仅 multipart 上传使用），为空时按 binary 推导。
  final String? contentType;
  String state = '请求中', response = '';
  int? status;
  CallLog(this.url, this.requestBody, this.binary, {this.contentType});

  /// 接口中文名，按请求路径识别；baseUrl 可能带上下文路径，故按结尾匹配，未知路径退回原始路径。
  String get label {
    final path = Uri.parse(url).path;
    if (path.endsWith(TableKind.interResult.endpoint)) return '接口结果查询';
    for (final type in Category.values) {
      if (path.endsWith(type.endpoint)) return '${type.label}查询';
    }
    if (path.endsWith(MaintenanceController.obsEndpoint)) return 'OBS 文件读取';
    if (path.endsWith(MaintenanceController.obsUploadEndpoint)) {
      return 'OBS 文件上传';
    }
    if (path.endsWith(MaintenanceController.bizDownloadEndpoint)) {
      return '全量报文下载';
    }
    if (path.endsWith(MaintenanceController.picSaveEndpoint)) {
      return '甩单签字图片补传';
    }
    if (path.endsWith(MaintenanceController.logListEndpoint)) return '日志文件列表';
    if (path.endsWith(MaintenanceController.logDownloadEndpoint)) {
      return '日志文件分片下载';
    }
    return path;
  }

  String get detail =>
      '时间：$time\n接口：$label\nURL：$url\n方法：POST\n'
      'Content-Type：${contentType ?? (binary ? 'application/x-www-form-urlencoded' : 'application/json')}\n'
      '认证：kkk / agAuthorization（不展示凭据）\n\n请求：\n$requestBody\n\n'
      '状态：$state / HTTP ${status ?? '—'}\n响应：\n$response';
}

/// 业务状态集中管理；视图与平台 I/O 分离，桌面及手机共用只读查询链路。
class MaintenanceController extends ChangeNotifier {
  static const obsEndpoint = '/test/un_look';

  /// 上传接口（TestController#upload2Obs）是危险写操作，不走只读白名单与缓存层，
  /// 由 uploadFile 独立构造 multipart 请求，且必须先完成本地备份与多级确认。
  static const obsUploadEndpoint = '/test/look';
  static const bizDownloadEndpoint = '/agapi/biz/downloadBiz';

  /// 甩单签字图片补传接口（POST /cmdjs00301/agapi/pic/save），独立连接发起，不影响主界面查询状态。
  static const picSaveEndpoint = signPicSavePath;

  /// 日志文件接口（npl-js LogFileController）：只读列表与 1.5MB 分片下载。
  static const logListEndpoint = '/log-file/list';
  static const logDownloadEndpoint = '/log-file/download';
  final http.Client Function() clientFactory;
  final String Function()? testToken;
  ConnectionSettings settings = const ConnectionSettings();
  JwtSigner? signer;
  final KeyVault keyVault;
  final RequestLogStore logStore;
  bool keyPersisted = false;
  int _keyRevision = 0;
  List<Record> works = [], linkedRecords = [];
  List<Asset> assets = [];
  List<GalleryItem> gallery = [];

  /// 画廊内单张图片状态（加载、失败、字节）原地变化时递增，
  /// 供界面按需重建画廊，而不必监听全部通知。
  int galleryRevision = 0;
  final QueryCache cache = QueryCache();
  final Map<String, Future<http.Response>> _pending = {};
  int cacheHits = 0;
  Record? work;
  Asset? asset;
  Uint8List? bytes;
  String contentType = '', message = '设置服务地址并导入密钥库，开始查询。';
  Category category = Category.work;
  final List<CallLog> logs = [];
  final List<String> failures = [];
  bool busy = false, querying = false, error = false;
  int completed = 0, total = 0, _generation = 0;
  http.Client? _client;
  MaintenanceController({
    http.Client Function()? clientFactory,
    this.testToken,
    this.keyVault = const KeyVault(),
    RequestLogStore? logStore,
  }) : clientFactory = clientFactory ?? http.Client.new,
       logStore = logStore ?? RequestLogStore();

  Future<void> restore() async {
    final revision = _keyRevision;
    // 启动即建立日志文件，可在发起第一条请求前确认实际保存位置。
    await logStore.append({
      'event': 'session_start',
      'time': DateTime.now().toIso8601String(),
    });
    try {
      final prefs = const LocalConfig();
      if (revision != _keyRevision) return;
      final raw = await prefs.getString('connection');
      if (revision != _keyRevision) return;
      if (raw != null) {
        settings = ConnectionSettings.fromJson(jsonDecode(raw) as Record);
      }
    } catch (_) {
      if (revision != _keyRevision) return;
      message = '无法读取旧设置，请重新配置服务地址。';
    }
    try {
      final saved = await keyVault.read();
      if (revision != _keyRevision) return;
      signer = saved;
      keyPersisted = saved != null;
      if (saved != null) message = '已从本地配置目录恢复密钥，可直接查询。';
    } catch (_) {
      if (revision != _keyRevision) return;
      error = true;
      message = '无法读取或迁移本地密钥，请在设置中重试；旧密钥仅在迁移验证成功后清理。';
    }
    notifyListeners();
  }

  Future<void> configure(ConnectionSettings next, JwtSigner? key) async {
    next.validate();
    _keyRevision++;
    if (key != null) await keyVault.write(key);
    final prefs = const LocalConfig();
    await prefs.setString('connection', jsonEncode(next.toJson()));
    _clearResults();
    settings = next;
    signer = key;
    keyPersisted = key != null;
    message = key == null
        ? '设置已保存，请导入密钥库。'
        : '设置已保存，密钥已存入本地 .config 目录，下次启动自动恢复。';
    notifyListeners();
  }

  /// 切换当前环境：只改变下标并持久化，同时清空结果与缓存，避免旧环境数据混入新环境。
  Future<void> selectEnvironment(int index) async {
    if (index == settings.active) return;
    final next = settings.withActive(index);
    next.validate();
    _keyRevision++;
    final prefs = const LocalConfig();
    await prefs.setString('connection', jsonEncode(next.toJson()));
    _clearResults();
    settings = next;
    message = '已切换到环境「${next.current.name}」，请重新查询。';
    notifyListeners();
  }

  /// 配置或环境变化后终止请求并清空结果，后续查询全部走新地址。
  void _clearResults() {
    _start();
    cache.clear();
    cacheHits = 0;
    works = [];
    work = null;
    linkedRecords = [];
    assets = [];
    category = Category.work;
    busy = false;
  }

  /// 用户主动移除时先删除安全条目，再停止请求并释放当前签名器。
  Future<void> removeStoredKey() async {
    _keyRevision++;
    await keyVault.delete();
    _start();
    signer = null;
    keyPersisted = false;
    cache.clear();
    cacheHits = 0;
    busy = false;
    status('已移除保存的密钥；原始密钥库文件未修改。');
  }

  /// 发起新操作即终止前一条 HTTP 连接，并以代次阻止过期结果覆盖界面。
  int _start() {
    _generation++;
    _client?.close();
    _client = clientFactory();
    busy = true;
    querying = false;
    error = false;
    bytes = null;
    asset = null;
    contentType = '';
    gallery = [];
    return _generation;
  }

  void cancel() {
    _generation++;
    _client?.close();
    _client = null;
    busy = false;
    for (final item in gallery) {
      if (item.loading) {
        item.loading = false;
        item.error = '已取消读取，可重试';
      }
    }
    galleryRevision++;
    final wasQuery = querying;
    querying = false;
    message = wasQuery ? '查询已取消，保留 $completed / $total 个已完成月份的结果。' : '文件读取已取消。';
    notifyListeners();
  }

  void reset() {
    cancel();
    works = [];
    work = null;
    assets = [];
    gallery = [];
    linkedRecords = [];
    bytes = null;
    asset = null;
    category = Category.work;
    message = '已重置，请输入查询条件。';
    completed = total = 0;
    failures.clear();
    error = false;
    notifyListeners();
  }

  /// 刷新入口显式失效缓存，日常分类切换继续复用已查到的数据。
  void clearCache() {
    cache.clear();
    cacheHits = 0;
    status('会话缓存已清空，下次查询将重新请求接口。');
  }

  String _cacheKey(String endpoint, Record body, bool binary) {
    final keys = body.keys.toList()..sort();
    return jsonEncode([
      settings.toJson(),
      endpoint,
      binary,
      {for (final key in keys) key: body[key]},
    ]);
  }

  Future<http.Response> request(
    String endpoint,
    Record body,
    int ticket, {
    bool binary = false,
    bool forceRefresh = false,
  }) async {
    if (![
      ...Category.values.map((type) => type.endpoint),
      TableKind.interResult.endpoint,
      obsEndpoint,
      bizDownloadEndpoint,
    ].contains(endpoint)) {
      throw const FormatException('拒绝调用非查询接口');
    }
    if (ticket != _generation) throw const _Cancelled();
    final key = _cacheKey(endpoint, body, binary);
    if (forceRefresh) cache.remove(key);
    final saved = forceRefresh ? null : cache.get(key);
    if (saved != null) {
      cacheHits++;
      return saved;
    }
    final pendingKey = '$ticket:$key';
    final running = _pending[pendingKey];
    if (running != null) return running;
    final future = _networkRequest(endpoint, body, ticket, binary: binary);
    _pending[pendingKey] = future;
    try {
      final response = await future;
      if (ticket != _generation) throw const _Cancelled();
      if (!binary) {
        final decoded = await _decodeRecords(response.bodyBytes);
        if (ticket != _generation) throw const _Cancelled();
        // 校验时已完成解码，交给紧随其后的 _list 一次性取用，避免同一响应重复解析。
        _decoded[response.bodyBytes] = decoded;
      } else if (response.bodyBytes.isEmpty) {
        throw const FormatException('OBS 返回空文件');
      }
      cache.put(key, response);
      return response;
    } finally {
      _pending.remove(pendingKey);
    }
  }

  /// 出口白名单同时限制方法和路径；客户端使用原生 HTTP，不经过 WebView CORS。
  Future<http.Response> _networkRequest(
    String endpoint,
    Record body,
    int ticket, {
    bool binary = false,
    http.Client? detached,
  }) async {
    // 批量修复用独立连接：主界面切换查询（_start 递增代次、关闭连接）不影响它。
    bool cancelled() => detached == null && ticket != _generation;
    if (![
      ...Category.values.map((type) => type.endpoint),
      TableKind.interResult.endpoint,
      obsEndpoint,
      bizDownloadEndpoint,
    ].contains(endpoint)) {
      throw const FormatException('拒绝调用非查询接口');
    }
    settings.validate();
    if (signer == null && testToken == null) {
      throw const FormatException('请先在设置中导入 JKS 或 PKCS#8 私钥');
    }
    if (cancelled()) throw const _Cancelled();
    final token =
        testToken?.call() ?? signer!.token(settings.loginNo, settings.channel);
    final uri = Uri.parse(
      '${settings.baseUrl.replaceAll(RegExp(r'/+$'), '')}$endpoint',
    );
    final payload = binary
        ? body.entries
              .map(
                (e) =>
                    '${Uri.encodeQueryComponent(e.key)}=${Uri.encodeQueryComponent('${e.value}')}',
              )
              .join('&')
        : jsonEncode(body);
    final log = CallLog(uri.toString(), payload, binary);
    final elapsed = Stopwatch()..start();
    _addLog(log);
    notifyListeners();
    final client = detached ?? _client!;
    try {
      final request = http.Request('POST', uri)
        ..followRedirects = false
        ..headers.addAll({
          'Content-Type': binary
              ? 'application/x-www-form-urlencoded;charset=UTF-8'
              : 'application/json',
          'kkk': token,
          'agAuthorization': token,
        })
        ..body = payload;
      final response = await http.Response.fromStream(
        await client.send(request),
      ).timeout(const Duration(seconds: 60));
      log.status = response.statusCode;
      log.response =
          binary && response.statusCode >= 200 && response.statusCode < 300
          ? '二进制文件 · ${response.bodyBytes.length} 字节 · ${response.headers['content-type'] ?? '未声明类型'}'
          : utf8.decode(response.bodyBytes, allowMalformed: true);
      if (cancelled()) throw const _Cancelled();
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw FormatException('HTTP ${response.statusCode}：$endpoint，请查看接口记录');
      }
      log.state = '成功';
      return response;
    } catch (exception) {
      log.state = cancelled() ? '已取消' : '失败';
      if (log.response.isEmpty) log.response = '请求未完成：${exception.runtimeType}';
      if (cancelled()) throw const _Cancelled();
      rethrow;
    } finally {
      elapsed.stop();
      // 完整文本用于后续字段体积分析；文件响应仅记录大小与类型，不写二进制。
      // 显式挑选字段，避免将包含 JWT 的 request.headers 序列化到磁盘。
      await _persist(
        log,
        elapsed.elapsedMilliseconds,
        binary
            ? 'application/x-www-form-urlencoded;charset=UTF-8'
            : 'application/json',
      );
      notifyListeners();
    }
  }

  /// 内存中最多保留的接口记录条数；完整记录始终追加到磁盘 JSONL，不受此限制。
  /// 长时间使用时每条记录都持有完整响应文本，不设上限会持续占用内存并加重 GC 停顿。
  static const maxMemoryLogs = 300;

  void _addLog(CallLog log) {
    logs.insert(0, log);
    if (logs.length > maxMemoryLogs) logs.removeRange(maxMemoryLogs, logs.length);
  }

  /// 显式挑选字段，避免将包含 JWT 的请求头序列化到磁盘。
  Future<void> _persist(CallLog log, int durationMs, String contentType) =>
      logStore.append({
        'event': 'request_complete',
        'time': log.time.toIso8601String(),
        'label': log.label,
        'method': 'POST',
        'url': log.url,
        'contentType': contentType,
        'requestBody': log.requestBody,
        'status': log.status,
        'state': log.state,
        'durationMs': durationMs,
        'response': log.response,
      });

  /// 日志文件接口复用同一套 JWT 与接口记录；出口只放行列表和分片下载两个只读端点。
  ({String token, CallLog log}) beginLogFileCall(
    String endpoint,
    Uri uri,
    String requestBody,
    String contentType,
  ) {
    if (![logListEndpoint, logDownloadEndpoint].contains(endpoint)) {
      throw const FormatException('拒绝调用非查询接口');
    }
    settings.validate();
    if (signer == null && testToken == null) {
      throw const FormatException('请先在设置中导入 JKS 或 PKCS#8 私钥');
    }
    final token =
        testToken?.call() ?? signer!.token(settings.loginNo, settings.channel);
    final log = CallLog(
      uri.toString(),
      requestBody,
      false,
      contentType: contentType,
    );
    _addLog(log);
    notifyListeners();
    return (token: token, log: log);
  }

  Future<void> finishLogFileCall(CallLog log, int durationMs) async {
    await _persist(log, durationMs, log.contentType ?? 'application/json');
    notifyListeners();
  }

  Future<List<Record>> _list(
    String endpoint,
    Record body,
    int ticket, {
    bool forceRefresh = false,
  }) async {
    final response = await request(
      endpoint,
      body,
      ticket,
      forceRefresh: forceRefresh,
    );
    final bodyBytes = response.bodyBytes;
    final value = _decoded[bodyBytes] ?? await _decodeRecords(bodyBytes);
    // 一次性取用：缓存命中时重新解码，保证每个调用方拿到独立的记录对象。
    _decoded[bodyBytes] = null;
    return value;
  }

  /// 已校验响应的解码结果，按响应字节对象关联，随响应释放。
  final Expando<List<Record>> _decoded = Expando('decodedRecords');

  /// 超过该大小的 JSON 在后台 isolate 解析，避免大报文阻塞界面帧。
  static const _backgroundDecodeBytes = 64 * 1024;

  static Future<List<Record>> _decodeRecords(Uint8List bytes) async =>
      bytes.length < _backgroundDecodeBytes
      ? _parseRecords(bytes)
      : await compute(_parseRecords, bytes, debugLabel: 'decodeRecords');


  /// 范围内逐月请求，部分失败保留成功月份，首屏始终要求用户明确选择工单。
  Future<void> search(
    String field,
    String value,
    String start,
    String end,
    bool range,
  ) async {
    List<Record> bodies;
    try {
      bodies = queryBodies(field, value, start, end, range);
      settings.validate();
      if (signer == null && testToken == null) {
        throw const FormatException('请先导入密钥库');
      }
    } catch (exception) {
      _fail(exception);
      return;
    }
    final ticket = _start();
    works = [];
    work = null;
    assets = [];
    linkedRecords = [];
    category = Category.work;
    total = bodies.length;
    completed = 0;
    querying = true;
    failures.clear();
    for (final body in bodies) {
      if (ticket != _generation) return;
      final month = '${body['opMonth'] ?? '单据号'}';
      message = '正在查询 $month · $completed / $total';
      notifyListeners();
      try {
        final result = await _list(Category.work.endpoint, body, ticket);
        if (ticket != _generation) return;
        final known = works.map((row) => '${row['caseNo']}').toSet();
        for (final row in result) {
          if (known.add('${row['caseNo']}')) works.add(row);
        }
      } catch (exception) {
        if (ticket != _generation) return;
        failures.add('$month：${_errorText(exception)}');
      }
      completed++;
      notifyListeners();
    }
    if (ticket != _generation) return;
    busy = querying = false;
    error = failures.isNotEmpty;
    message = '查询完成 · ${works.length} 份工单 · ${failures.length} 个查询失败。请先选择工单。';
    notifyListeners();
  }

  /// 数据查询直接复用各类别只读接口，返回原始记录交由弹层展示。
  /// 校验或请求失败时抛出 FormatException，由调用方就地展示；
  /// 正常完成与失败都会更新全局状态条，请求本身写入接口记录。
  Future<List<Record>> queryTable(TableKind table, Record body) async {
    try {
      settings.validate();
      if (signer == null && testToken == null) {
        throw const FormatException('请先导入密钥库');
      }
    } on FormatException catch (exception) {
      _fail(exception);
      rethrow;
    }
    final ticket = _start();
    message = '正在查询${table.label}…';
    notifyListeners();
    try {
      final rows = await _list(table.endpoint, body, ticket);
      if (ticket != _generation) throw const _Cancelled();
      busy = false;
      error = false;
      message = '${table.label}查询完成 · ${rows.length} 条记录。';
      notifyListeners();
      return rows;
    } catch (exception) {
      if (ticket != _generation) throw const _Cancelled();
      _fail(exception);
      throw FormatException(_errorText(exception));
    }
  }

  /// 编辑器独立加载单据；不清空查询页结果，不自动选择工单，也不执行上传。
  Future<({Record work, Uint8List bytes})> loadEditorPdf(String caseNo) async {
    caseNo = caseNo.trim();
    if (caseNo.isEmpty) throw const FormatException('请输入单据号');
    _client ??= clientFactory();
    final ticket = _generation;
    final rows = await _list(
      Category.work.endpoint,
      {'caseNo': caseNo},
      ticket,
      forceRefresh: true,
    );
    final matches = rows.where((row) => '${row['caseNo']}' == caseNo).toList();
    if (matches.length != 1) {
      throw FormatException(
        matches.isEmpty ? '未找到单据 $caseNo' : '单据号对应多条记录，请核对单据号',
      );
    }
    final selected = matches.single;
    final file = Asset.fromRecords(Category.work, [], selected).single;
    final response = await request(
      obsEndpoint,
      file.obsBody(selected, settings),
      ticket,
      binary: true,
      forceRefresh: true,
    );
    if (detectType(response.bodyBytes, 'pdf') != 'pdf') {
      throw const FormatException('单据文件不是有效 PDF，请查看接口记录');
    }
    return (work: selected, bytes: response.bodyBytes);
  }

  /// 下载全量报文（WoBizController#downloadBiz）：仅传 caseNo，服务端返回
  /// {result, data, desc, details}，result 为 0 时 data 即全量报文内容；
  /// data 是被转义的 JSON 字符串，且可能嵌套多层 {result, data} 信封，需逐层还原。
  /// 结果由调用方保存为文件；不使用 _start()，避免清空当前预览内容。
  Future<String> downloadFullBiz() async {
    final selected = work;
    if (selected == null) {
      throw const FormatException('请先选择一份工单，再下载全量报文');
    }
    try {
      settings.validate();
      if (signer == null && testToken == null) {
        throw const FormatException('请先导入密钥库');
      }
    } on FormatException catch (exception) {
      _fail(exception);
      rethrow;
    }
    final ticket = _generation;
    _client ??= clientFactory();
    busy = true;
    error = false;
    message = '正在下载全量报文…';
    notifyListeners();
    try {
      final response = await _networkRequest(bizDownloadEndpoint, {
        'caseNo': '${selected['caseNo'] ?? ''}',
      }, ticket);
      if (ticket != _generation) throw const _Cancelled();
      final decoded = jsonDecode(utf8.decode(response.bodyBytes));
      if (decoded is! Map) {
        throw const FormatException('全量报文接口未返回预期 JSON，请查看接口记录');
      }
      // 后端成功分支写数字 0，参数校验失败分支写字符串 "1"，统一按文本比较。
      if ('${decoded['result']}' != '0') {
        throw FormatException('下载全量报文失败：${decoded['desc'] ?? '服务端未说明原因'}');
      }
      // data 是被转义的 JSON 字符串，服务端可能把整包响应再嵌进 data，
      // 逐层还原：字符串且形似 JSON 就继续 decode；解出接口信封就继续取 data，
      // 直到拿到真正的报文内容；非 JSON 内容（如 XML 报文）保持原文不受影响。
      // 信封判定必须同时具备 result/data 及 desc 或 details 键，
      // 避免把业务报文自身的 result/data 字段误当信封拆掉（会导致内容缺失）。
      bool isEnvelope(Map content) =>
          content.containsKey('result') &&
          content.containsKey('data') &&
          (content.containsKey('desc') || content.containsKey('details'));
      Object? content = decoded['data'];
      // 每次解码都会去掉一层字符串/信封，不按层数提前停止；
      // 双重转义的 data 以引号开头，也必须交给 JSON 解码器处理。
      while (true) {
        if (content is String) {
          final text = content.trim();
          if (!text.startsWith('{') &&
              !text.startsWith('[') &&
              !text.startsWith('"')) {
            break;
          }
          try {
            content = jsonDecode(text);
          } catch (_) {
            break;
          }
          continue;
        }
        if (content is Map && isEnvelope(content)) {
          content = content['data'];
          continue;
        }
        break;
      }
      if (content == null) throw const FormatException('服务端返回的全量报文为空');
      // 还原出 Map/List 时重新序列化为 JSON 文本，避免 Dart toString 的伪 JSON 交给解析器。
      final data = content is String ? content : jsonEncode(content);
      if (data.isEmpty) throw const FormatException('服务端返回的全量报文为空');
      busy = false;
      error = false;
      message =
          '全量报文下载完成 · ${(utf8.encode(data).length / 1024).toStringAsFixed(1)} KB';
      notifyListeners();
      return data;
    } catch (exception) {
      if (ticket != _generation) throw const _Cancelled();
      _fail(exception);
      throw FormatException(_errorText(exception));
    }
  }

  /// 上传本地文件到 OBS（TestController#upload2Obs，POST /test/look）。
  /// 危险写操作：不经过 request() 缓存层与只读白名单，独立构造 multipart 请求；
  /// 调用方必须先完成本地备份与多级确认。成功返回，失败抛出 FormatException。
  /// 不使用 _start()，避免清空当前预览内容；日志只记录字段参数与文件名、大小，
  /// 绝不记录文件字节。
  Future<void> uploadFile(
    String fileName,
    Uint8List bytes,
    String bucketName,
    String objectName,
    String ext8, {
    bool keepView = false,
  }) async {
    if (bytes.isEmpty) throw const FormatException('所选文件为空，无法上传');
    if (bucketName.trim().isEmpty || objectName.trim().isEmpty) {
      throw const FormatException('OBS 桶与对象名不能为空');
    }
    try {
      settings.validate();
      if (signer == null && testToken == null) {
        throw const FormatException('请先导入密钥库');
      }
    } on FormatException catch (exception) {
      if (keepView) {
        error = true;
        message = _errorText(exception);
        notifyListeners();
      } else {
        _fail(exception);
      }
      rethrow;
    }
    final ticket = _generation;
    if (!keepView) {
      _client ??= clientFactory();
      busy = true;
      error = false;
      message = '正在上传 $fileName 到 OBS…';
      notifyListeners();
    }
    final token =
        testToken?.call() ?? signer!.token(settings.loginNo, settings.channel);
    final uri = Uri.parse(
      '${settings.baseUrl.replaceAll(RegExp(r'/+$'), '')}$obsUploadEndpoint',
    );
    final log = CallLog(
      uri.toString(),
      jsonEncode({
        'bucketName': bucketName,
        'objectName': objectName,
        'ext8': ext8,
        'file': '$fileName（${bytes.length} 字节）',
      }),
      true,
      contentType: 'multipart/form-data',
    );
    final elapsed = Stopwatch()..start();
    _addLog(log);
    notifyListeners();
    final detachedClient = keepView ? clientFactory() : null;
    final client = detachedClient ?? _client!;
    try {
      final request = http.MultipartRequest('POST', uri)
        ..followRedirects = false
        ..headers.addAll({'kkk': token, 'agAuthorization': token})
        ..fields.addAll({
          'bucketName': bucketName,
          'objectName': objectName,
          'ext8': ext8,
        })
        ..files.add(
          http.MultipartFile.fromBytes('file', bytes, filename: fileName),
        );
      final response = await http.Response.fromStream(
        await client.send(request),
      ).timeout(const Duration(seconds: 60));
      log.status = response.statusCode;
      log.response = utf8.decode(response.bodyBytes, allowMalformed: true);
      if (!keepView && ticket != _generation) throw const _Cancelled();
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw FormatException(
          'HTTP ${response.statusCode}：$obsUploadEndpoint，请查看接口记录',
        );
      }
      // 服务端成功返回纯文本 true；false 表示 JWT 鉴权失败或 OBS 写入失败。
      if (log.response.trim() != 'true') {
        throw const FormatException('服务端拒绝上传（返回 false），请检查鉴权配置或查看接口记录');
      }
      log.state = '成功';
      cache.remove(
        _cacheKey(obsEndpoint, {
          'bucketName': bucketName,
          'objectName': objectName,
          'ext8': ext8,
        }, true),
      );
      if (!keepView) busy = false;
      error = false;
      message = keepView
          ? '上传成功 · $bucketName / $objectName · ${(bytes.length / 1024).toStringAsFixed(1)} KB'
          : '上传成功 · $objectName · ${(bytes.length / 1024).toStringAsFixed(1)} KB';
      notifyListeners();
    } catch (exception) {
      log.state = !keepView && ticket != _generation ? '已取消' : '失败';
      if (log.response.isEmpty) log.response = '请求未完成：${exception.runtimeType}';
      if (!keepView && ticket != _generation) throw const _Cancelled();
      if (keepView) {
        error = true;
        message = _errorText(exception);
        notifyListeners();
      } else {
        _fail(exception);
      }
      throw FormatException(_errorText(exception));
    } finally {
      detachedClient?.close();
      elapsed.stop();
      await _persist(log, elapsed.elapsedMilliseconds, 'multipart/form-data');
      notifyListeners();
    }
  }

  /// 查询工单关联的图片记录（WO_PIC_INFO）；不改变主界面 busy/bytes/asset 状态，
  /// 避免弹窗期间卸载当前 PDF 阅读器或重置页码。
  Future<List<Record>> fetchWorkPictures(
    Record selectedWork, {
    bool forceRefresh = false,
  }) async {
    _ensureCredentials();
    final caseNo = '${selectedWork['caseNo'] ?? ''}'.trim();
    if (caseNo.isEmpty) {
      throw const FormatException('工单缺少单据号，无法查询关联图片');
    }
    final opMonth = '${selectedWork['opMonth'] ?? ''}'.trim();
    final body = <String, dynamic>{
      'caseNo': caseNo,
      if (opMonth.isNotEmpty) 'opMonth': opMonth,
    };
    final key = _cacheKey(Category.picture.endpoint, body, false);
    if (forceRefresh) cache.remove(key);
    final saved = forceRefresh ? null : cache.get(key);
    if (saved != null) {
      cacheHits++;
      return _decodeRecords(saved.bodyBytes);
    }
    final client = clientFactory();
    try {
      final response = await _networkRequest(
        Category.picture.endpoint,
        body,
        _generation,
        detached: client,
      );
      final records = await _decodeRecords(response.bodyBytes);
      cache.put(key, response);
      return records;
    } finally {
      client.close();
    }
  }

  // ---------------- 批量修复专用（独立连接，不影响主界面状态） ----------------

  void _ensureCredentials() {
    settings.validate();
    if (signer == null && testToken == null) {
      throw const FormatException('请先在设置中导入 JKS 或 PKCS#8 私钥');
    }
  }

  /// 只读：按受理流水（订单号）查询一个月的工单。
  Future<List<Record>> batchQueryMonth(
    String sysAccept,
    String opMonth,
    http.Client client,
  ) async {
    _ensureCredentials();
    final response = await _networkRequest(
      Category.work.endpoint,
      {'sysAccept': sysAccept, 'opMonth': opMonth},
      _generation,
      detached: client,
    );
    return _decodeRecords(response.bodyBytes);
  }

  /// 只读：下载工单当前的单据 PDF（不走缓存，备份与回读必须拿到线上最新文件）。
  Future<Uint8List> batchDownloadPdf(Record work, http.Client client) async {
    _ensureCredentials();
    final file = Asset.fromRecords(Category.work, [], work).single;
    final response = await _networkRequest(
      obsEndpoint,
      file.obsBody(work, settings),
      _generation,
      binary: true,
      detached: client,
    );
    if (detectType(response.bodyBytes, 'pdf') != 'pdf') {
      throw const FormatException('OBS 返回的不是 PDF 文件');
    }
    return response.bodyBytes;
  }

  /// 上传目标参数（与下载读取一致）。
  Record batchObsTarget(Record work) =>
      Asset.fromRecords(Category.work, [], work).single.obsBody(work, settings);

  /// 生产写操作：上传一份修复件（POST /test/look）。只由批量修复页在多重确认后逐个调用。
  /// 不抛 HTTP 错误，返回状态码与响应文本交给调用方判断并写日志；网络异常照常抛出。
  /// 接口记录只写字段参数与文件名、大小，不写文件字节与 JWT。
  Future<({int status, String body, int ms})> batchUpload(
    String fileName,
    Uint8List bytes,
    Record target,
    http.Client client,
  ) async {
    if (bytes.isEmpty) throw const FormatException('文件为空，拒绝上传');
    final bucket = '${target['bucketName'] ?? ''}'.trim(),
        object = '${target['objectName'] ?? ''}'.trim(),
        ext8 = '${target['ext8'] ?? '0'}'.trim();
    if (bucket.isEmpty || object.isEmpty) {
      throw const FormatException('OBS 桶与对象名不能为空');
    }
    _ensureCredentials();
    final token =
        testToken?.call() ?? signer!.token(settings.loginNo, settings.channel);
    final uri = Uri.parse(
      '${settings.baseUrl.replaceAll(RegExp(r'/+$'), '')}$obsUploadEndpoint',
    );
    final log = CallLog(
      uri.toString(),
      jsonEncode({
        'bucketName': bucket,
        'objectName': object,
        'ext8': ext8,
        'file': '$fileName（${bytes.length} 字节）',
      }),
      true,
      contentType: 'multipart/form-data',
    );
    final elapsed = Stopwatch()..start();
    _addLog(log);
    notifyListeners();
    try {
      final request = http.MultipartRequest('POST', uri)
        ..followRedirects = false
        ..headers.addAll({'kkk': token, 'agAuthorization': token})
        ..fields.addAll({'bucketName': bucket, 'objectName': object, 'ext8': ext8})
        ..files.add(http.MultipartFile.fromBytes('file', bytes, filename: fileName));
      final response = await http.Response.fromStream(
        await client.send(request),
      ).timeout(const Duration(seconds: 60));
      log.status = response.statusCode;
      log.response = utf8.decode(response.bodyBytes, allowMalformed: true);
      final ok = response.statusCode >= 200 &&
          response.statusCode < 300 &&
          log.response.trim() == 'true';
      log.state = ok ? '成功' : '失败';
      return (status: response.statusCode, body: log.response, ms: elapsed.elapsedMilliseconds);
    } catch (exception) {
      log.state = '失败';
      if (log.response.isEmpty) log.response = '请求未完成：${exception.runtimeType}';
      rethrow;
    } finally {
      elapsed.stop();
      await _persist(log, elapsed.elapsedMilliseconds, 'multipart/form-data');
      notifyListeners();
    }
  }

  // ---------------- 补传专用（独立连接，不影响主界面状态） ----------------

  /// 从 OBS 拉取指定桶与对象名的图片字节到内存（不走缓存、不影响主界面预览状态）。
  Future<Uint8List> downloadObsImage(
    String bucketName,
    String objectName, {
    String ext8 = '0',
  }) async {
    final bucket = bucketName.trim();
    final object = objectName.trim();
    if (bucket.isEmpty || object.isEmpty) {
      throw const FormatException('OBS 桶名与文件名不能为空');
    }
    _ensureCredentials();
    final client = clientFactory();
    try {
      final response = await _networkRequest(
        obsEndpoint,
        {
          'bucketName': bucket,
          'objectName': object,
          'ext8': ext8.trim().isEmpty ? '0' : ext8.trim(),
        },
        _generation,
        binary: true,
        detached: client,
      );
      if (response.bodyBytes.isEmpty) {
        throw const FormatException('OBS 返回空文件');
      }
      if (detectType(response.bodyBytes, 'image') != 'image') {
        throw const FormatException('OBS 返回的不是支持的图片格式，请检查桶名与文件名');
      }
      return response.bodyBytes;
    } finally {
      client.close();
    }
  }

  /// 甩单签字图片补传（POST /agapi/pic/save）。
  /// 独立连接调用，不改变主界面查询状态；接口记录对 picContent 脱敏省略以防撑爆日志。
  Future<SignPicSaveResult> saveSignPicture(SignPicSaveRequest req) async {
    req.validate();
    _ensureCredentials();
    final token =
        testToken?.call() ?? signer!.token(settings.loginNo, settings.channel);
    final uri = Uri.parse(
      '${settings.baseUrl.replaceAll(RegExp(r'/+$'), '')}$picSaveEndpoint',
    );
    final log = CallLog(uri.toString(), jsonEncode(req.toLogJson()), false);
    final elapsed = Stopwatch()..start();
    _addLog(log);
    notifyListeners();
    final client = clientFactory();
    try {
      final request = http.Request('POST', uri)
        ..followRedirects = false
        ..headers.addAll({
          'Content-Type': 'application/json',
          'kkk': token,
          'agAuthorization': token,
        })
        ..body = jsonEncode(req.toJson());
      final response = await http.Response.fromStream(
        await client.send(request),
      ).timeout(const Duration(seconds: 60));
      log.status = response.statusCode;
      final bodyText = utf8.decode(response.bodyBytes, allowMalformed: true);
      final location =
          (response.headers['location'] ?? response.headers['Location'] ?? '')
              .trim();
      log.response = location.isNotEmpty && bodyText.trim().isEmpty
          ? 'Location: $location'
          : (location.isNotEmpty
                ? 'Location: $location\n\n$bodyText'
                : bodyText);
      final result = parseSignPicSaveResponse(
        response.statusCode,
        bodyText,
        elapsed.elapsedMilliseconds,
        headers: response.headers,
      );
      log.state = result.success ? '成功' : '失败';
      error = !result.success;
      message = result.message;
      notifyListeners();
      return result;
    } catch (exception) {
      log.state = '失败';
      if (log.response.isEmpty) log.response = '请求未完成：$exception';
      error = true;
      message = _errorText(exception);
      notifyListeners();
      throw FormatException(
        exception is FormatException ? exception.message : '$exception',
      );
    } finally {
      client.close();
      elapsed.stop();
      await _persist(log, elapsed.elapsedMilliseconds, 'application/json');
      notifyListeners();
    }
  }

  void chooseWork(Record selected) {
    _start();
    work = selected;
    assets = [];
    linkedRecords = [];
    category = Category.work;
    busy = false;
    message = '已选择工单 ${selected['caseNo']}';
    notifyListeners();
  }

  void showWorks() {
    _start();
    work = null;
    assets = [];
    linkedRecords = [];
    category = Category.work;
    busy = false;
    message = '共 ${works.length} 份工单，请选择工单查看详情。';
    notifyListeners();
  }

  Future<void> selectCategory(
    Category type, {
    bool forceRefresh = false,
  }) async {
    if (busy && !querying && category == type && !forceRefresh) return;
    if (work == null) {
      message = '请先在工单列表中选择一份工单。';
      notifyListeners();
      return;
    }
    final ticket = _start();
    category = type;
    linkedRecords = [];
    assets = [];
    if (type == Category.work) {
      message = '当前工单详情';
      busy = false;
      notifyListeners();
      return;
    }
    message = '正在查询${type.label}…';
    notifyListeners();
    try {
      final rows = await _list(
        type.endpoint,
        {'caseNo': work!['caseNo'], 'opMonth': work!['opMonth']},
        ticket,
        forceRefresh: forceRefresh,
      );
      if (ticket != _generation) return;
      linkedRecords = rows;
      assets = Asset.fromRecords(type, rows, work!);
      // 报文文件列表追加「全量报文」选项；它不是 OBS 文件，
      // 选中时由 loadAsset 改走 downloadBiz 接口，默认仍加载首份留存报文。
      if (type == Category.message) {
        assets.add(
          Asset('${work!['caseNo']}_全量报文.json', '全量报文', 'fullbiz', work!),
        );
      }
      if (assets.isEmpty) {
        busy = false;
        message = '当前工单没有${type.label}';
        notifyListeners();
        return;
      }
      if (type == Category.picture || type == Category.sign) {
        await loadGallery(forceRefresh: forceRefresh);
      } else {
        await loadAsset(assets.first, forceRefresh: forceRefresh);
      }
    } catch (exception) {
      if (ticket == _generation) _fail(exception);
    }
  }

  Future<void> showPdf() => work == null
      ? Future.value()
      : loadAsset(Asset.fromRecords(Category.work, [], work!).first);
  Future<void> loadAsset(Asset next, {bool forceRefresh = false}) async {
    if (busy && asset?.name == next.name && !forceRefresh) return;
    if (work == null) return;
    // 全量报文不存 OBS，改走 downloadBiz 接口。
    if (next.kind == 'fullbiz') return loadFullBiz(next);
    final ticket = _start();
    asset = next;
    message = '正在从 OBS 读取 ${next.name}…';
    notifyListeners();
    try {
      final response = await request(
        obsEndpoint,
        next.obsBody(work!, settings),
        ticket,
        binary: true,
        forceRefresh: forceRefresh,
      );
      if (ticket != _generation) return;
      if (response.bodyBytes.isEmpty) throw const FormatException('OBS 返回空文件');
      try {
        contentType = detectType(response.bodyBytes, next.kind);
      } catch (_) {
        cache.remove(
          _cacheKey(obsEndpoint, next.obsBody(work!, settings), true),
        );
        rethrow;
      }
      bytes = response.bodyBytes;
      busy = false;
      message =
          '读取完成 · ${next.name} · ${(bytes!.length / 1024).toStringAsFixed(1)} KB';
      notifyListeners();
    } catch (exception) {
      if (ticket == _generation) _fail(exception);
    }
  }

  /// 选中「全量报文」时调用 downloadBiz 接口获取 JSON 内容，
  /// 按文本报文交给报文解析器展示；失败状态由 downloadFullBiz 写入状态条。
  Future<void> loadFullBiz(Asset next) async {
    if (work == null) return;
    final ticket = _start();
    asset = next;
    busy = true;
    message = '正在下载全量报文…';
    notifyListeners();
    try {
      final content = await downloadFullBiz();
      if (ticket != _generation) return;
      final data = Uint8List.fromList(utf8.encode(content));
      contentType = detectType(data, 'text');
      bytes = data;
      busy = false;
      message = '全量报文加载完成 · ${(data.length / 1024).toStringAsFixed(1)} KB';
      notifyListeners();
    } on FormatException {
      // downloadFullBiz 已更新状态条，此处不重复处理。
    } catch (_) {
      // 已取消或代次失效，迟到结果直接丢弃。
    }
  }

  /// 图片及签字全部放入同一画廊，最多三个并行读取，单个失败不影响其它图片。
  Future<void> loadGallery({bool forceRefresh = false}) async {
    if (work == null) return;
    final ticket = _start(), selectedWork = work!;
    final items = assets.map(GalleryItem.new).toList();
    gallery = items;
    var next = 0, done = 0;
    message = '正在读取图片 · 0 / ${items.length}';
    notifyListeners();
    Future<void> worker() async {
      while (next < items.length && ticket == _generation) {
        final item = items[next++];
        await _readGalleryItem(item, selectedWork, ticket, forceRefresh);
        if (ticket != _generation) return;
        done++;
        message = '正在读取图片 · $done / ${items.length}';
        notifyListeners();
      }
    }

    await Future.wait(
      List.generate(items.length < 3 ? items.length : 3, (_) => worker()),
    );
    if (ticket != _generation) return;
    busy = false;
    final failed = items.where((item) => item.error != null).length;
    message =
        '图片已加载 ${items.length - failed} / ${items.length} 份${failed == 0 ? '' : ' · $failed 份失败，可单独重试'}';
    notifyListeners();
  }

  Future<void> _readGalleryItem(
    GalleryItem item,
    Record selectedWork,
    int ticket,
    bool forceRefresh,
  ) async {
    try {
      final body = item.asset.obsBody(selectedWork, settings);
      final response = await request(
        obsEndpoint,
        body,
        ticket,
        binary: true,
        forceRefresh: forceRefresh,
      );
      if (ticket != _generation) return;
      item.bytes = response.bodyBytes;
      item.type = detectType(item.bytes!, 'image');
      if (item.type != 'image') item.error = '文件不是支持的图片格式，可下载后查看';
    } catch (exception) {
      if (ticket != _generation) return;
      item.error = _errorText(exception);
    } finally {
      if (ticket == _generation) item.loading = false;
      galleryRevision++;
    }
  }

  Future<void> retryImage(GalleryItem item) async {
    if (work == null || item.loading) return;
    item.loading = true;
    item.error = null;
    galleryRevision++;
    final ticket = _generation;
    _client ??= clientFactory();
    notifyListeners();
    await _readGalleryItem(item, work!, ticket, true);
    if (ticket == _generation) notifyListeners();
  }

  void _fail(Object exception) {
    busy = querying = false;
    error = true;
    message = _errorText(exception);
    notifyListeners();
  }

  String _errorText(Object exception) => exception is FormatException
      ? exception.message
      : '请求失败（${exception.runtimeType}），请检查网络、服务地址或查看接口记录。';
  void status(String value, {bool isError = false}) {
    message = value;
    error = isError;
    notifyListeners();
  }

  @override
  void dispose() {
    _generation++;
    _keyRevision++;
    _client?.close();
    cache.clear();
    super.dispose();
  }
}

class _Cancelled implements Exception {
  const _Cancelled();
}

/// 顶层函数便于 compute 在后台 isolate 执行；格式不符时抛出与原逻辑相同的提示。
List<Record> _parseRecords(Uint8List bytes) {
  final value = jsonDecode(utf8.decode(bytes));
  if (value is! List || value.any((item) => item is! Map)) {
    throw const FormatException('接口未返回预期数组，请查看接口记录');
  }
  return value.map((item) => Map<String, dynamic>.from(item as Map)).toList();
}

/// 单张图片状态，失败与加载状态均按文件独立记录。
class GalleryItem {
  final Asset asset;
  Uint8List? bytes;
  String type = 'image';
  String? error;
  bool loading = true;
  GalleryItem(this.asset);
}
