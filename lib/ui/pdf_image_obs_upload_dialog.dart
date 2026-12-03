import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import '../core/contracts.dart';
import '../core/maintenance_controller.dart';
import '../core/pdf_editor/pdf_engine.dart';
import '../core/pdf_image_obs.dart';
import 'pdf_reader.dart';

const _ink = Color(0xff0f1e36),
    _muted = Color(0xff7f91ab),
    _line = Color(0xffdde6f1),
    _blue = Color(0xff2563eb),
    _warn = Color(0xffc66908),
    _seal = Color(0xffc8372d),
    _mono = 'Menlo';

/// 弹出「PDF 图片补传 OBS」三阶段弹窗：
/// 1) 关联查询图片信息并选择目标记录；
/// 2) 预览待上传图片与目标 OBS 桶名 / 文件名；
/// 3) 二次确认后覆盖上传。
Future<void> showPdfImageObsUploadDialog(
  BuildContext context, {
  required MaintenanceController controller,
  required Record work,
  required Uint8List pdfBytes,
  required PdfSelectedImage selection,
  PdfEditEngine? engine,
}) async {
  final target = await showDialog<PicObsTarget>(
    context: context,
    barrierDismissible: false,
    builder: (_) => PdfImageObsUploadDialog(
      controller: controller,
      work: work,
      pdfBytes: pdfBytes,
      selection: selection,
      engine: engine,
    ),
  );
  if (target != null && context.mounted) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text('已上传到 OBS：${target.bucketName} / ${target.objectName}'),
      ),
    );
  }
}

enum _Step { pick, preview }

class _PicEntry {
  final Record record;
  final PicObsTarget? target;
  final String? error;

  const _PicEntry({required this.record, this.target, this.error});
}

class PdfImageObsUploadDialog extends StatefulWidget {
  final MaintenanceController controller;
  final Record work;
  final Uint8List pdfBytes;
  final PdfSelectedImage selection;
  final PdfEditEngine? engine;

  const PdfImageObsUploadDialog({
    super.key,
    required this.controller,
    required this.work,
    required this.pdfBytes,
    required this.selection,
    this.engine,
  });

  @override
  State<PdfImageObsUploadDialog> createState() =>
      _PdfImageObsUploadDialogState();
}

class _PdfImageObsUploadDialogState extends State<PdfImageObsUploadDialog> {
  PdfEditEngine? _ownedEngine;
  PdfEditEngine get _engine =>
      widget.engine ?? (_ownedEngine ??= PdfEditEngine());

  _Step _step = _Step.pick;
  bool _extracting = true;
  Uint8List? _extractedPng;
  String? _extractError;

  bool _loadingPics = true;
  String? _queryError;
  List<_PicEntry> _entries = const [];
  int? _selectedIndex;

  bool _preparing = false;
  bool _uploading = false;
  String? _actionError;
  EncodedObsImage? _prepared;

  @override
  void initState() {
    super.initState();
    _extractImage();
    _loadPictures();
  }

  @override
  void dispose() {
    _ownedEngine?.releaseDocuments().ignore();
    super.dispose();
  }

  Future<void> _extractImage() async {
    setState(() {
      _extracting = true;
      _extractError = null;
    });
    try {
      final png = await _engine.extractImage(
        widget.pdfBytes,
        widget.selection.pageIndex,
        widget.selection.object,
      );
      if (!mounted) return;
      setState(() {
        _extractedPng = png;
        _extracting = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _extracting = false;
        _extractError = e is FormatException ? e.message : 'PDF 图片提取失败：$e';
      });
    }
  }

  Future<void> _loadPictures() async {
    setState(() {
      _loadingPics = true;
      _queryError = null;
      _selectedIndex = null;
      _actionError = null;
    });
    try {
      final rows = await widget.controller.fetchWorkPictures(
        widget.work,
        forceRefresh: true,
      );
      if (!mounted) return;
      final parsed = <_PicEntry>[];
      for (final row in rows) {
        try {
          parsed.add(
            _PicEntry(
              record: row,
              target: resolvePicObsTarget(
                row,
                widget.work,
                widget.controller.settings,
              ),
            ),
          );
        } on FormatException catch (e) {
          parsed.add(_PicEntry(record: row, error: e.message));
        }
      }
      setState(() {
        _entries = parsed;
        _loadingPics = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loadingPics = false;
        _queryError = e is FormatException ? e.message : '关联图片查询失败：$e';
      });
    }
  }

  _PicEntry? get _selectedEntry =>
      _selectedIndex != null && _selectedIndex! < _entries.length
      ? _entries[_selectedIndex!]
      : null;

  Future<void> _goPreview() async {
    final png = _extractedPng;
    final entry = _selectedEntry;
    final target = entry?.target;
    if (png == null || target == null || _preparing || _uploading) return;
    setState(() {
      _preparing = true;
      _actionError = null;
    });
    try {
      final encoded = await compute(encodeImageForObsTask, (
        pngBytes: png,
        objectName: target.objectName,
      ));
      if (!mounted) return;
      setState(() {
        _prepared = encoded;
        _preparing = false;
        _step = _Step.preview;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _preparing = false;
        _actionError = e is FormatException ? e.message : '图片格式编码失败：$e';
      });
    }
  }

  Future<void> _confirmAndUpload() async {
    final entry = _selectedEntry;
    final target = entry?.target;
    final prepared = _prepared;
    if (target == null || prepared == null || _uploading) return;
    final confirmed = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (dialogContext) => AlertDialog(
        title: const Text('二次确认 · 覆盖 OBS 文件'),
        content: SizedBox(
          width: 480,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                '即将用所选 PDF 图片覆盖 OBS 中的目标文件，此操作不可撤销！',
                style: TextStyle(color: _seal, fontWeight: FontWeight.w700),
              ),
              const SizedBox(height: 12),
              _kvLine('OBS 桶名', target.bucketName),
              const SizedBox(height: 6),
              _kvLine('OBS 文件名', target.objectName),
              const SizedBox(height: 6),
              _kvLine('加密标识 ext8', target.ext8),
              const SizedBox(height: 6),
              _kvLine(
                '图片格式与大小',
                '${prepared.format} · ${prepared.width} × ${prepared.height} · ${(prepared.bytes.length / 1024).toStringAsFixed(1)} KB',
              ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('取消'),
          ),
          FilledButton(
            key: const ValueKey('pdf-image-obs-final-confirm'),
            style: FilledButton.styleFrom(backgroundColor: _seal),
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('确认覆盖'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;

    setState(() {
      _uploading = true;
      _actionError = null;
    });
    try {
      await widget.controller.uploadFile(
        target.objectName,
        prepared.bytes,
        target.bucketName,
        target.objectName,
        target.ext8,
        keepView: true,
      );
      if (!mounted) return;
      Navigator.pop(context, target);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _uploading = false;
        _actionError = e is FormatException ? e.message : '上传失败：$e';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final busy = _preparing || _uploading;
    return AlertDialog(
      title: Row(
        children: [
          const Icon(Icons.cloud_upload_outlined, color: _blue, size: 22),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              _step == _Step.pick
                  ? '选择关联图片并上传 OBS（1 / 2）'
                  : '预览上传目标与文件（2 / 2）',
              style: const TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w700,
                color: _ink,
              ),
            ),
          ),
        ],
      ),
      content: SizedBox(
        width: 660,
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxHeight: MediaQuery.sizeOf(context).height * .72,
          ),
          child: SingleChildScrollView(
            child: _step == _Step.pick ? _buildPickStep() : _buildPreviewStep(),
          ),
        ),
      ),
      actions: _step == _Step.pick
          ? [
              TextButton(
                onPressed: busy ? null : () => Navigator.pop(context),
                child: const Text('取消'),
              ),
              TextButton.icon(
                onPressed: busy || _loadingPics ? null : _loadPictures,
                icon: const Icon(Icons.refresh, size: 17),
                label: const Text('刷新图片信息'),
              ),
              FilledButton.icon(
                key: const ValueKey('pdf-image-obs-next'),
                onPressed:
                    busy ||
                        _extracting ||
                        _extractedPng == null ||
                        _selectedEntry?.target == null
                    ? null
                    : _goPreview,
                icon: _preparing
                    ? const SizedBox(
                        width: 14,
                        height: 14,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: Colors.white,
                        ),
                      )
                    : const Icon(Icons.arrow_forward, size: 16),
                label: Text(_preparing ? '准备中…' : '上传'),
              ),
            ]
          : [
              TextButton(
                onPressed: busy
                    ? null
                    : () => setState(() {
                        _step = _Step.pick;
                        _actionError = null;
                      }),
                child: const Text('上一步'),
              ),
              TextButton(
                onPressed: busy ? null : () => Navigator.pop(context),
                child: const Text('取消'),
              ),
              FilledButton.icon(
                key: const ValueKey('pdf-image-obs-confirm-step'),
                style: FilledButton.styleFrom(backgroundColor: _seal),
                onPressed: busy ? null : _confirmAndUpload,
                icon: _uploading
                    ? const SizedBox(
                        width: 14,
                        height: 14,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: Colors.white,
                        ),
                      )
                    : const Icon(Icons.cloud_done_outlined, size: 16),
                label: Text(_uploading ? '上传中…' : '确认覆盖上传'),
              ),
            ],
    );
  }

  Widget _buildPickStep() => Column(
    mainAxisSize: MainAxisSize.min,
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      _sourceSummaryCard(),
      const SizedBox(height: 12),
      Row(
        children: [
          const Text(
            '关联图片信息（WO_PIC_INFO）',
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w700,
              color: _ink,
            ),
          ),
          const Spacer(),
          if (!_loadingPics && _queryError == null)
            Text(
              '共 ${_entries.length} 条记录',
              style: const TextStyle(fontSize: 12, color: _muted),
            ),
        ],
      ),
      const SizedBox(height: 8),
      if (_loadingPics)
        const Padding(
          padding: EdgeInsets.symmetric(vertical: 28),
          child: Center(
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(strokeWidth: 2),
                ),
                SizedBox(width: 10),
                Text('正在查询工单关联图片信息…'),
              ],
            ),
          ),
        )
      else if (_queryError != null)
        _errorBox(_queryError!, retry: _loadPictures)
      else if (_entries.isEmpty)
        Container(
          padding: const EdgeInsets.all(20),
          decoration: BoxDecoration(
            color: const Color(0xfff5f8fc),
            borderRadius: BorderRadius.circular(10),
            border: Border.all(color: _line),
          ),
          child: const Text(
            '当前工单未查询到任何关联图片记录（WO_PIC_INFO）。',
            textAlign: TextAlign.center,
            style: TextStyle(color: _muted, fontSize: 12.5),
          ),
        )
      else
        Column(
          children: [
            for (var i = 0; i < _entries.length; i++) ...[
              if (i > 0) const SizedBox(height: 8),
              _picEntryTile(i, _entries[i]),
            ],
          ],
        ),
      if (_actionError != null) ...[
        const SizedBox(height: 10),
        _errorBox(_actionError!),
      ],
    ],
  );

  Widget _sourceSummaryCard() => Container(
    padding: const EdgeInsets.all(12),
    decoration: BoxDecoration(
      color: const Color(0xfff5f8fc),
      borderRadius: BorderRadius.circular(10),
      border: Border.all(color: _line),
    ),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: 96,
          height: 96,
          decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.circular(8),
            border: Border.all(color: _line),
          ),
          clipBehavior: Clip.antiAlias,
          child: _extracting
              ? const Center(
                  child: SizedBox(
                    width: 20,
                    height: 20,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  ),
                )
              : _extractError != null
              ? Center(
                  child: IconButton(
                    tooltip: '重试提取图片',
                    onPressed: _extractImage,
                    icon: const Icon(Icons.refresh, color: _seal),
                  ),
                )
              : Image.memory(_extractedPng!, fit: BoxFit.contain),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                '已选 PDF 第 ${widget.selection.pageIndex + 1} 页图片',
                style: const TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w700,
                  color: _ink,
                ),
              ),
              const SizedBox(height: 6),
              _kvLine('单据号', '${widget.work['caseNo'] ?? '—'}'),
              const SizedBox(height: 3),
              _kvLine('受理流水', '${widget.work['sysAccept'] ?? '—'}'),
              const SizedBox(height: 3),
              _kvLine(
                '地市 / 加密',
                'regionCode=${widget.work['regionCode'] ?? '—'} · ext8=${widget.work['ext8'] ?? '0'}',
              ),
              if (_extractError != null) ...[
                const SizedBox(height: 6),
                Text(
                  _extractError!,
                  style: const TextStyle(color: _seal, fontSize: 12),
                ),
              ],
            ],
          ),
        ),
      ],
    ),
  );

  Widget _picEntryTile(int index, _PicEntry entry) {
    final selected = _selectedIndex == index;
    final target = entry.target;
    final selectable = target != null;
    final record = entry.record;
    final title = [
      if ('${record['picTypeName'] ?? ''}'.trim().isNotEmpty)
        '${record['picTypeName']}'
      else if ('${record['picType'] ?? ''}'.trim().isNotEmpty)
        '类型 ${record['picType']}',
      if ('${record['custName'] ?? ''}'.trim().isNotEmpty)
        '${record['custName']}',
    ].join(' · ');

    return InkWell(
      key: ValueKey('pic-record-$index'),
      borderRadius: BorderRadius.circular(10),
      onTap: selectable ? () => setState(() => _selectedIndex = index) : null,
      child: Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: selected ? const Color(0xffeaf2ff) : Colors.white,
          borderRadius: BorderRadius.circular(10),
          border: Border.all(
            color: selected
                ? _blue
                : selectable
                ? _line
                : const Color(0xfffecaca),
            width: selected ? 1.6 : 1,
          ),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(
              selected
                  ? Icons.radio_button_checked
                  : Icons.radio_button_unchecked,
              size: 18,
              color: selected
                  ? _blue
                  : selectable
                  ? _muted
                  : const Color(0xffcbd5e1),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          title.isEmpty ? '关联图片 #${index + 1}' : title,
                          style: const TextStyle(
                            fontSize: 12.5,
                            fontWeight: FontWeight.w700,
                            color: _ink,
                          ),
                        ),
                      ),
                      if (target?.isBesdate == true)
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 7,
                            vertical: 2,
                          ),
                          decoration: BoxDecoration(
                            color: const Color(0xfffef5e7),
                            borderRadius: BorderRadius.circular(999),
                            border: Border.all(color: const Color(0xfff8d8a5)),
                          ),
                          child: const Text(
                            '/besdate 未同步 OBS',
                            style: TextStyle(
                              fontSize: 10,
                              fontWeight: FontWeight.w700,
                              color: _warn,
                            ),
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'picPath：${record['picPath'] ?? '—'}',
                    style: const TextStyle(
                      fontFamily: _mono,
                      fontSize: 11,
                      color: Color(0xff334155),
                    ),
                  ),
                  const SizedBox(height: 4),
                  if (target != null)
                    Text(
                      'OBS 目标：${target.bucketName} / ${target.objectName}（ext8=${target.ext8}）',
                      style: const TextStyle(
                        fontFamily: _mono,
                        fontSize: 11,
                        fontWeight: FontWeight.w600,
                        color: _blue,
                      ),
                    )
                  else
                    Text(
                      entry.error ?? '无法解析 OBS 目标',
                      style: const TextStyle(fontSize: 11, color: _seal),
                    ),
                  if ('${record['id'] ?? ''}'.isNotEmpty ||
                      '${record['opTime'] ?? ''}'.isNotEmpty) ...[
                    const SizedBox(height: 3),
                    Text(
                      '记录ID：${record['id'] ?? '—'} · 时间：${record['opTime'] ?? '—'}',
                      style: const TextStyle(fontSize: 10.5, color: _muted),
                    ),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildPreviewStep() {
    final target = _selectedEntry!.target!;
    final prepared = _prepared!;
    final ext7 = '${widget.work['ext7'] ?? ''}'.trim();
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          height: 220,
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(
            color: const Color(0xfff5f8fc),
            borderRadius: BorderRadius.circular(10),
            border: Border.all(color: _line),
          ),
          child: Image.memory(prepared.bytes, fit: BoxFit.contain),
        ),
        const SizedBox(height: 8),
        Text(
          '待上传图片：${prepared.format} · ${prepared.width} × ${prepared.height} · ${(prepared.bytes.length / 1024).toStringAsFixed(1)} KB',
          textAlign: TextAlign.center,
          style: const TextStyle(fontSize: 12, color: _muted),
        ),
        const SizedBox(height: 12),
        Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.circular(10),
            border: Border.all(color: _line),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                '即将上传到的 OBS 目标信息',
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w700,
                  color: _ink,
                ),
              ),
              const SizedBox(height: 10),
              _kvLine(
                'OBS 桶名 (bucketName)',
                target.bucketOverridden
                    ? '${target.bucketName}（已使用设置覆盖桶）'
                    : target.bucketName,
                selectable: true,
              ),
              const SizedBox(height: 8),
              _kvLine(
                'OBS 文件名 (objectName)',
                target.objectName,
                selectable: true,
              ),
              const SizedBox(height: 8),
              _kvLine('加密标识 (ext8)', target.ext8, selectable: true),
              if (ext7.isNotEmpty) ...[
                const SizedBox(height: 8),
                _kvLine('归档索引 (ext7)', ext7, selectable: true),
              ],
              const SizedBox(height: 8),
              _kvLine('关联 picPath', target.picPath, selectable: true),
              const Divider(height: 20),
              const Text(
                '按 npl-js OBS 加载逻辑（receipt + regionCode / & 路径拆分）解析目标位置。',
                style: TextStyle(fontSize: 11.5, color: _muted),
              ),
            ],
          ),
        ),
        if (_actionError != null) ...[
          const SizedBox(height: 10),
          _errorBox(_actionError!),
        ],
      ],
    );
  }

  Widget _kvLine(String label, String value, {bool selectable = false}) => Row(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      SizedBox(
        width: 145,
        child: Text(
          '$label：',
          style: const TextStyle(fontSize: 12, color: _muted),
        ),
      ),
      Expanded(
        child: selectable
            ? SelectableText(
                value,
                style: const TextStyle(
                  fontFamily: _mono,
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                  color: _ink,
                ),
              )
            : Text(
                value,
                style: const TextStyle(
                  fontFamily: _mono,
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                  color: _ink,
                ),
              ),
      ),
    ],
  );

  Widget _errorBox(String message, {VoidCallback? retry}) => Container(
    padding: const EdgeInsets.all(12),
    decoration: BoxDecoration(
      color: const Color(0xfffef2f2),
      borderRadius: BorderRadius.circular(8),
      border: Border.all(color: const Color(0xfffecaca)),
    ),
    child: Row(
      children: [
        const Icon(Icons.error_outline, color: _seal, size: 18),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            message,
            style: const TextStyle(color: _seal, fontSize: 12),
          ),
        ),
        if (retry != null)
          TextButton(onPressed: retry, child: const Text('重试')),
      ],
    ),
  );
}
