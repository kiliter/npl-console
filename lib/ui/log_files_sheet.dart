import 'dart:io';
import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../core/contracts.dart';
import '../core/log_batch.dart';
import '../core/log_files.dart';
import '../core/maintenance_controller.dart';
import 'log_batch_dialog.dart';

enum _LogSortColumn { name, instance, ip, size, modified }

/// 解析接口返回的修改时间字符串（如 `2026-10-15 10:00:00`）。
DateTime? parseLogModifiedTime(String raw) {
  final text = raw.trim();
  if (text.isEmpty) return null;
  final normalized = text.replaceAll('/', '-').replaceFirst(' ', 'T');
  return DateTime.tryParse(normalized);
}

/// 解析用户输入的时间过滤边界：支持 `YYYY-MM-DD`、`YYYY-MM-DD HH:mm`、`YYYY-MM-DD HH:mm:ss`
/// （兼容 `/` 与 `T` 分隔）。结束边界自动补全到当天/当分/当秒末尾，避免边界日志被漏筛。
DateTime? parseLogFilterTime(String raw, {required bool isEnd}) {
  final text = raw.trim();
  if (text.isEmpty) return null;
  final match = RegExp(
    r'^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$',
  ).firstMatch(text);
  if (match == null) {
    throw const FormatException(
      '时间格式应为 YYYY-MM-DD 或 YYYY-MM-DD HH:mm（也可带秒）',
    );
  }
  final year = int.parse(match.group(1)!);
  final month = int.parse(match.group(2)!);
  final day = int.parse(match.group(3)!);
  final hasTime = match.group(4) != null;
  final hour = hasTime ? int.parse(match.group(4)!) : (isEnd ? 23 : 0);
  final minute = hasTime ? int.parse(match.group(5)!) : (isEnd ? 59 : 0);
  final hasSecond = match.group(6) != null;
  final second = hasSecond ? int.parse(match.group(6)!) : (isEnd ? 59 : 0);
  final ms = isEnd ? 999 : 0;
  if (month < 1 ||
      month > 12 ||
      day < 1 ||
      day > 31 ||
      hour > 23 ||
      minute > 59 ||
      second > 59) {
    throw FormatException('时间数值无效：$text');
  }
  final dt = DateTime(year, month, day, hour, minute, second, ms);
  // 校验日期未发生溢出（例如 2026-02-30）。
  if (dt.year != year || dt.month != month || dt.day != day) {
    throw FormatException('日期不存在：$text');
  }
  return dt;
}

/// 表格的一行数据：预先提取唯一键、小写文件名、Pod/IP 检索串、修改时间与格式化大小，渲染与筛选时不做重复计算。
class _LogRow {
  final String key;
  final LogInstance instance;
  final LogEntry entry;
  final String nameLower;
  final String podIpSearch;
  final String sizeText;
  final DateTime? modifiedAt;
  _LogRow(this.instance, this.entry, this.sizeText)
    : key = '${instance.uniqueKey}\u0000${entry.path}',
      nameLower = entry.name.toLowerCase(),
      podIpSearch = '${instance.instance} ${instance.pod}'.toLowerCase(),
      modifiedAt = parseLogModifiedTime(entry.lastModified);
}

/// 日志文件面板：浏览服务 / web 全部副本的 /usr/local/logs，
/// 以虚拟化固定行高表格展示大量文件，支持多选复选框批量下载、通配符批量下载、
/// 按副本筛选、文件名搜索、列排序与分片下载。
class LogFilesSheet extends StatefulWidget {
  final MaintenanceController controller;

  /// 测试时可注入目录选择函数；默认使用 [chooseLogFolder]。
  final Future<Directory?> Function()? folderPicker;
  const LogFilesSheet({
    super.key,
    required this.controller,
    this.folderPicker,
  });
  @override
  State<LogFilesSheet> createState() => _LogFilesSheetState();
}

class _LogFilesSheetState extends State<LogFilesSheet> {
  static const double _rowHeight = 40;
  static const double _minTableWidth = 820;
  static const double _checkboxColWidth = 38;
  static const double _instanceColWidth = 186;
  static const double _ipColWidth = 120;
  static const double _sizeColWidth = 88;
  static const double _modifiedColWidth = 148;
  static const double _actionColWidth = 52;

  LogApp app = LogApp.server;
  late LogFileClient client = LogFileClient(widget.controller, app);
  String dir = '';
  List<LogInstance>? instances;
  List<LogInstance> _okInstances = const [];
  List<LogInstance> _failedInstances = const [];
  List<_LogRow> _allRows = const [];
  List<_LogRow> _visibleRows = const [];

  /// 已勾选文件的唯一键集合；目录不可勾选。
  final Set<String> _selectedKeys = <String>{};
  int? _lastToggledIndex;

  String? _selectedInstance;
  final TextEditingController _searchController = TextEditingController();
  String _searchQuery = '';
  final TextEditingController _ipController = TextEditingController();
  String _ipQuery = '';
  DateTime? _modifiedStart;
  DateTime? _modifiedEnd;
  String? _modifiedPresetLabel;
  _LogSortColumn _sortColumn = _LogSortColumn.modified;
  bool _sortAscending = false;

  final ScrollController _verticalController = ScrollController();
  final ScrollController _horizontalController = ScrollController();

  /// 下载进度独立通知，分片回调只刷新进度条，不触发整个表格重建。
  final ValueNotifier<({String label, int done, int total})?>
  _downloadProgress = ValueNotifier(null);

  String? error;
  bool loading = false;
  bool _downloading = false;

  @override
  void initState() {
    super.initState();
    load('');
  }

  @override
  void dispose() {
    client.cancel();
    _searchController.dispose();
    _ipController.dispose();
    _verticalController.dispose();
    _horizontalController.dispose();
    _downloadProgress.dispose();
    super.dispose();
  }

  Future<Directory?> _chooseFolder() =>
      (widget.folderPicker ?? chooseLogFolder)();

  Future<void> load(String next) async {
    client.cancel();
    _downloadProgress.value = null;
    setState(() {
      dir = next;
      loading = true;
      error = null;
      instances = null;
      _okInstances = const [];
      _failedInstances = const [];
      _allRows = const [];
      _visibleRows = const [];
      _selectedKeys.clear();
      _lastToggledIndex = null;
      _downloading = false;
    });
    try {
      final result = await client.list(next);
      if (!mounted) return;
      setState(() {
        instances = result;
        _rebuildData(resetScroll: true);
      });
    } on LogCancelled {
      return;
    } catch (e) {
      if (mounted) setState(() => error = _text(e));
    }
    if (mounted) setState(() => loading = false);
  }

  void _rebuildData({bool resetScroll = false}) {
    final list = instances ?? const <LogInstance>[];
    final ok = <LogInstance>[];
    final failed = <LogInstance>[];
    final rows = <_LogRow>[];
    for (final instance in list) {
      if (instance.ok) {
        ok.add(instance);
        for (final entry in instance.entries) {
          rows.add(
            _LogRow(instance, entry, entry.isDir ? '—' : _size(entry.size)),
          );
        }
      } else {
        failed.add(instance);
      }
    }
    _okInstances = ok;
    _failedInstances = failed;
    _allRows = rows;
    if (_selectedInstance != null) {
      final keepCenter =
          _selectedInstance!.startsWith('center:') &&
          ok.any(
            (item) => item.centerFlag == _selectedInstance!.substring(7),
          );
      final keepInstance = ok.any(
        (item) => item.uniqueKey == _selectedInstance,
      );
      if (!keepCenter && !keepInstance) _selectedInstance = null;
    }
    _applyFilterAndSort(resetScroll: resetScroll);
  }

  void _applyFilterAndSort({bool resetScroll = false}) {
    final query = _searchQuery.trim().toLowerCase();
    final ipQuery = _ipQuery.trim().toLowerCase();
    final selected = _selectedInstance;
    final centerFilter =
        selected != null && selected.startsWith('center:')
        ? selected.substring(7)
        : null;
    final start = _modifiedStart;
    final end = _modifiedEnd;
    final filtered = <_LogRow>[];
    for (final row in _allRows) {
      if (centerFilter != null) {
        if (row.instance.centerFlag != centerFilter) continue;
      } else if (selected != null && row.instance.uniqueKey != selected) {
        continue;
      }
      if (query.isNotEmpty && !row.nameLower.contains(query)) continue;
      if (ipQuery.isNotEmpty && !row.podIpSearch.contains(ipQuery)) continue;
      if (start != null &&
          (row.modifiedAt == null || row.modifiedAt!.isBefore(start))) {
        continue;
      }
      if (end != null &&
          (row.modifiedAt == null || row.modifiedAt!.isAfter(end))) {
        continue;
      }
      filtered.add(row);
    }
    filtered.sort(_compareRows);
    _visibleRows = filtered;
    _lastToggledIndex = null;
    if (resetScroll && _verticalController.hasClients) {
      _verticalController.jumpTo(0);
    }
  }

  int _compareRows(_LogRow a, _LogRow b) {
    // 目录始终排在文件之前，符合文件浏览器习惯。
    if (a.entry.isDir != b.entry.isDir) return a.entry.isDir ? -1 : 1;
    int cmp;
    switch (_sortColumn) {
      case _LogSortColumn.name:
        cmp = a.nameLower.compareTo(b.nameLower);
      case _LogSortColumn.instance:
        cmp = a.instance.centerFlag.compareTo(b.instance.centerFlag);
        if (cmp == 0) cmp = a.instance.title.compareTo(b.instance.title);
      case _LogSortColumn.ip:
        cmp = a.instance.host.compareTo(b.instance.host);
        if (cmp == 0) cmp = a.instance.instance.compareTo(b.instance.instance);
      case _LogSortColumn.size:
        cmp = a.entry.size.compareTo(b.entry.size);
      case _LogSortColumn.modified:
        cmp = a.entry.lastModified.compareTo(b.entry.lastModified);
    }
    if (cmp == 0) cmp = a.nameLower.compareTo(b.nameLower);
    if (cmp == 0) cmp = a.instance.centerFlag.compareTo(b.instance.centerFlag);
    if (cmp == 0) cmp = a.instance.title.compareTo(b.instance.title);
    return _sortAscending ? cmp : -cmp;
  }

  void _toggleSort(_LogSortColumn column) {
    setState(() {
      if (_sortColumn == column) {
        _sortAscending = !_sortAscending;
      } else {
        _sortColumn = column;
        // 大小与修改时间默认降序（大文件 / 最新日志优先），名称、副本与 IP 默认升序。
        _sortAscending =
            column == _LogSortColumn.name ||
            column == _LogSortColumn.instance ||
            column == _LogSortColumn.ip;
      }
      _applyFilterAndSort(resetScroll: true);
    });
  }

  void _onSearchChanged(String value) {
    setState(() {
      _searchQuery = value;
      _applyFilterAndSort(resetScroll: true);
    });
  }

  void _onIpChanged(String value) {
    setState(() {
      _ipQuery = value;
      _applyFilterAndSort(resetScroll: true);
    });
  }

  void _onSelectInstance(String? value) {
    if (value == _selectedInstance) return;
    setState(() {
      _selectedInstance = value;
      _applyFilterAndSort(resetScroll: true);
    });
  }

  void _clearFilters() {
    _searchController.clear();
    _ipController.clear();
    setState(() {
      _searchQuery = '';
      _ipQuery = '';
      _selectedInstance = null;
      _modifiedStart = null;
      _modifiedEnd = null;
      _modifiedPresetLabel = null;
      _applyFilterAndSort(resetScroll: true);
    });
  }

  void _clearTimeFilter() {
    if (_modifiedStart == null && _modifiedEnd == null) return;
    setState(() {
      _modifiedStart = null;
      _modifiedEnd = null;
      _modifiedPresetLabel = null;
      _applyFilterAndSort(resetScroll: true);
    });
  }

  Future<void> _openTimeFilterDialog() async {
    final result = await showDialog<
      ({DateTime? start, DateTime? end, String? presetLabel})
    >(
      context: context,
      builder: (_) => _ModifiedTimeRangeDialog(
        initialStart: _modifiedStart,
        initialEnd: _modifiedEnd,
      ),
    );
    if (result == null || !mounted) return;
    setState(() {
      _modifiedStart = result.start;
      _modifiedEnd = result.end;
      _modifiedPresetLabel = result.presetLabel;
      _applyFilterAndSort(resetScroll: true);
    });
  }

  String _timeFilterLabel() {
    if (_modifiedPresetLabel != null) return _modifiedPresetLabel!;
    final start = _modifiedStart;
    final end = _modifiedEnd;
    if (start == null && end == null) return '修改时间';
    String short(DateTime dt) =>
        '${_two(dt.month)}-${_two(dt.day)} ${_two(dt.hour)}:${_two(dt.minute)}';
    if (start != null && end != null) {
      final sameDay =
          start.year == end.year &&
          start.month == end.month &&
          start.day == end.day;
      final endText = sameDay
          ? '${_two(end.hour)}:${_two(end.minute)}'
          : short(end);
      return '${short(start)} ~ $endText';
    }
    if (start != null) return '${short(start)} 起';
    return '截至 ${short(end!)}';
  }

  void switchApp(LogApp next) {
    if (next == app) return;
    client.cancel();
    app = next;
    _selectedInstance = null;
    _searchController.clear();
    _searchQuery = '';
    _ipController.clear();
    _ipQuery = '';
    client = LogFileClient(widget.controller, app);
    load('');
  }

  void _toggleRow(_LogRow row, int index) {
    if (row.entry.isDir || _downloading) return;
    final select = !_selectedKeys.contains(row.key);
    final shift = HardwareKeyboard.instance.isShiftPressed;
    setState(() {
      if (shift &&
          _lastToggledIndex != null &&
          _lastToggledIndex! < _visibleRows.length) {
        final start = math.min(_lastToggledIndex!, index);
        final end = math.max(_lastToggledIndex!, index);
        for (var i = start; i <= end; i++) {
          final item = _visibleRows[i];
          if (item.entry.isDir) continue;
          if (select) {
            _selectedKeys.add(item.key);
          } else {
            _selectedKeys.remove(item.key);
          }
        }
      } else {
        if (select) {
          _selectedKeys.add(row.key);
        } else {
          _selectedKeys.remove(row.key);
        }
      }
      _lastToggledIndex = index;
    });
  }

  void _toggleSelectAllVisible(bool selectAll) {
    if (_downloading) return;
    setState(() {
      for (final row in _visibleRows) {
        if (row.entry.isDir) continue;
        if (selectAll) {
          _selectedKeys.add(row.key);
        } else {
          _selectedKeys.remove(row.key);
        }
      }
      _lastToggledIndex = null;
    });
  }

  void _clearSelection() {
    if (_selectedKeys.isEmpty) return;
    setState(() {
      _selectedKeys.clear();
      _lastToggledIndex = null;
    });
  }

  List<_LogRow> _selectedRows() => [
    for (final row in _allRows)
      if (!row.entry.isDir && _selectedKeys.contains(row.key)) row,
  ];

  /// 先选保存目录，分片边下载边写盘；同名文件以中心与 Pod 前缀区分副本。
  Future<void> download(LogInstance instance, LogEntry entry) async {
    final folder = await _chooseFolder();
    if (folder == null || !mounted) return;
    final target = File(
      '${folder.path}${Platform.pathSeparator}${safeLogName('${instance.filePrefix}_${entry.name}')}',
    );
    client.cancel();
    final label = '${instance.displayTitle} / ${entry.name}';
    _downloadProgress.value = (label: label, done: 0, total: entry.size);
    setState(() {
      loading = false;
      error = null;
      _downloading = true;
    });
    try {
      final result = await client.download(
        instance,
        entry,
        target,
        onProgress: (value, size) {
          if (mounted) {
            _downloadProgress.value = (label: label, done: value, total: size);
          }
        },
      );
      if (!mounted) return;
      _downloadProgress.value = null;
      setState(() => _downloading = false);
      widget.controller.status(
        '日志文件已保存：${result.file.path}（${_size(result.size)}）',
      );
    } on LogCancelled {
      return;
    } catch (e) {
      if (mounted) {
        _downloadProgress.value = null;
        setState(() {
          _downloading = false;
          error = _text(e);
        });
      }
    }
  }

  /// 将勾选的多个文件顺序分片下载到同一时间戳目录（按 Pod 分子目录），单个失败继续并写入失败清单。
  Future<void> downloadSelected() async {
    final picked = _selectedRows();
    if (picked.isEmpty || _downloading) return;
    final root = await _chooseFolder();
    if (root == null || !mounted) return;
    final now = DateTime.now();
    final stamp =
        '${now.year}${_two(now.month)}${_two(now.day)}_${_two(now.hour)}${_two(now.minute)}${_two(now.second)}';
    final folder = Directory(
      '${root.path}${Platform.pathSeparator}${app.name}_logs_$stamp',
    );
    final targets = [
      for (final row in picked) LogTarget(row.instance, row.entry),
    ];
    final plannedBytes = targets.fold<int>(
      0,
      (sum, item) => sum + item.entry.size,
    );
    client.cancel();
    var currentIndex = 0;
    var doneBefore = 0;
    _downloadProgress.value = (
      label:
          '(1/${targets.length}) ${targets.first.instance.displayTitle} / ${targets.first.entry.name}',
      done: 0,
      total: plannedBytes,
    );
    setState(() {
      loading = false;
      error = null;
      _downloading = true;
    });
    try {
      final result = await downloadLogBatch(
        client,
        targets,
        folder,
        onProgress: (i, target, fileDone, _) {
          if (!mounted) return;
          while (currentIndex < i) {
            doneBefore += targets[currentIndex].entry.size;
            currentIndex++;
          }
          _downloadProgress.value = (
            label:
                '(${i + 1}/${targets.length}) ${target.instance.displayTitle} / ${target.entry.name}',
            done: doneBefore + fileDone,
            total: plannedBytes,
          );
        },
      );
      if (!mounted) return;
      _downloadProgress.value = null;
      setState(() {
        _downloading = false;
        if (result.failures.isEmpty) {
          _selectedKeys.clear();
          _lastToggledIndex = null;
        }
      });
      final failed = result.failures.isEmpty
          ? ''
          : '，${result.failures.length} 个失败（见目录内「下载失败清单.txt」）';
      widget.controller.status(
        '批量日志已保存到：${result.folder.path}（成功 ${result.succeeded} 个$failed）',
        isError: result.failures.isNotEmpty,
      );
    } on LogCancelled {
      return;
    } catch (e) {
      if (mounted) {
        _downloadProgress.value = null;
        setState(() {
          _downloading = false;
          error = _text(e);
        });
      }
    }
  }

  static String _two(int value) => value.toString().padLeft(2, '0');

  /// 批量下载复用当前目录列表与连接；关闭弹窗时会终止未完成的下载。
  Future<void> openBatch() => showDialog<void>(
    context: context,
    barrierDismissible: false,
    builder: (_) => LogBatchDialog(
      controller: widget.controller,
      client: client,
      dir: dir,
      instances: instances!,
    ),
  );

  void cancelDownload() {
    client.cancel();
    _downloadProgress.value = null;
    setState(() => _downloading = false);
  }

  String _text(Object e) =>
      e is FormatException ? e.message : '请求失败（${e.runtimeType}），请检查网络或查看接口记录。';

  static String _size(int bytes) {
    if (bytes < 1024) return '$bytes B';
    if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(1)} KB';
    return '${(bytes / 1024 / 1024).toStringAsFixed(1)} MB';
  }

  Widget _appSwitch() => Container(
    padding: const EdgeInsets.all(3),
    decoration: BoxDecoration(
      color: const Color(0xffeaf0f8),
      borderRadius: BorderRadius.circular(9),
      border: Border.all(color: const Color(0xffd8e3f0)),
    ),
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        for (final item in LogApp.values)
          GestureDetector(
            onTap: !_downloading ? () => switchApp(item) : null,
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 140),
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
              decoration: BoxDecoration(
                color: app == item ? Colors.white : Colors.transparent,
                borderRadius: BorderRadius.circular(7),
                boxShadow: app == item
                    ? const [
                        BoxShadow(
                          color: Color(0x140f172a),
                          blurRadius: 4,
                          offset: Offset(0, 1),
                        ),
                      ]
                    : null,
              ),
              child: Text(
                item.label,
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: app == item ? FontWeight.w700 : FontWeight.w600,
                  color: app == item
                      ? const Color(0xff2563eb)
                      : const Color(0xff64748b),
                ),
              ),
            ),
          ),
      ],
    ),
  );

  @override
  Widget build(BuildContext context) {
    final parts = dir.isEmpty ? <String>[] : dir.split('/');
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          padding: const EdgeInsets.fromLTRB(20, 14, 12, 14),
          decoration: const BoxDecoration(
            color: Color(0xfff5f8fc),
            border: Border(bottom: BorderSide(color: Color(0xffdde6f1))),
          ),
          child: Row(
            children: [
              Container(
                width: 34,
                height: 34,
                decoration: BoxDecoration(
                  color: const Color(0xffeaf2ff),
                  borderRadius: BorderRadius.circular(9),
                  border: Border.all(color: const Color(0xffbfdbfe)),
                ),
                child: const Icon(
                  Icons.terminal_rounded,
                  size: 18,
                  color: Color(0xff2563eb),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      '日志文件',
                      style: TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w800,
                        color: Color(0xff0f1e36),
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '环境：${widget.controller.settings.current.name} · 目录 /usr/local/logs · 覆盖双中心（N / Y）全部副本',
                      style: const TextStyle(
                        fontSize: 11,
                        color: Color(0xff64748b),
                      ),
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                ),
              ),
              Tooltip(
                message: '按文件名通配符（如 *.log）批量匹配并下载当前目录文件',
                child: OutlinedButton.icon(
                  onPressed: !_downloading && !loading && instances != null
                      ? openBatch
                      : null,
                  icon: const Icon(
                    Icons.filter_alt_outlined,
                    size: 16,
                  ),
                  label: const Text('通配符下载'),
                  style: OutlinedButton.styleFrom(
                    backgroundColor: Colors.white,
                    foregroundColor: const Color(0xff2563eb),
                    side: const BorderSide(color: Color(0xffbfdbfe)),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 12,
                      vertical: 8,
                    ),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(8),
                    ),
                    textStyle: const TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 4),
              IconButton(
                tooltip: '刷新',
                onPressed: !_downloading ? () => load(dir) : null,
                icon: const Icon(Icons.refresh, size: 18),
              ),
              IconButton(
                tooltip: '关闭',
                onPressed: () => Navigator.pop(context),
                icon: const Icon(Icons.close, size: 18),
              ),
            ],
          ),
        ),
        Expanded(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(20, 12, 20, 14),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    _appSwitch(),
                    const SizedBox(width: 12),
                    Expanded(
                      child: SingleChildScrollView(
                        scrollDirection: Axis.horizontal,
                        child: Row(
                          children: [
                            TextButton(
                              onPressed: !_downloading ? () => load('') : null,
                              style: TextButton.styleFrom(
                                minimumSize: const Size(0, 32),
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 8,
                                ),
                              ),
                              child: const Text('logs'),
                            ),
                            for (var i = 0; i < parts.length; i++) ...[
                              const Icon(
                                Icons.chevron_right,
                                size: 16,
                                color: Color(0xff94a3b8),
                              ),
                              TextButton(
                                onPressed: !_downloading
                                    ? () => load(
                                        parts.sublist(0, i + 1).join('/'),
                                      )
                                    : null,
                                style: TextButton.styleFrom(
                                  minimumSize: const Size(0, 32),
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 8,
                                  ),
                                ),
                                child: Text(parts[i]),
                              ),
                            ],
                          ],
                        ),
                      ),
                    ),
                  ],
                ),
                if (instances != null && instances!.isNotEmpty) ...[
                  const SizedBox(height: 10),
                  _toolbar(),
                ],
                if (_selectedKeys.isNotEmpty) ...[
                  const SizedBox(height: 8),
                  _selectionBar(),
                ],
                if (_failedInstances.isNotEmpty) ...[
                  const SizedBox(height: 8),
                  _failedBanner(),
                ],
                ValueListenableBuilder<({String label, int done, int total})?>(
                  valueListenable: _downloadProgress,
                  builder: (_, state, _) =>
                      state == null ? const SizedBox.shrink() : _progress(state),
                ),
                if (error != null)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    child: SelectableText(
                      error!,
                      style: const TextStyle(color: Colors.red),
                    ),
                  ),
                const SizedBox(height: 10),
                Expanded(child: RepaintBoundary(child: _body())),
              ],
            ),
          ),
        ),
      ],
    );
  }

  Widget _toolbar() {
    final hasTimeFilter = _modifiedStart != null || _modifiedEnd != null;
    final filtered =
        _selectedInstance != null ||
        _searchQuery.trim().isNotEmpty ||
        _ipQuery.trim().isNotEmpty ||
        hasTimeFilter;
    final countText = filtered
        ? '匹配 ${_visibleRows.length} / ${_allRows.length} 项'
        : '共 ${_allRows.length} 项';
    return LayoutBuilder(
      builder: (_, constraints) {
        final compact = constraints.maxWidth < 760;
        final veryNarrow = constraints.maxWidth < 480;
        final instanceFilter = Container(
          height: 34,
          padding: const EdgeInsets.symmetric(horizontal: 10),
          decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.circular(8),
            border: Border.all(color: const Color(0xffd8e3f0)),
          ),
          child: DropdownButtonHideUnderline(
            child: DropdownButton<String?>(
              key: const ValueKey('log-instance-filter'),
              value: _selectedInstance,
              isDense: true,
              isExpanded: true,
              icon: const Icon(
                Icons.keyboard_arrow_down_rounded,
                size: 18,
                color: Color(0xff64748b),
              ),
              style: const TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w600,
                color: Color(0xff0f1e36),
              ),
              items: [
                DropdownMenuItem<String?>(
                  value: null,
                  child: Text(
                    '全部副本（${_okInstances.length} 个正常 · ${_allRows.length} 项）',
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                for (final center in LogFileClient.centers)
                  if (_okInstances.any((item) => item.centerFlag == center))
                    DropdownMenuItem<String?>(
                      value: 'center:$center',
                      child: Text(
                        '仅中心 $center（${_okInstances.where((item) => item.centerFlag == center).length} 个副本 · ${_allRows.where((row) => row.instance.centerFlag == center).length} 项）',
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                for (final item in _okInstances)
                  DropdownMenuItem<String?>(
                    value: item.uniqueKey,
                    child: Text(
                      item.host.isNotEmpty && item.host != item.title
                          ? '${item.displayTitle} · ${item.host}（${item.entries.length} 项）'
                          : '${item.displayTitle}（${item.entries.length} 项）',
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
              ],
              onChanged: _onSelectInstance,
            ),
          ),
        );
        final searchBox = SizedBox(
          height: 34,
          child: TextField(
            key: const ValueKey('log-search-input'),
            controller: _searchController,
            onChanged: _onSearchChanged,
            autocorrect: false,
            enableSuggestions: false,
            style: const TextStyle(fontSize: 12, color: Color(0xff0f1e36)),
            decoration: InputDecoration(
              hintText: '搜索文件名…',
              hintStyle: const TextStyle(
                fontSize: 12,
                color: Color(0xff94a3b8),
              ),
              isDense: true,
              filled: true,
              fillColor: Colors.white,
              contentPadding: const EdgeInsets.symmetric(
                horizontal: 10,
                vertical: 8,
              ),
              prefixIcon: const Icon(
                Icons.search,
                size: 16,
                color: Color(0xff64748b),
              ),
              prefixIconConstraints: const BoxConstraints(
                minWidth: 32,
                minHeight: 32,
              ),
              suffixIcon: _searchQuery.isEmpty
                  ? null
                  : IconButton(
                      tooltip: '清空搜索',
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(
                        minWidth: 28,
                        minHeight: 28,
                      ),
                      icon: const Icon(
                        Icons.close,
                        size: 14,
                        color: Color(0xff64748b),
                      ),
                      onPressed: () {
                        _searchController.clear();
                        _onSearchChanged('');
                      },
                    ),
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(8),
                borderSide: const BorderSide(color: Color(0xffd8e3f0)),
              ),
              enabledBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(8),
                borderSide: const BorderSide(color: Color(0xffd8e3f0)),
              ),
              focusedBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(8),
                borderSide: const BorderSide(color: Color(0xff2563eb)),
              ),
            ),
          ),
        );
        final ipFilterBox = SizedBox(
          height: 34,
          child: TextField(
            key: const ValueKey('log-ip-input'),
            controller: _ipController,
            onChanged: _onIpChanged,
            autocorrect: false,
            enableSuggestions: false,
            style: const TextStyle(
              fontFamily: 'Menlo',
              fontSize: 12,
              color: Color(0xff0f1e36),
            ),
            decoration: InputDecoration(
              hintText: '过滤 Pod IP…',
              hintStyle: const TextStyle(
                fontFamily: '.AppleSystemUIFont',
                fontSize: 12,
                color: Color(0xff94a3b8),
              ),
              isDense: true,
              filled: true,
              fillColor: Colors.white,
              contentPadding: const EdgeInsets.symmetric(
                horizontal: 10,
                vertical: 8,
              ),
              prefixIcon: const Icon(
                Icons.dns_outlined,
                size: 15,
                color: Color(0xff64748b),
              ),
              prefixIconConstraints: const BoxConstraints(
                minWidth: 30,
                minHeight: 32,
              ),
              suffixIcon: _ipQuery.isEmpty
                  ? null
                  : IconButton(
                      key: const ValueKey('log-ip-clear'),
                      tooltip: '清空 Pod IP 过滤',
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(
                        minWidth: 28,
                        minHeight: 28,
                      ),
                      icon: const Icon(
                        Icons.close,
                        size: 14,
                        color: Color(0xff64748b),
                      ),
                      onPressed: () {
                        _ipController.clear();
                        _onIpChanged('');
                      },
                    ),
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(8),
                borderSide: const BorderSide(color: Color(0xffd8e3f0)),
              ),
              enabledBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(8),
                borderSide: const BorderSide(color: Color(0xffd8e3f0)),
              ),
              focusedBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(8),
                borderSide: const BorderSide(color: Color(0xff2563eb)),
              ),
            ),
          ),
        );
        final timeFilter = Container(
          height: 34,
          decoration: BoxDecoration(
            color: hasTimeFilter ? const Color(0xffeff6ff) : Colors.white,
            borderRadius: BorderRadius.circular(8),
            border: Border.all(
              color: hasTimeFilter
                  ? const Color(0xff93c5fd)
                  : const Color(0xffd8e3f0),
            ),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              InkWell(
                key: const ValueKey('log-time-filter'),
                onTap: _openTimeFilterDialog,
                borderRadius: BorderRadius.horizontal(
                  left: const Radius.circular(7),
                  right: Radius.circular(hasTimeFilter ? 0 : 7),
                ),
                child: Padding(
                  padding: EdgeInsets.fromLTRB(
                    10,
                    0,
                    hasTimeFilter ? 6 : 10,
                    0,
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(
                        Icons.schedule_rounded,
                        size: 15,
                        color: hasTimeFilter
                            ? const Color(0xff2563eb)
                            : const Color(0xff64748b),
                      ),
                      const SizedBox(width: 6),
                      ConstrainedBox(
                        constraints: const BoxConstraints(maxWidth: 168),
                        child: Text(
                          _timeFilterLabel(),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.w600,
                            color: hasTimeFilter
                                ? const Color(0xff1d4ed8)
                                : const Color(0xff475569),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              if (hasTimeFilter)
                Tooltip(
                  message: '清空修改时间过滤',
                  child: InkWell(
                    key: const ValueKey('log-time-clear'),
                    onTap: _clearTimeFilter,
                    borderRadius: const BorderRadius.horizontal(
                      right: Radius.circular(7),
                    ),
                    child: const Padding(
                      padding: EdgeInsets.symmetric(horizontal: 6, vertical: 8),
                      child: Icon(
                        Icons.close,
                        size: 14,
                        color: Color(0xff2563eb),
                      ),
                    ),
                  ),
                ),
            ],
          ),
        );
        final countBadge = Container(
          height: 34,
          alignment: Alignment.center,
          padding: const EdgeInsets.symmetric(horizontal: 10),
          decoration: BoxDecoration(
            color: const Color(0xfff5f8fc),
            borderRadius: BorderRadius.circular(8),
            border: Border.all(color: const Color(0xffdde6f1)),
          ),
          child: Text(
            countText,
            key: const ValueKey('log-row-count'),
            style: const TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w600,
              color: Color(0xff475569),
            ),
          ),
        );

        if (compact) {
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Expanded(child: instanceFilter),
                  const SizedBox(width: 8),
                  countBadge,
                ],
              ),
              const SizedBox(height: 8),
              if (veryNarrow) ...[
                Row(
                  children: [
                    Expanded(child: searchBox),
                    const SizedBox(width: 8),
                    Expanded(child: ipFilterBox),
                  ],
                ),
                const SizedBox(height: 8),
                Align(alignment: Alignment.centerLeft, child: timeFilter),
              ] else
                Row(
                  children: [
                    Expanded(child: searchBox),
                    const SizedBox(width: 8),
                    SizedBox(width: 156, child: ipFilterBox),
                    const SizedBox(width: 8),
                    timeFilter,
                  ],
                ),
            ],
          );
        }
        return Row(
          children: [
            SizedBox(width: 196, child: instanceFilter),
            const SizedBox(width: 8),
            Expanded(child: searchBox),
            const SizedBox(width: 8),
            SizedBox(width: 156, child: ipFilterBox),
            const SizedBox(width: 8),
            timeFilter,
            const SizedBox(width: 8),
            countBadge,
          ],
        );
      },
    );
  }

  Widget _selectionBar() {
    var totalBytes = 0;
    for (final row in _allRows) {
      if (!row.entry.isDir && _selectedKeys.contains(row.key)) {
        totalBytes += row.entry.size;
      }
    }
    return Container(
      key: const ValueKey('log-selection-bar'),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      decoration: BoxDecoration(
        color: const Color(0xffeff6ff),
        borderRadius: BorderRadius.circular(9),
        border: Border.all(color: const Color(0xffbfdbfe)),
      ),
      child: Row(
        children: [
          const Icon(
            Icons.check_circle_outline_rounded,
            size: 16,
            color: Color(0xff2563eb),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              '已选 ${_selectedKeys.length} 个文件 · 合计 ${_size(totalBytes)}',
              style: const TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w700,
                color: Color(0xff1e3a8a),
              ),
              overflow: TextOverflow.ellipsis,
            ),
          ),
          TextButton(
            onPressed: _downloading ? null : _clearSelection,
            style: TextButton.styleFrom(
              minimumSize: const Size(0, 30),
              padding: const EdgeInsets.symmetric(horizontal: 10),
              textStyle: const TextStyle(fontSize: 12),
            ),
            child: const Text('清空选择'),
          ),
          const SizedBox(width: 6),
          FilledButton.icon(
            key: const ValueKey('log-download-selected'),
            onPressed: _downloading ? null : downloadSelected,
            icon: const Icon(Icons.download_for_offline_outlined, size: 15),
            label: Text('下载已选 (${_selectedKeys.length})'),
            style: FilledButton.styleFrom(
              backgroundColor: const Color(0xff2563eb),
              foregroundColor: Colors.white,
              minimumSize: const Size(0, 30),
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(7),
              ),
              textStyle: const TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _failedBanner() => Container(
    width: double.infinity,
    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
    decoration: BoxDecoration(
      color: const Color(0xfffef2f2),
      borderRadius: BorderRadius.circular(9),
      border: Border.all(color: const Color(0xfffecaca)),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        for (var i = 0; i < _failedInstances.length; i++) ...[
          if (i > 0) const SizedBox(height: 4),
          Row(
            children: [
              const Icon(
                Icons.error_outline,
                size: 15,
                color: Color(0xffdc2626),
              ),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  _failedInstances[i].instance ==
                          'center-${_failedInstances[i].centerFlag}'
                      ? '${_failedInstances[i].displayTitle} · ${_failedInstances[i].status} · ${_failedInstances[i].message}'
                      : '${_failedInstances[i].displayTitle}（${_failedInstances[i].instance}）· ${_failedInstances[i].status} · ${_failedInstances[i].message}',
                  style: const TextStyle(
                    fontSize: 12,
                    color: Color(0xffb91c1c),
                    fontWeight: FontWeight.w500,
                  ),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ],
          ),
        ],
      ],
    ),
  );

  Widget _progress(({String label, int done, int total}) state) => Padding(
    padding: const EdgeInsets.only(top: 8),
    child: Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        color: const Color(0xfff5f8fc),
        borderRadius: BorderRadius.circular(9),
        border: Border.all(color: const Color(0xffbfdbfe)),
      ),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '正在下载 ${state.label} · ${_size(state.done)} / ${_size(state.total)}',
                  style: const TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                    color: Color(0xff0f1e36),
                  ),
                  overflow: TextOverflow.ellipsis,
                ),
                const SizedBox(height: 6),
                LinearProgressIndicator(
                  value: state.total > 0
                      ? (state.done / state.total).clamp(0.0, 1.0)
                      : null,
                ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          TextButton(onPressed: cancelDownload, child: const Text('取消')),
        ],
      ),
    ),
  );

  Widget _body() {
    if (loading) return const Center(child: CircularProgressIndicator());
    final list = instances;
    if (list == null) return const SizedBox.shrink();
    if (list.isEmpty) return const Center(child: Text('注册中心未返回副本'));
    if (_allRows.isEmpty) {
      return Center(
        child: Text(
          _okInstances.isEmpty ? '全部副本查询失败，请查看上方异常信息' : '空目录',
          style: const TextStyle(color: Color(0xff7f91ab)),
        ),
      );
    }

    return ClipRRect(
      borderRadius: BorderRadius.circular(10),
      child: DecoratedBox(
        decoration: BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: const Color(0xffdde6f1)),
        ),
        child: LayoutBuilder(
          builder: (_, constraints) {
            final tableWidth = constraints.maxWidth >= _minTableWidth
                ? constraints.maxWidth
                : _minTableWidth;
            final table = SizedBox(
              width: tableWidth,
              height: constraints.maxHeight,
              child: Column(
                children: [
                  _tableHeader(),
                  Expanded(
                    child: _visibleRows.isEmpty
                        ? Center(
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                const Text(
                                  '没有匹配的文件',
                                  style: TextStyle(color: Color(0xff7f91ab)),
                                ),
                                const SizedBox(height: 6),
                                TextButton(
                                  onPressed: _clearFilters,
                                  child: const Text('清除筛选'),
                                ),
                              ],
                            ),
                          )
                        : Scrollbar(
                            controller: _verticalController,
                            thumbVisibility: true,
                            child: ListView.builder(
                              key: const ValueKey('log-files-table-list'),
                              controller: _verticalController,
                              itemCount: _visibleRows.length,
                              itemExtent: _rowHeight,
                              itemBuilder: (_, index) =>
                                  _tableRow(_visibleRows[index], index),
                            ),
                          ),
                  ),
                ],
              ),
            );

            if (constraints.maxWidth >= _minTableWidth) return table;
            return Scrollbar(
              controller: _horizontalController,
              thumbVisibility: true,
              child: SingleChildScrollView(
                controller: _horizontalController,
                scrollDirection: Axis.horizontal,
                child: table,
              ),
            );
          },
        ),
      ),
    );
  }

  Widget _tableHeader() {
    var visibleFiles = 0;
    var visibleSelected = 0;
    for (final row in _visibleRows) {
      if (row.entry.isDir) continue;
      visibleFiles++;
      if (_selectedKeys.contains(row.key)) visibleSelected++;
    }
    final bool? selectAllValue = visibleFiles == 0 || visibleSelected == 0
        ? false
        : visibleSelected == visibleFiles
        ? true
        : null;
    return Container(
      height: 36,
      padding: const EdgeInsets.symmetric(horizontal: 12),
      decoration: const BoxDecoration(
        color: Color(0xfff5f8fc),
        border: Border(bottom: BorderSide(color: Color(0xffdde6f1))),
      ),
      child: Row(
        children: [
          SizedBox(
            width: _checkboxColWidth,
            child: Center(
              child: Tooltip(
                message: selectAllValue == true
                    ? '取消全选当前列表'
                    : '全选当前列表中的文件',
                child: Checkbox(
                  key: const ValueKey('log-select-all'),
                  tristate: true,
                  value: selectAllValue,
                  onChanged: visibleFiles == 0 || _downloading
                      ? null
                      : (_) => _toggleSelectAllVisible(selectAllValue != true),
                  visualDensity: VisualDensity.compact,
                  materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  side: const BorderSide(color: Color(0xff94a3b8), width: 1.4),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(4),
                  ),
                ),
              ),
            ),
          ),
          Expanded(
            child: _headerCell(
              '名称',
              _LogSortColumn.name,
              alignment: Alignment.centerLeft,
            ),
          ),
          SizedBox(
            width: _instanceColWidth,
            child: _headerCell(
              '副本',
              _LogSortColumn.instance,
              alignment: Alignment.centerLeft,
            ),
          ),
          SizedBox(
            width: _ipColWidth,
            child: _headerCell(
              'Pod IP',
              _LogSortColumn.ip,
              alignment: Alignment.centerLeft,
            ),
          ),
          SizedBox(
            width: _sizeColWidth,
            child: _headerCell(
              '大小',
              _LogSortColumn.size,
              alignment: Alignment.centerRight,
            ),
          ),
          SizedBox(
            width: _modifiedColWidth,
            child: _headerCell(
              '修改时间',
              _LogSortColumn.modified,
              alignment: Alignment.centerRight,
            ),
          ),
          const SizedBox(
            width: _actionColWidth,
            child: Align(
              alignment: Alignment.centerRight,
              child: Text(
                '操作',
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w700,
                  color: Color(0xff475569),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _headerCell(
    String label,
    _LogSortColumn column, {
    required Alignment alignment,
  }) {
    final active = _sortColumn == column;
    final alignRight = alignment == Alignment.centerRight;
    final color = active ? const Color(0xff2563eb) : const Color(0xff475569);
    final icon = active
        ? (_sortAscending
              ? Icons.arrow_upward_rounded
              : Icons.arrow_downward_rounded)
        : Icons.unfold_more_rounded;
    return InkWell(
      onTap: () => _toggleSort(column),
      borderRadius: BorderRadius.circular(4),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 6),
        child: Row(
          mainAxisAlignment: alignRight
              ? MainAxisAlignment.end
              : MainAxisAlignment.start,
          children: [
            Text(
              label,
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w700,
                color: color,
              ),
            ),
            const SizedBox(width: 3),
            Icon(icon, size: 14, color: active ? color : const Color(0xff94a3b8)),
          ],
        ),
      ),
    );
  }

  Widget _tableRow(_LogRow row, int index) {
    final entry = row.entry;
    final instance = row.instance;
    final selected = !entry.isDir && _selectedKeys.contains(row.key);
    final bg = selected
        ? const Color(0xffeff6ff)
        : index.isEven
        ? Colors.white
        : const Color(0xfffafcff);
    return DecoratedBox(
      decoration: BoxDecoration(
        color: bg,
        border: const Border(bottom: BorderSide(color: Color(0xffeef2f7))),
      ),
      child: Material(
        type: MaterialType.transparency,
        child: InkWell(
          onTap: _downloading
              ? null
              : () => entry.isDir ? load(entry.path) : _toggleRow(row, index),
          hoverColor: const Color(0xffeef5ff),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12),
            child: Row(
              children: [
                SizedBox(
                  width: _checkboxColWidth,
                  child: entry.isDir
                      ? const SizedBox.shrink()
                      : Center(
                          child: Checkbox(
                            value: selected,
                            onChanged: _downloading
                                ? null
                                : (_) => _toggleRow(row, index),
                            visualDensity: VisualDensity.compact,
                            materialTapTargetSize:
                                MaterialTapTargetSize.shrinkWrap,
                            side: const BorderSide(
                              color: Color(0xff94a3b8),
                              width: 1.4,
                            ),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(4),
                            ),
                          ),
                        ),
                ),
                Expanded(
                  child: Row(
                    children: [
                      Icon(
                        entry.isDir
                            ? Icons.folder_outlined
                            : Icons.description_outlined,
                        size: 16,
                        color: entry.isDir
                            ? const Color(0xff2563eb)
                            : const Color(0xff64748b),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Tooltip(
                          message: entry.path,
                          waitDuration: const Duration(milliseconds: 500),
                          child: Text(
                            entry.name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 12.5,
                              fontWeight: entry.isDir
                                  ? FontWeight.w600
                                  : FontWeight.w500,
                              color: const Color(0xff0f1e36),
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
                SizedBox(
                  width: _instanceColWidth,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 4),
                    child: Tooltip(
                      message: '${instance.displayTitle}（${instance.instance}）',
                      waitDuration: const Duration(milliseconds: 500),
                      child: Row(
                        children: [
                          if (instance.centerFlag.isNotEmpty) ...[
                            Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 5,
                                vertical: 1,
                              ),
                              decoration: BoxDecoration(
                                color: instance.centerFlag == 'N'
                                    ? const Color(0xffe0f2fe)
                                    : const Color(0xffede9fe),
                                borderRadius: BorderRadius.circular(4),
                              ),
                              child: Text(
                                instance.centerLabel,
                                style: TextStyle(
                                  fontSize: 10,
                                  fontWeight: FontWeight.w700,
                                  color: instance.centerFlag == 'N'
                                      ? const Color(0xff0369a1)
                                      : const Color(0xff6d28d9),
                                ),
                              ),
                            ),
                            const SizedBox(width: 6),
                          ] else ...[
                            Container(
                              width: 6,
                              height: 6,
                              decoration: const BoxDecoration(
                                color: Color(0xff10b981),
                                shape: BoxShape.circle,
                              ),
                            ),
                            const SizedBox(width: 6),
                          ],
                          Expanded(
                            child: Text(
                              instance.title,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                fontFamily: 'Menlo',
                                fontSize: 11.5,
                                color: Color(0xff475569),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
                SizedBox(
                  width: _ipColWidth,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 4),
                    child: Tooltip(
                      message: instance.instance,
                      waitDuration: const Duration(milliseconds: 500),
                      child: Text(
                        instance.host.isEmpty ? instance.instance : instance.host,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          fontFamily: 'Menlo',
                          fontSize: 11.5,
                          color: Color(0xff475569),
                        ),
                      ),
                    ),
                  ),
                ),
                SizedBox(
                  width: _sizeColWidth,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 4),
                    child: Text(
                      row.sizeText,
                      textAlign: TextAlign.right,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontFamily: 'Menlo',
                        fontSize: 11.5,
                        color: Color(0xff475569),
                      ),
                    ),
                  ),
                ),
                SizedBox(
                  width: _modifiedColWidth,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 4),
                    child: Text(
                      entry.lastModified,
                      textAlign: TextAlign.right,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontFamily: 'Menlo',
                        fontSize: 11.5,
                        color: Color(0xff64748b),
                      ),
                    ),
                  ),
                ),
                SizedBox(
                  width: _actionColWidth,
                  child: Align(
                    alignment: Alignment.centerRight,
                    child: entry.isDir
                        ? const Icon(
                            Icons.chevron_right_rounded,
                            size: 18,
                            color: Color(0xff2563eb),
                          )
                        : IconButton(
                            tooltip: '下载此文件',
                            padding: EdgeInsets.zero,
                            constraints: const BoxConstraints(
                              minWidth: 32,
                              minHeight: 32,
                            ),
                            onPressed: _downloading
                                ? null
                                : () => download(instance, entry),
                            icon: Icon(
                              Icons.download_outlined,
                              size: 18,
                              color: _downloading
                                  ? const Color(0xffcbd5e1)
                                  : const Color(0xff2563eb),
                            ),
                          ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// 修改时间区间过滤弹窗：提供常用快捷预设（点击即应用）与精确到分/秒的自定义起止时间。
class _ModifiedTimeRangeDialog extends StatefulWidget {
  final DateTime? initialStart;
  final DateTime? initialEnd;
  const _ModifiedTimeRangeDialog({this.initialStart, this.initialEnd});
  @override
  State<_ModifiedTimeRangeDialog> createState() =>
      _ModifiedTimeRangeDialogState();
}

class _ModifiedTimeRangeDialogState extends State<_ModifiedTimeRangeDialog> {
  late final TextEditingController _startCtrl = TextEditingController(
    text: _formatInput(widget.initialStart),
  );
  late final TextEditingController _endCtrl = TextEditingController(
    text: _formatInput(widget.initialEnd),
  );
  String? _error;

  static String _two(int value) => value.toString().padLeft(2, '0');

  static String _formatInput(DateTime? dt) {
    if (dt == null) return '';
    final base =
        '${dt.year}-${_two(dt.month)}-${_two(dt.day)} ${_two(dt.hour)}:${_two(dt.minute)}';
    return dt.second == 0 ? base : '$base:${_two(dt.second)}';
  }

  @override
  void dispose() {
    _startCtrl.dispose();
    _endCtrl.dispose();
    super.dispose();
  }

  void _applyPreset(String label, DateTime start, DateTime? end) {
    Navigator.pop(context, (start: start, end: end, presetLabel: label));
  }

  Future<void> _pickDateTime(
    TextEditingController controller, {
    required bool isEnd,
  }) async {
    DateTime seed;
    try {
      seed = parseLogFilterTime(controller.text, isEnd: isEnd) ?? DateTime.now();
    } catch (_) {
      seed = DateTime.now();
    }
    final date = await showDatePicker(
      context: context,
      initialDate: seed,
      firstDate: DateTime(2015),
      lastDate: DateTime(2100),
    );
    if (date == null || !mounted) return;
    final time = await showTimePicker(
      context: context,
      initialTime: TimeOfDay(hour: seed.hour, minute: seed.minute),
    );
    if (!mounted) return;
    final hour = time?.hour ?? (isEnd ? 23 : 0);
    final minute = time?.minute ?? (isEnd ? 59 : 0);
    controller.text =
        '${date.year}-${_two(date.month)}-${_two(date.day)} ${_two(hour)}:${_two(minute)}';
    setState(() => _error = null);
  }

  void _submit() {
    try {
      final start = parseLogFilterTime(_startCtrl.text, isEnd: false);
      final end = parseLogFilterTime(_endCtrl.text, isEnd: true);
      if (start != null && end != null && start.isAfter(end)) {
        setState(() => _error = '开始时间不能晚于结束时间');
        return;
      }
      Navigator.pop(context, (start: start, end: end, presetLabel: null));
    } on FormatException catch (e) {
      setState(() => _error = e.message);
    }
  }

  @override
  Widget build(BuildContext context) {
    final now = DateTime.now();
    final todayStart = DateTime(now.year, now.month, now.day);
    final presets = <(String, DateTime, DateTime?)>[
      ('近 1 小时', now.subtract(const Duration(hours: 1)), null),
      ('近 6 小时', now.subtract(const Duration(hours: 6)), null),
      ('今天', todayStart, null),
      ('近 24 小时', now.subtract(const Duration(hours: 24)), null),
      ('近 3 天', now.subtract(const Duration(days: 3)), null),
      ('近 7 天', now.subtract(const Duration(days: 7)), null),
    ];
    return AlertDialog(
      backgroundColor: Colors.white,
      surfaceTintColor: Colors.transparent,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(14),
        side: const BorderSide(color: Color(0xffdde6f1)),
      ),
      title: const Text(
        '按修改时间过滤',
        style: TextStyle(
          fontSize: 15,
          fontWeight: FontWeight.w800,
          color: Color(0xff0f1e36),
        ),
      ),
      content: SizedBox(
        width: 420,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              '快捷选择（点击立即生效）',
              style: TextStyle(
                fontSize: 11.5,
                fontWeight: FontWeight.w700,
                color: Color(0xff64748b),
              ),
            ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final (label, start, end) in presets)
                  ActionChip(
                    label: Text(label),
                    labelStyle: const TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                      color: Color(0xff1e3a8a),
                    ),
                    backgroundColor: const Color(0xfff5f8fc),
                    side: const BorderSide(color: Color(0xffd8e3f0)),
                    visualDensity: VisualDensity.compact,
                    onPressed: () => _applyPreset(label, start, end),
                  ),
              ],
            ),
            const SizedBox(height: 16),
            const Text(
              '自定义时间段（可只填开始或只填结束）',
              style: TextStyle(
                fontSize: 11.5,
                fontWeight: FontWeight.w700,
                color: Color(0xff64748b),
              ),
            ),
            const SizedBox(height: 10),
            _timeInput(
              key: const ValueKey('log-time-start'),
              label: '开始时间',
              hint: '例如 2026-12-03 14:00',
              controller: _startCtrl,
              isEnd: false,
            ),
            const SizedBox(height: 10),
            _timeInput(
              key: const ValueKey('log-time-end'),
              label: '结束时间',
              hint: '例如 2026-12-03 16:00',
              controller: _endCtrl,
              isEnd: true,
            ),
            const SizedBox(height: 6),
            const Text(
              '支持 YYYY-MM-DD、YYYY-MM-DD HH:mm 或带秒格式；结束时间自动包含该分/当天的末尾。',
              style: TextStyle(fontSize: 11, color: Color(0xff94a3b8)),
            ),
            if (_error != null) ...[
              const SizedBox(height: 8),
              Text(
                _error!,
                key: const ValueKey('log-time-error'),
                style: const TextStyle(
                  fontSize: 12,
                  color: Color(0xffdc2626),
                  fontWeight: FontWeight.w600,
                ),
              ),
            ],
          ],
        ),
      ),
      actions: [
        if (widget.initialStart != null || widget.initialEnd != null)
          TextButton(
            onPressed: () => Navigator.pop(context, (
              start: null,
              end: null,
              presetLabel: null,
            )),
            child: const Text('清空时间'),
          ),
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('取消'),
        ),
        FilledButton(
          key: const ValueKey('log-time-apply'),
          onPressed: _submit,
          style: FilledButton.styleFrom(
            backgroundColor: const Color(0xff2563eb),
            foregroundColor: Colors.white,
          ),
          child: const Text('应用'),
        ),
      ],
    );
  }

  Widget _timeInput({
    required Key key,
    required String label,
    required String hint,
    required TextEditingController controller,
    required bool isEnd,
  }) => TextField(
    key: key,
    controller: controller,
    autocorrect: false,
    enableSuggestions: false,
    onChanged: (_) {
      if (_error != null) setState(() => _error = null);
    },
    onSubmitted: (_) => _submit(),
    style: const TextStyle(
      fontFamily: 'Menlo',
      fontSize: 12.5,
      color: Color(0xff0f1e36),
    ),
    decoration: InputDecoration(
      labelText: label,
      hintText: hint,
      isDense: true,
      contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      suffixIcon: IconButton(
        tooltip: '选择日期和时间',
        icon: const Icon(
          Icons.calendar_today_outlined,
          size: 16,
          color: Color(0xff64748b),
        ),
        onPressed: () => _pickDateTime(controller, isEnd: isEnd),
      ),
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(8)),
    ),
  );
}
