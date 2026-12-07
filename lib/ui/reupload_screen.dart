import 'package:flutter/material.dart';
import '../core/maintenance_controller.dart';
import 'listenable_selector.dart';
import 'sign_pic_reupload_dialog.dart';

const _ink = Color(0xff0f1e36),
    _muted = Color(0xff64748b),
    _blue = Color(0xff2563eb),
    _line = Color(0xffdde6f1),
    _ok = Color(0xff0d8a6a),
    _seal = Color(0xffc8372d),
    _mono = 'Menlo';

/// 补传标签页：集中承载甩单签字图片补传等业务补传入口，并展示本次会话补传记录。
class ReuploadScreen extends StatefulWidget {
  final MaintenanceController controller;
  final PickLocalImageFn? pickLocalImage;

  const ReuploadScreen({
    super.key,
    required this.controller,
    this.pickLocalImage,
  });

  @override
  State<ReuploadScreen> createState() => _ReuploadScreenState();
}

class _ReuploadScreenState extends State<ReuploadScreen> {
  final List<SignPicReuploadRecord> _records = [];

  Future<void> _openSignPicDialog() async {
    final record = await showSignPicReuploadDialog(
      context,
      controller: widget.controller,
      pickLocalImage: widget.pickLocalImage,
    );
    if (record == null || !mounted) return;
    setState(() => _records.insert(0, record));
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          '甩单签字图片补传成功 · crmId=${record.crmId} · picSeq=${record.picSeq}',
        ),
      ),
    );
  }

  String _formatTime(DateTime t) =>
      '${t.hour.toString().padLeft(2, '0')}:'
      '${t.minute.toString().padLeft(2, '0')}:'
      '${t.second.toString().padLeft(2, '0')}';

  @override
  Widget build(BuildContext context) => ColoredBox(
    color: const Color(0xffeef2f7),
    child: Column(
      children: [
        _toolbar(),
        Expanded(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 960),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _actionSection(),
                    const SizedBox(height: 16),
                    _historySection(),
                  ],
                ),
              ),
            ),
          ),
        ),
      ],
    ),
  );

  Widget _toolbar() => Container(
    padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
    decoration: const BoxDecoration(
      color: Colors.white,
      border: Border(bottom: BorderSide(color: _line)),
    ),
    child: Row(
      children: [
        Container(
          width: 32,
          height: 32,
          decoration: BoxDecoration(
            color: const Color(0xffeaf2ff),
            borderRadius: BorderRadius.circular(8),
            border: Border.all(color: const Color(0xffbfdbfe)),
          ),
          child: const Icon(Icons.cloud_upload_outlined, size: 17, color: _blue),
        ),
        const SizedBox(width: 10),
        const Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                '业务补传',
                style: TextStyle(
                  fontSize: 15,
                  fontWeight: FontWeight.w800,
                  color: _ink,
                ),
              ),
              Text(
                '调用业务接口补传缺失影像；所有请求均记录到接口日志',
                style: TextStyle(fontSize: 11.5, color: _muted),
              ),
            ],
          ),
        ),
        ListenableSelector<String>(
          listenable: widget.controller,
          selector: () => widget.controller.settings.current.name,
          builder: (_, envName) => Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
            decoration: BoxDecoration(
              color: const Color(0xfff1f5fb),
              borderRadius: BorderRadius.circular(999),
              border: Border.all(color: _line),
            ),
            child: Text(
              envName.isEmpty ? '未配置环境' : '当前环境 · $envName',
              style: const TextStyle(
                fontSize: 11.5,
                fontWeight: FontWeight.w600,
                color: _ink,
              ),
            ),
          ),
        ),
      ],
    ),
  );

  Widget _actionSection() => Container(
    padding: const EdgeInsets.all(18),
    decoration: BoxDecoration(
      color: Colors.white,
      borderRadius: BorderRadius.circular(14),
      border: Border.all(color: _line),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const Text(
          '补传功能',
          style: TextStyle(
            fontSize: 13.5,
            fontWeight: FontWeight.w800,
            color: _ink,
          ),
        ),
        const SizedBox(height: 12),
        Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            color: const Color(0xfff8fafd),
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: const Color(0xffe4ecf6)),
          ),
          child: Wrap(
            spacing: 16,
            runSpacing: 12,
            crossAxisAlignment: WrapCrossAlignment.center,
            alignment: WrapAlignment.spaceBetween,
            children: [
              const Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.draw_outlined, size: 17, color: _blue),
                      SizedBox(width: 6),
                      Text(
                        '甩单签字图片补传',
                        style: TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w700,
                          color: _ink,
                        ),
                      ),
                    ],
                  ),
                  SizedBox(height: 4),
                  Text(
                    '接口：POST /cmdjs00301/agapi/pic/save · 支持本地图片上传或从 OBS（receipt+地市 / picSeq.jpg）拉取转 Base64 并自动计算 MD5',
                    style: TextStyle(fontSize: 12, color: _muted),
                  ),
                ],
              ),
              FilledButton.icon(
                key: const ValueKey('open-sign-pic-reupload-btn'),
                onPressed: _openSignPicDialog,
                icon: const Icon(Icons.add_photo_alternate_outlined, size: 17),
                label: const Text('甩单签字图片补传'),
              ),
            ],
          ),
        ),
      ],
    ),
  );

  Widget _historySection() => Container(
    padding: const EdgeInsets.all(18),
    decoration: BoxDecoration(
      color: Colors.white,
      borderRadius: BorderRadius.circular(14),
      border: Border.all(color: _line),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            const Text(
              '本次补传记录',
              style: TextStyle(
                fontSize: 13.5,
                fontWeight: FontWeight.w800,
                color: _ink,
              ),
            ),
            const SizedBox(width: 8),
            Text(
              '共 ${_records.length} 条',
              style: const TextStyle(fontSize: 12, color: _muted),
            ),
            const Spacer(),
            if (_records.isNotEmpty)
              TextButton(
                onPressed: () => setState(_records.clear),
                child: const Text('清空记录', style: TextStyle(fontSize: 12)),
              ),
          ],
        ),
        const SizedBox(height: 10),
        if (_records.isEmpty)
          Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(vertical: 28, horizontal: 16),
            decoration: BoxDecoration(
              color: const Color(0xfff8fafd),
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: const Color(0xffe4ecf6)),
            ),
            child: const Column(
              children: [
                Icon(Icons.history_outlined, size: 28, color: _muted),
                SizedBox(height: 6),
                Text(
                  '暂无补传记录，点击上方「甩单签字图片补传」发起操作。',
                  style: TextStyle(fontSize: 12.5, color: _muted),
                ),
              ],
            ),
          )
        else
          Column(
            children: [
              for (var i = 0; i < _records.length; i++) ...[
                if (i > 0) const SizedBox(height: 8),
                _recordTile(_records[i]),
              ],
            ],
          ),
      ],
    ),
  );

  Widget _recordTile(SignPicReuploadRecord item) {
    final ok = item.result.success;
    final badgeColor = ok ? _ok : _seal;
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: const Color(0xfff8fafd),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: const Color(0xffe4ecf6)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                decoration: BoxDecoration(
                  color: badgeColor.withValues(alpha: .1),
                  borderRadius: BorderRadius.circular(999),
                  border: Border.all(color: badgeColor.withValues(alpha: .35)),
                ),
                child: Text(
                  ok ? '成功' : '失败',
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w700,
                    color: badgeColor,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  'crmId: ${item.crmId} · picSeq: ${item.picSeq} · region: ${item.region}',
                  style: const TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w700,
                    fontFamily: _mono,
                    color: _ink,
                  ),
                ),
              ),
              Text(
                '${_formatTime(item.time)} · ${item.result.durationMs} ms',
                style: const TextStyle(
                  fontSize: 11,
                  fontFamily: _mono,
                  color: _muted,
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            '${item.sourceLabel} · ${(item.imageBytes / 1024).toStringAsFixed(1)} KB · MD5: ${item.picMD5}',
            style: const TextStyle(
              fontSize: 11.5,
              fontFamily: _mono,
              color: _muted,
            ),
          ),
          const SizedBox(height: 4),
          Text(
            item.result.message,
            style: TextStyle(
              fontSize: 12,
              color: ok ? _ok : _seal,
              fontWeight: FontWeight.w600,
            ),
          ),
        ],
      ),
    );
  }
}
