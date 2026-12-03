import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'contracts.dart';
import 'maintenance_controller.dart';

/// 超过该字节数的日志列表 JSON 放到后台 isolate 解码，避免大目录阻塞界面帧。
const _backgroundDecodeBytes = 64 * 1024;

String _baseName(String path) {
  final index = path.lastIndexOf('/');
  return index < 0 ? path : path.substring(index + 1);
}

/// 从 `host:port`（含 `[ipv6]:port`）中提取纯主机/IP，无端口时原样返回。
String _extractHost(String instance) {
  final text = instance.trim();
  if (text.isEmpty) return '';
  if (text.startsWith('[')) {
    final end = text.indexOf(']');
    return end > 1 ? text.substring(1, end) : text;
  }
  final colon = text.lastIndexOf(':');
  return colon > 0 && text.indexOf(':') == colon
      ? text.substring(0, colon)
      : text;
}

/// 顶层解码函数，便于通过 [compute] 在后台 isolate 中一次性完成 UTF-8 解码、
/// JSON 解析与实体构建，避免捕获控制器或网络客户端。
({List<LogInstance>? instances, String? error}) _parseLogListPayload(
  ({Uint8List bytes, int statusCode, String appLabel, String centerFlag}) input,
) {
  Object? decoded;
  try {
    decoded = jsonDecode(utf8.decode(input.bytes));
  } catch (_) {
    decoded = null;
  }
  final centerPrefix = input.centerFlag.isEmpty
      ? ''
      : '中心 ${input.centerFlag} ';
  if (decoded is! Map) {
    return (
      instances: null,
      error:
          '$centerPrefix${input.appLabel}日志接口未返回 JSON（HTTP ${input.statusCode}），请检查${input.appLabel}地址是否正确',
    );
  }
  if (input.statusCode != 200 || '${decoded['resultCode']}' != '0') {
    return (
      instances: null,
      error:
          '$centerPrefix${input.appLabel}日志列表查询失败：${decoded['resultDesc'] ?? 'HTTP ${input.statusCode}'}',
    );
  }
  final instances = (decoded['instances'] as List? ?? const [])
      .whereType<Map>()
      .map((item) => LogInstance.fromJson(item, centerFlag: input.centerFlag))
      .toList(growable: false);
  return (instances: instances, error: null);
}

/// 日志目录中的一个条目，字段与 npl-js LogFileEntry 一致。
class LogEntry {
  final String path, name, type, lastModified, fileKey;
  final int size;
  final bool isDir;
  LogEntry.fromJson(Map json)
    : path = '${json['path'] ?? ''}',
      name = _baseName('${json['path'] ?? ''}'),
      type = '${json['type'] ?? ''}',
      isDir = '${json['type'] ?? ''}' == 'DIR',
      size = (json['size'] as num?)?.toInt() ?? 0,
      lastModified = '${json['lastModified'] ?? ''}',
      fileKey = '${json['fileKey'] ?? ''}';
}

/// 某个副本的目录列表；status 为 OK / FAIL / TIMEOUT。
class LogInstance {
  final String instance, host, pod, status, message, title, centerFlag;
  final bool ok;
  final List<LogEntry> entries;
  LogInstance.fromJson(Map json, {this.centerFlag = ''})
    : instance = '${json['instance'] ?? ''}',
      host = _extractHost('${json['instance'] ?? ''}'),
      pod = '${json['pod'] ?? ''}',
      status = '${json['status'] ?? ''}',
      message = '${json['message'] ?? ''}',
      ok = '${json['status'] ?? ''}' == 'OK',
      title = '${json['pod'] ?? ''}'.isEmpty
          ? '${json['instance'] ?? ''}'
          : '${json['pod'] ?? ''}',
      entries = (json['entries'] as List? ?? const [])
          .whereType<Map>()
          .map(LogEntry.fromJson)
          .toList(growable: false);

  /// 单个中心列表请求失败时生成的占位副本，保证另一中心结果仍可正常展示。
  const LogInstance.centerError(this.centerFlag, this.message)
    : instance = 'center-$centerFlag',
      host = '',
      pod = '中心 $centerFlag',
      status = 'FAIL',
      title = '中心 $centerFlag',
      ok = false,
      entries = const [];

  /// 用于前端筛选与勾选的唯一键：双中心内网 IP/Pod 可能相同，须包含 centerFlag。
  String get uniqueKey => '$centerFlag|$instance';

  /// 中心标签：中心 N / 中心 Y；未指定中心时为空串。
  String get centerLabel => centerFlag.isEmpty ? '' : '中心 $centerFlag';

  /// 界面展示名称：带上中心前缀以便区分两个中心。
  String get displayTitle => centerFlag.isEmpty || title == centerLabel
      ? title
      : '$centerLabel · $title';

  /// 落盘目录/文件名前缀：双中心分别以「中心N_... / 中心Y_...」隔离，避免同名 Pod 覆盖。
  String get filePrefix =>
      centerFlag.isEmpty ? title : '中心${centerFlag}_$title';
}

/// 已写入磁盘的日志文件。
class LogDownload {
  /// 服务端返回的文件名（轮转后可能与列表不同）。
  final String fileName;
  final File file;
  final int size;
  const LogDownload(this.fileName, this.file, this.size);
}

/// 用户取消或新操作替代当前操作时抛出，界面直接忽略。
class LogCancelled implements Exception {
  const LogCancelled();
}

/// 日志文件接口客户端：列目录 + 按 offset 循环拉取 1.5MB 分片，在本机顺序拼接成完整文件。
/// 使用独立 HTTP 连接，取消时不影响工单查询；鉴权与接口记录复用 [MaintenanceController]。
class LogFileClient {
  /// 双中心标识：查询列表时并发拉取 N / Y 两个中心，下载时透传对应中心。
  static const centers = ['N', 'Y'];

  /// 文件轮转（409）后按 fileKey 重新定位的最大次数。
  static const maxRelocate = 3;
  static const _timeout = Duration(seconds: 60);
  final MaintenanceController controller;
  final LogApp app;
  http.Client? _client;
  int _generation = 0;
  LogFileClient(this.controller, this.app);

  /// 终止进行中的请求；之后的新请求使用新连接。
  void cancel() {
    _generation++;
    _client?.close();
    _client = null;
  }

  /// 并发查询双中心（centerflag=N / Y）的目录列表并合并；
  /// 单个中心失败时保留另一中心数据并以失败副本提示，两中心均失败则抛出错误。
  Future<List<LogInstance>> list(String dir) async {
    final ticket = _generation;
    // 先校验地址与基础配置，避免未配置 web 地址等场景重复发请求或被吞为单中心失败。
    app.baseUrl(controller.settings);
    controller.settings.validate();
    final outcomes = await Future.wait([
      for (final center in centers) _listCenterOutcome(dir, center, ticket),
    ]);
    if (ticket != _generation) throw const LogCancelled();
    final cancelled = outcomes.any((o) => o.cancelled);
    if (cancelled) throw const LogCancelled();
    final succeeded = outcomes.where((o) => o.error == null).toList();
    if (succeeded.isEmpty) {
      final messages = outcomes.map((o) => o.error!).toSet().join('\n');
      throw FormatException(messages);
    }
    return [
      for (final outcome in outcomes)
        if (outcome.instances != null)
          ...outcome.instances!
        else
          LogInstance.centerError(outcome.centerFlag, outcome.error!),
    ];
  }

  Future<
    ({
      String centerFlag,
      List<LogInstance>? instances,
      String? error,
      bool cancelled,
    })
  >
  _listCenterOutcome(String dir, String centerFlag, int ticket) async {
    try {
      final items = await _listCenter(dir, centerFlag, ticket);
      return (
        centerFlag: centerFlag,
        instances: items,
        error: null,
        cancelled: false,
      );
    } on LogCancelled {
      return (
        centerFlag: centerFlag,
        instances: null,
        error: null,
        cancelled: true,
      );
    } catch (e) {
      final text = e is FormatException
          ? e.message
          : '中心 $centerFlag 请求失败（${e.runtimeType}），请检查网络或查看接口记录。';
      return (
        centerFlag: centerFlag,
        instances: null,
        error: text,
        cancelled: false,
      );
    }
  }

  Future<List<LogInstance>> _listCenter(
    String dir,
    String centerFlag,
    int ticket,
  ) async {
    final response = await _send(
      MaintenanceController.logListEndpoint,
      ticket,
      query: {if (centerFlag.isNotEmpty) 'centerflag': centerFlag},
      body: jsonEncode({'dir': dir}),
      summarizeLargeJson: true,
    );
    final payload = (
      bytes: response.bodyBytes,
      statusCode: response.statusCode,
      appLabel: app.label,
      centerFlag: centerFlag,
    );
    final parsed = response.bodyBytes.length < _backgroundDecodeBytes
        ? _parseLogListPayload(payload)
        : await compute(
            _parseLogListPayload,
            payload,
            debugLabel: 'parseLogList',
          );
    if (ticket != _generation) throw const LogCancelled();
    if (parsed.error != null) throw FormatException(parsed.error!);
    return parsed.instances!;
  }

  /// 以首片返回的文件大小为目标逐片下载，每片收到后立即追加写入 [target] 旁的 `.part` 文件，
  /// 内存中最多只有当前一片；全部完成后改名为 [target]，失败或取消时删除 `.part`。
  /// 文件在下载中被轮转改名（409）时，按 fileKey 在同一副本的同一目录重新定位后从当前 offset 续传。
  Future<LogDownload> download(
    LogInstance instance,
    LogEntry entry,
    File target, {
    void Function(int done, int total)? onProgress,
  }) async {
    final ticket = _generation;
    await target.parent.create(recursive: true);
    final part = File('${target.path}.part');
    final sink = await part.open(mode: FileMode.write);
    try {
      final (fileName, size) = await _downloadTo(
        sink,
        instance,
        entry,
        ticket,
        onProgress,
      );
      await sink.close();
      if (await target.exists()) await target.delete();
      await part.rename(target.path);
      return LogDownload(fileName, target, size);
    } catch (_) {
      // 关闭失败不掩盖原始异常；残留的 .part 一并清理。
      try {
        await sink.close();
      } on FileSystemException {
        // 已关闭或句柄失效。
      }
      if (await part.exists()) await part.delete();
      rethrow;
    }
  }

  Future<(String, int)> _downloadTo(
    RandomAccessFile sink,
    LogInstance instance,
    LogEntry entry,
    int ticket,
    void Function(int done, int total)? onProgress,
  ) async {
    var path = entry.path, fileKey = entry.fileKey, fileName = entry.name;
    var offset = 0, relocations = 0;
    int? total;
    while (total == null || offset < total) {
      final response = await _send(
        MaintenanceController.logDownloadEndpoint,
        ticket,
        query: {
          'instance': instance.instance,
          'path': path,
          'offset': '$offset',
          if (fileKey.isNotEmpty) 'fileKey': fileKey,
          if (instance.centerFlag.isNotEmpty) 'centerflag': instance.centerFlag,
        },
      );
      if (response.statusCode == 409 &&
          fileKey.isNotEmpty &&
          relocations < maxRelocate) {
        relocations++;
        path = await _relocate(instance, path, fileKey, ticket);
        continue;
      }
      _checkChunk(response);
      final size = int.tryParse(response.headers['x-file-size'] ?? '');
      final at = int.tryParse(response.headers['x-chunk-offset'] ?? '');
      if (size == null || at != offset) {
        throw const FormatException('分片响应缺少文件大小或偏移，请确认网关透传 X-File-* 响应头');
      }
      total ??= size;
      if (fileKey.isEmpty) {
        fileKey = Uri.decodeQueryComponent(
          response.headers['x-file-key'] ?? '',
        );
      }
      final name = response.headers['x-file-name'];
      if (name != null && name.isNotEmpty) {
        fileName = Uri.decodeQueryComponent(name);
      }
      final bytes = response.bodyBytes;
      if (bytes.isEmpty) {
        if (offset >= total) break;
        throw FormatException('文件在下载期间被截断，已下载 $offset / $total 字节，请重新下载');
      }
      // 只取到首片确定的文件大小为止，下载期间追加的新日志不混入本次结果。
      final take = math.min(bytes.length, total - offset);
      await sink.writeFrom(bytes, 0, take);
      offset += take;
      onProgress?.call(offset, total);
    }
    return (fileName, offset);
  }

  Future<String> _relocate(
    LogInstance instance,
    String path,
    String fileKey,
    int ticket,
  ) async {
    final index = path.lastIndexOf('/');
    final dir = index < 0 ? '' : path.substring(0, index);
    final instances = await _listCenter(dir, instance.centerFlag, ticket);
    for (final item in instances) {
      if (item.instance != instance.instance) continue;
      for (final entry in item.entries) {
        if (!entry.isDir && entry.fileKey == fileKey) return entry.path;
      }
    }
    throw FormatException(
      '文件已轮转，且在 ${dir.isEmpty ? '根目录' : dir} 中找不到原文件，请刷新列表后重新下载',
    );
  }

  void _checkChunk(http.Response response) {
    if (response.statusCode != 200) {
      Object? desc;
      try {
        final decoded = jsonDecode(utf8.decode(response.bodyBytes));
        if (decoded is Map) desc = decoded['resultDesc'];
      } catch (_) {
        desc = null;
      }
      throw FormatException(
        '日志下载失败（HTTP ${response.statusCode}）：${desc ?? '服务端未说明原因，请查看接口记录'}',
      );
    }
    final type = response.headers['content-type'] ?? '';
    if (!type.startsWith('application/octet-stream')) {
      throw FormatException('下载接口未返回文件分片，请检查${app.label}地址或登录状态');
    }
  }

  Future<http.Response> _send(
    String endpoint,
    int ticket, {
    Map<String, String> query = const {},
    String? body,
    bool summarizeLargeJson = false,
  }) async {
    if (ticket != _generation) throw const LogCancelled();
    var uri = Uri.parse('${app.baseUrl(controller.settings)}$endpoint');
    if (query.isNotEmpty) uri = uri.replace(queryParameters: query);
    final contentType = body == null
        ? 'application/x-www-form-urlencoded;charset=UTF-8'
        : 'application/json';
    final call = controller.beginLogFileCall(
      endpoint,
      uri,
      body ?? jsonEncode(query),
      contentType,
    );
    final log = call.log;
    final elapsed = Stopwatch()..start();
    final client = _client ??= controller.clientFactory();
    try {
      final request = http.Request('POST', uri)
        ..followRedirects = false
        ..headers.addAll({
          'Content-Type': contentType,
          'kkk': call.token,
          'agAuthorization': call.token,
        });
      if (body != null) request.body = body;
      final streamed = await client.send(request).timeout(_timeout);
      final response = await http.Response.fromStream(
        streamed,
      ).timeout(_timeout);
      if (ticket != _generation) throw const LogCancelled();
      log.status = response.statusCode;
      final binary = (response.headers['content-type'] ?? '').startsWith(
        'application/octet-stream',
      );
      final bytes = response.bodyBytes;
      if (binary) {
        log.response =
            '日志分片 · ${bytes.length} 字节 · offset ${response.headers['x-chunk-offset'] ?? '—'} / 文件 ${response.headers['x-file-size'] ?? '—'} 字节';
      } else if (summarizeLargeJson &&
          response.statusCode == 200 &&
          bytes.length >= _backgroundDecodeBytes) {
        log.response =
            '日志列表响应 · ${(bytes.length / 1024).toStringAsFixed(1)} KB（已后台解析，跳过整段落盘以避免卡顿）';
      } else {
        log.response = utf8.decode(bytes, allowMalformed: true);
      }
      log.state = response.statusCode == 200 ? '成功' : '失败';
      return response;
    } catch (exception) {
      log.state = ticket != _generation ? '已取消' : '失败';
      if (log.response.isEmpty) log.response = '请求未完成：${exception.runtimeType}';
      if (ticket != _generation) throw const LogCancelled();
      rethrow;
    } finally {
      elapsed.stop();
      await controller.finishLogFileCall(log, elapsed.elapsedMilliseconds);
    }
  }
}
