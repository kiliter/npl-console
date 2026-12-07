import 'dart:convert';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../core/contracts.dart';
import '../core/maintenance_controller.dart';
import '../core/sign_pic_reupload.dart';

const _ink = Color(0xff0f1e36),
    _muted = Color(0xff64748b),
    _line = Color(0xffdde6f1),
    _blue = Color(0xff2563eb),
    _ok = Color(0xff0d8a6a),
    _seal = Color(0xffc8372d),
    _mono = 'Menlo';

/// 本地图片选择回调，便于在测试中替换 FilePicker。
typedef PickLocalImageFn = Future<({String name, Uint8List bytes})?> Function();

/// 单次甩单签字图片补传的执行记录，用于在补传页展示本次会话历史。
class SignPicReuploadRecord {
  final DateTime time;
  final String crmId;
  final String picSeq;
  final String region;
  final String custType;
  final String signType;
  final String picMD5;
  final String sourceLabel;
  final int imageBytes;
  final SignPicSaveResult result;

  const SignPicReuploadRecord({
    required this.time,
    required this.crmId,
    required this.picSeq,
    required this.region,
    required this.custType,
    required this.signType,
    required this.picMD5,
    required this.sourceLabel,
    required this.imageBytes,
    required this.result,
  });
}

enum _ImageSourceMode { local, obs }

enum _DialogStep { edit, confirm }

/// 弹出「甩单签字图片补传」表单弹窗。
Future<SignPicReuploadRecord?> showSignPicReuploadDialog(
  BuildContext context, {
  required MaintenanceController controller,
  PickLocalImageFn? pickLocalImage,
}) => showDialog<SignPicReuploadRecord>(
  context: context,
  barrierDismissible: false,
  builder: (_) => SignPicReuploadDialog(
    controller: controller,
    pickLocalImage: pickLocalImage,
  ),
);

class SignPicReuploadDialog extends StatefulWidget {
  final MaintenanceController controller;
  final PickLocalImageFn? pickLocalImage;

  const SignPicReuploadDialog({
    super.key,
    required this.controller,
    this.pickLocalImage,
  });

  @override
  State<SignPicReuploadDialog> createState() => _SignPicReuploadDialogState();
}

class _SignPicReuploadDialogState extends State<SignPicReuploadDialog> {
  final _crmIdCtrl = TextEditingController();
  final _picSeqCtrl = TextEditingController();
  final _regionCtrl = TextEditingController();
  final _custTypeCtrl = TextEditingController(text: '3');
  final _signTypeCtrl = TextEditingController(text: '1');
  final _ext8Ctrl = TextEditingController(text: '0');

  _DialogStep _step = _DialogStep.edit;
  _ImageSourceMode _sourceMode = _ImageSourceMode.local;
  bool _showFullBase64 = false;
  SignPicSaveRequest? _pendingRequest;
  Uint8List? _imageBytes;
  String? _picContent;
  String? _picMd5;
  String? _sourceLabel;

  bool _loadingImage = false;
  bool _submitting = false;
  String? _error;
  String? _errorDetail;

  @override
  void initState() {
    super.initState();
    _regionCtrl.addListener(_onFieldChanged);
    _picSeqCtrl.addListener(_onFieldChanged);
    _crmIdCtrl.addListener(_onFieldChanged);
  }

  void _onFieldChanged() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    _regionCtrl.removeListener(_onFieldChanged);
    _picSeqCtrl.removeListener(_onFieldChanged);
    _crmIdCtrl.removeListener(_onFieldChanged);
    _crmIdCtrl.dispose();
    _picSeqCtrl.dispose();
    _regionCtrl.dispose();
    _custTypeCtrl.dispose();
    _signTypeCtrl.dispose();
    _ext8Ctrl.dispose();
    super.dispose();
  }

  bool get _busy => _loadingImage || _submitting;

  Future<({String name, Uint8List bytes})?> _defaultPickLocalImage() async {
    final files = await FilePicker.pickFiles(
      type: FileType.custom,
      allowedExtensions: const ['jpg', 'jpeg', 'png', 'bmp', 'webp'],
      dialogTitle: '选择签字图片',
    );
    if (files.isEmpty) return null;
    final file = files.single;
    final bytes = await file.readAsBytes();
    return (name: file.name, bytes: bytes);
  }

  Future<void> _pickLocal() async {
    if (_busy) return;
    setState(() {
      _loadingImage = true;
      _error = null;
      _errorDetail = null;
    });
    try {
      final picker = widget.pickLocalImage ?? _defaultPickLocalImage;
      final picked = await picker();
      if (!mounted) return;
      if (picked == null) {
        setState(() => _loadingImage = false);
        return;
      }
      if (picked.bytes.isEmpty) {
        throw const FormatException('所选图片文件为空');
      }
      if (detectType(picked.bytes, 'image') != 'image') {
        throw const FormatException('所选文件不是支持的图片格式');
      }
      final base64Str = base64Encode(picked.bytes);
      setState(() {
        _imageBytes = picked.bytes;
        _picContent = base64Str;
        _picMd5 = computePicMd5(base64Str);
        _sourceLabel = '本地 · ${picked.name}';
        _loadingImage = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loadingImage = false;
        _error = e is FormatException ? e.message : '读取本地图片失败：$e';
        _errorDetail = e is FormatException ? null : '$e';
      });
    }
  }

  Future<void> _loadFromObs() async {
    if (_busy) return;
    setState(() {
      _loadingImage = true;
      _error = null;
      _errorDetail = null;
    });
    try {
      final target = resolveSignPicObsTarget(
        _regionCtrl.text,
        _picSeqCtrl.text,
        widget.controller.settings,
        ext8: _ext8Ctrl.text,
      );
      final bytes = await widget.controller.downloadObsImage(
        target.bucketName,
        target.objectName,
        ext8: target.ext8,
      );
      if (!mounted) return;
      final base64Str = base64Encode(bytes);
      setState(() {
        _imageBytes = bytes;
        _picContent = base64Str;
        _picMd5 = computePicMd5(base64Str);
        _sourceLabel = 'OBS · ${target.bucketName} / ${target.objectName}';
        _loadingImage = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loadingImage = false;
        _error = e is FormatException ? e.message : '从 OBS 加载图片失败：$e';
        _errorDetail = '$e';
      });
    }
  }

  void _clearImage() {
    if (_busy) return;
    setState(() {
      _imageBytes = null;
      _picContent = null;
      _picMd5 = null;
      _sourceLabel = null;
      _error = null;
      _errorDetail = null;
    });
  }

  void _enterPreview() {
    if (_busy) return;
    final req = SignPicSaveRequest(
      crmId: _crmIdCtrl.text,
      picSeq: _picSeqCtrl.text,
      region: _regionCtrl.text,
      picContent: _picContent ?? '',
      custType: _custTypeCtrl.text,
      signType: _signTypeCtrl.text,
      picMD5: _picMd5,
    );
    try {
      req.validate();
    } on FormatException catch (e) {
      setState(() => _error = e.message);
      return;
    }
    setState(() {
      _pendingRequest = req;
      _showFullBase64 = false;
      _step = _DialogStep.confirm;
      _error = null;
      _errorDetail = null;
    });
  }

  void _backToEdit() {
    if (_busy) return;
    setState(() {
      _step = _DialogStep.edit;
      _error = null;
      _errorDetail = null;
    });
  }

  Future<void> _copyFullJson() async {
    final req = _pendingRequest;
    if (req == null) return;
    await Clipboard.setData(
      ClipboardData(text: req.toPreviewJson(fullPicContent: true)),
    );
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('已复制完整请求体 JSON 到剪贴板')),
    );
  }

  Future<void> _submit() async {
    if (_busy) return;
    final req = _pendingRequest;
    if (req == null) return;

    setState(() {
      _submitting = true;
      _error = null;
      _errorDetail = null;
    });
    try {
      final result = await widget.controller.saveSignPicture(req);
      if (!mounted) return;
      final record = SignPicReuploadRecord(
        time: DateTime.now(),
        crmId: req.crmId,
        picSeq: req.picSeq,
        region: req.region,
        custType: req.custType,
        signType: req.signType,
        picMD5: req.picMD5,
        sourceLabel: _sourceLabel ?? '图片',
        imageBytes: _imageBytes?.length ?? 0,
        result: result,
      );
      if (result.success) {
        Navigator.pop(context, record);
      } else {
        setState(() {
          _submitting = false;
          _error = result.message;
          _errorDetail = result.detail;
        });
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _error = e is FormatException ? e.message : '补传请求失败：$e';
        _errorDetail = '$e';
      });
    }
  }

  String _obsPreviewBucket() {
    final override = widget.controller.settings.bucket.trim();
    if (override.isNotEmpty) return '$override（全局桶覆盖）';
    final region = _regionCtrl.text.trim();
    return region.isEmpty ? 'receipt<地市编码>' : 'receipt$region';
  }

  String _obsPreviewObject() {
    final seq = _picSeqCtrl.text.trim();
    if (seq.isEmpty) return '<picSeq>.jpg';
    return seq.toLowerCase().endsWith('.jpg') ? seq : '$seq.jpg';
  }

  InputDecoration _inputDecoration(String label, {String? hint}) =>
      InputDecoration(
        labelText: label,
        hintText: hint,
        isDense: true,
        filled: true,
        fillColor: Colors.white,
        contentPadding: const EdgeInsets.symmetric(
          horizontal: 12,
          vertical: 11,
        ),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(9),
          borderSide: const BorderSide(color: _line),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(9),
          borderSide: const BorderSide(color: _line),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(9),
          borderSide: const BorderSide(color: _blue, width: 1.4),
        ),
      );

  String _targetUrlPreview() {
    final base = widget.controller.settings.baseUrl.trim().replaceAll(
      RegExp(r'/+$'),
      '',
    );
    if (base.isEmpty) return 'POST $signPicSavePath';
    return 'POST $base$signPicSavePath';
  }

  @override
  Widget build(BuildContext context) {
    final envName = widget.controller.settings.current.name;
    final urlPreview = _targetUrlPreview();
    return AlertDialog(
      backgroundColor: Colors.white,
      surfaceTintColor: Colors.transparent,
      insetPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 20),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: const BorderSide(color: _line),
      ),
      titlePadding: const EdgeInsets.fromLTRB(20, 16, 12, 12),
      contentPadding: const EdgeInsets.fromLTRB(20, 4, 20, 12),
      actionsPadding: const EdgeInsets.fromLTRB(20, 8, 20, 14),
      title: Row(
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
              Icons.draw_outlined,
              size: 18,
              color: _blue,
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  _step == _DialogStep.edit
                      ? '甩单签字图片补传（1 / 2）'
                      : '确认请求体 JSON（2 / 2）',
                  style: const TextStyle(
                    fontSize: 16,
                    fontWeight: FontWeight.w800,
                    color: _ink,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  '$urlPreview${envName.isEmpty ? '' : ' · $envName'}',
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    color: _muted,
                    fontSize: 11,
                    fontFamily: _mono,
                  ),
                ),
              ],
            ),
          ),
          IconButton(
            onPressed: _busy ? null : () => Navigator.pop(context),
            icon: const Icon(Icons.close, size: 18, color: Color(0xff475569)),
          ),
        ],
      ),
      content: SizedBox(
        width: 580,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (_step == _DialogStep.edit) ...[
                // 1. 基本参数输入区
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: const Color(0xfff8fafd),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: const Color(0xffe4ecf6)),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Row(
                      children: [
                        Icon(Icons.edit_note_outlined, size: 15, color: _blue),
                        SizedBox(width: 6),
                        Text(
                          '请求参数',
                          style: TextStyle(
                            fontSize: 12.5,
                            fontWeight: FontWeight.w800,
                            color: _ink,
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    Row(
                      children: [
                        Expanded(
                          child: TextField(
                            key: const ValueKey('sign-pic-crm-id'),
                            controller: _crmIdCtrl,
                            enabled: !_busy,
                            decoration: _inputDecoration(
                              'crmId *',
                              hint: '请输入 crmId',
                            ),
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: TextField(
                            key: const ValueKey('sign-pic-region'),
                            controller: _regionCtrl,
                            enabled: !_busy,
                            decoration: _inputDecoration(
                              '地市编码 (region) *',
                              hint: '如 11 / 12',
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    TextField(
                      key: const ValueKey('sign-pic-seq'),
                      controller: _picSeqCtrl,
                      enabled: !_busy,
                      decoration: _inputDecoration(
                        '图片流水 (picSeq) *',
                        hint: '用于提交 picSeq，加载 OBS 时拼接为 picSeq.jpg',
                      ),
                    ),
                    const SizedBox(height: 10),
                    Row(
                      children: [
                        Expanded(
                          child: TextField(
                            key: const ValueKey('sign-pic-cust-type'),
                            controller: _custTypeCtrl,
                            enabled: !_busy,
                            decoration: _inputDecoration(
                              'custType',
                              hint: '默认 3',
                            ),
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: TextField(
                            key: const ValueKey('sign-pic-sign-type'),
                            controller: _signTypeCtrl,
                            enabled: !_busy,
                            decoration: _inputDecoration(
                              'signType',
                              hint: '默认 1',
                            ),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 12),
              // 2. 图片来源区
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: const Color(0xfff8fafd),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: const Color(0xffe4ecf6)),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        const Icon(
                          Icons.image_outlined,
                          size: 15,
                          color: _blue,
                        ),
                        const SizedBox(width: 6),
                        const Text(
                          '签字图片',
                          style: TextStyle(
                            fontSize: 12.5,
                            fontWeight: FontWeight.w800,
                            color: _ink,
                          ),
                        ),
                        const Spacer(),
                        SegmentedButton<_ImageSourceMode>(
                          segments: const [
                            ButtonSegment(
                              value: _ImageSourceMode.local,
                              icon: Icon(Icons.folder_open_outlined, size: 15),
                              label: Text('本地图片'),
                            ),
                            ButtonSegment(
                              value: _ImageSourceMode.obs,
                              icon: Icon(Icons.cloud_download_outlined, size: 15),
                              label: Text('加载 OBS'),
                            ),
                          ],
                          selected: {_sourceMode},
                          onSelectionChanged: _busy
                              ? null
                              : (selection) => setState(() {
                                  _sourceMode = selection.first;
                                  _error = null;
                                  _errorDetail = null;
                                }),
                          style: ButtonStyle(
                            visualDensity: VisualDensity.compact,
                            textStyle: WidgetStateProperty.all(
                              const TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    if (_sourceMode == _ImageSourceMode.local)
                      Row(
                        children: [
                          FilledButton.tonalIcon(
                            key: const ValueKey('sign-pic-pick-local'),
                            onPressed: _busy ? null : _pickLocal,
                            icon: _loadingImage
                                ? const SizedBox(
                                    width: 14,
                                    height: 14,
                                    child: CircularProgressIndicator(
                                      strokeWidth: 2,
                                    ),
                                  )
                                : const Icon(Icons.upload_file_outlined, size: 16),
                            label: Text(_loadingImage ? '读取中…' : '选择本地图片'),
                          ),
                          const SizedBox(width: 10),
                          const Expanded(
                            child: Text(
                              '支持 JPG / PNG / BMP / WEBP，读取到内存转为 Base64 并计算 MD5。',
                              style: TextStyle(fontSize: 11.5, color: _muted),
                            ),
                          ),
                        ],
                      )
                    else
                      Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Container(
                            width: double.infinity,
                            padding: const EdgeInsets.all(10),
                            decoration: BoxDecoration(
                              color: Colors.white,
                              borderRadius: BorderRadius.circular(9),
                              border: Border.all(color: _line),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                _kvRow('OBS 桶名', _obsPreviewBucket()),
                                const SizedBox(height: 4),
                                _kvRow('文件名', _obsPreviewObject()),
                              ],
                            ),
                          ),
                          const SizedBox(height: 10),
                          Row(
                            children: [
                              SizedBox(
                                width: 120,
                                child: TextField(
                                  key: const ValueKey('sign-pic-obs-ext8'),
                                  controller: _ext8Ctrl,
                                  enabled: !_busy,
                                  decoration: _inputDecoration(
                                    'ext8',
                                    hint: '默认 0',
                                  ),
                                ),
                              ),
                              const SizedBox(width: 10),
                              FilledButton.tonalIcon(
                                key: const ValueKey('sign-pic-load-obs'),
                                onPressed: _busy ? null : _loadFromObs,
                                icon: _loadingImage
                                    ? const SizedBox(
                                        width: 14,
                                        height: 14,
                                        child: CircularProgressIndicator(
                                          strokeWidth: 2,
                                        ),
                                      )
                                    : const Icon(
                                        Icons.cloud_download_outlined,
                                        size: 16,
                                      ),
                                label: Text(
                                  _loadingImage ? '正在拉取 OBS…' : '从 OBS 加载',
                                ),
                              ),
                            ],
                          ),
                        ],
                      ),
                    if (_imageBytes != null && _picMd5 != null) ...[
                      const SizedBox(height: 12),
                      Container(
                        padding: const EdgeInsets.all(10),
                        decoration: BoxDecoration(
                          color: Colors.white,
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(color: const Color(0xffb2e8d8)),
                        ),
                        child: Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            ClipRRect(
                              borderRadius: BorderRadius.circular(6),
                              child: Container(
                                width: 88,
                                height: 64,
                                color: const Color(0xfff1f5f9),
                                child: Image.memory(
                                  _imageBytes!,
                                  fit: BoxFit.contain,
                                  errorBuilder: (_, _, _) => const Icon(
                                    Icons.broken_image_outlined,
                                    color: _muted,
                                  ),
                                ),
                              ),
                            ),
                            const SizedBox(width: 12),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Row(
                                    children: [
                                      const Icon(
                                        Icons.check_circle,
                                        size: 14,
                                        color: _ok,
                                      ),
                                      const SizedBox(width: 5),
                                      Expanded(
                                        child: Text(
                                          _sourceLabel ?? '图片已就绪',
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: const TextStyle(
                                            fontSize: 12,
                                            fontWeight: FontWeight.w700,
                                            color: _ink,
                                          ),
                                        ),
                                      ),
                                      IconButton(
                                        tooltip: '清除图片',
                                        visualDensity: VisualDensity.compact,
                                        onPressed: _busy ? null : _clearImage,
                                        icon: const Icon(
                                          Icons.delete_outline,
                                          size: 16,
                                          color: _muted,
                                        ),
                                      ),
                                    ],
                                  ),
                                  Text(
                                    '大小：${(_imageBytes!.length / 1024).toStringAsFixed(1)} KB · Base64：${_picContent!.length} 字符',
                                    style: const TextStyle(
                                      fontSize: 11,
                                      color: _muted,
                                    ),
                                  ),
                                  const SizedBox(height: 4),
                                  Row(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      const Text(
                                        'picMD5：',
                                        style: TextStyle(
                                          fontSize: 11,
                                          color: _muted,
                                        ),
                                      ),
                                      Expanded(
                                        child: SelectableText(
                                          _picMd5!,
                                          key: const ValueKey(
                                            'sign-pic-md5-value',
                                          ),
                                          style: const TextStyle(
                                            fontSize: 11,
                                            fontFamily: _mono,
                                            color: _ink,
                                            fontWeight: FontWeight.w600,
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              ] else
                _buildConfirmPreview(urlPreview),
              if (_error != null) ...[
                const SizedBox(height: 12),
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 9,
                  ),
                  decoration: BoxDecoration(
                    color: const Color(0xfffef2f2),
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: const Color(0xfffecaca)),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Icon(
                            Icons.error_outline,
                            size: 16,
                            color: _seal,
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: SelectableText(
                              _error!,
                              key: const ValueKey('sign-pic-error'),
                              style: const TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                                color: _seal,
                                height: 1.4,
                              ),
                            ),
                          ),
                          if (_errorDetail != null && _errorDetail!.isNotEmpty)
                            TextButton.icon(
                              onPressed: () {
                                Clipboard.setData(
                                  ClipboardData(
                                    text: '$_error\n$_errorDetail',
                                  ),
                                );
                                ScaffoldMessenger.of(context).showSnackBar(
                                  const SnackBar(
                                    content: Text('已复制错误详情到剪贴板'),
                                  ),
                                );
                              },
                              style: TextButton.styleFrom(
                                visualDensity: VisualDensity.compact,
                                foregroundColor: _seal,
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 6,
                                ),
                              ),
                              icon: const Icon(Icons.copy_outlined, size: 13),
                              label: const Text(
                                '复制错误',
                                style: TextStyle(fontSize: 11),
                              ),
                            ),
                        ],
                      ),
                      if (_errorDetail != null && _errorDetail!.isNotEmpty) ...[
                        const SizedBox(height: 8),
                        Container(
                          width: double.infinity,
                          constraints: const BoxConstraints(maxHeight: 160),
                          padding: const EdgeInsets.all(9),
                          decoration: BoxDecoration(
                            color: Colors.white,
                            borderRadius: BorderRadius.circular(8),
                            border: Border.all(color: const Color(0xfffecaca)),
                          ),
                          child: SingleChildScrollView(
                            child: SelectableText(
                              _errorDetail!,
                              key: const ValueKey('sign-pic-error-detail'),
                              style: const TextStyle(
                                fontSize: 11,
                                height: 1.45,
                                fontFamily: _mono,
                                color: _ink,
                              ),
                            ),
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
      actions: [
        if (_step == _DialogStep.edit) ...[
          TextButton(
            onPressed: _busy ? null : () => Navigator.pop(context),
            child: const Text('取消'),
          ),
          FilledButton.icon(
            key: const ValueKey('sign-pic-preview-btn'),
            onPressed: _busy ? null : _enterPreview,
            icon: const Icon(Icons.data_object, size: 16),
            label: const Text('预览请求体'),
          ),
        ] else ...[
          TextButton(
            key: const ValueKey('sign-pic-back-btn'),
            onPressed: _busy ? null : _backToEdit,
            child: const Text('返回修改'),
          ),
          FilledButton.icon(
            key: const ValueKey('sign-pic-submit'),
            onPressed: _busy ? null : _submit,
            icon: _submitting
                ? const SizedBox(
                    width: 14,
                    height: 14,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: Colors.white,
                    ),
                  )
                : const Icon(Icons.cloud_upload_outlined, size: 16),
            label: Text(_submitting ? '正在推送…' : '确认推送'),
          ),
        ],
      ],
    );
  }

  Widget _buildConfirmPreview(String urlPreview) {
    final req = _pendingRequest!;
    final jsonText = req.toPreviewJson(fullPicContent: _showFullBase64);
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: const Color(0xfff8fafd),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: const Color(0xffe4ecf6)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.data_object, size: 15, color: _blue),
              const SizedBox(width: 6),
              const Text(
                '待推送请求体 JSON 预览',
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: FontWeight.w800,
                  color: _ink,
                ),
              ),
              const Spacer(),
              if (req.picContent.length > 120)
                TextButton(
                  key: const ValueKey('sign-pic-toggle-base64'),
                  onPressed: _busy
                      ? null
                      : () => setState(() => _showFullBase64 = !_showFullBase64),
                  style: TextButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    padding: const EdgeInsets.symmetric(horizontal: 8),
                  ),
                  child: Text(
                    _showFullBase64 ? '折叠 Base64' : '展开完整 Base64',
                    style: const TextStyle(fontSize: 11.5),
                  ),
                ),
              TextButton.icon(
                key: const ValueKey('sign-pic-copy-json'),
                onPressed: _busy ? null : _copyFullJson,
                style: TextButton.styleFrom(
                  visualDensity: VisualDensity.compact,
                  padding: const EdgeInsets.symmetric(horizontal: 8),
                ),
                icon: const Icon(Icons.copy_outlined, size: 14),
                label: const Text('复制 JSON', style: TextStyle(fontSize: 11.5)),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
            decoration: BoxDecoration(
              color: const Color(0xffeaf2ff),
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: const Color(0xffbfdbfe)),
            ),
            child: SelectableText(
              urlPreview,
              style: const TextStyle(
                fontSize: 11.5,
                fontFamily: _mono,
                fontWeight: FontWeight.w700,
                color: _blue,
              ),
            ),
          ),
          const SizedBox(height: 10),
          Container(
            width: double.infinity,
            constraints: const BoxConstraints(maxHeight: 320),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: const Color(0xff0f172a),
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: const Color(0xff1e293b)),
            ),
            child: SingleChildScrollView(
              child: SelectableText(
                jsonText,
                key: const ValueKey('sign-pic-json-preview'),
                style: const TextStyle(
                  fontSize: 12,
                  height: 1.5,
                  fontFamily: _mono,
                  color: Color(0xffe2e8f0),
                ),
              ),
            ),
          ),
          const SizedBox(height: 8),
          Text(
            '请核对接口路由与请求体字段无误后再点击「确认推送」（图片来源：${_sourceLabel ?? '图片'}，大小：${((_imageBytes?.length ?? 0) / 1024).toStringAsFixed(1)} KB）。',
            style: const TextStyle(fontSize: 11.5, color: _muted),
          ),
        ],
      ),
    );
  }

  Widget _kvRow(String label, String value) => Row(
    children: [
      SizedBox(
        width: 68,
        child: Text(
          label,
          style: const TextStyle(fontSize: 11.5, color: _muted),
        ),
      ),
      Expanded(
        child: Text(
          value,
          style: const TextStyle(
            fontSize: 11.5,
            fontFamily: _mono,
            fontWeight: FontWeight.w600,
            color: _ink,
          ),
        ),
      ),
    ],
  );
}
