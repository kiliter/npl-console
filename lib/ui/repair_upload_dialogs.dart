import 'dart:typed_data';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import '../core/contracts.dart';

const _muted = Color(0xff7f91ab);

/// 上传前的内部备份提示：用户主动点击「保存备份文件」才弹出系统保存框，
/// 保存成功后点「已备份，继续」进入后续确认；任何取消都返回 null 终止上传。
Future<String?> promptRepairBackup(
  BuildContext context,
  String assetName,
  Uint8List bytes,
) async {
  String? savedPath;
  final confirmed = await showDialog<bool>(
    context: context,
    barrierDismissible: false,
    builder: (dialogContext) => StatefulBuilder(
      builder: (dialogContext, setState) => AlertDialog(
        title: const Text('备份当前单据（上传前必做）'),
        content: SizedBox(
          width: 520,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text('上传修复文件前，请先把当前单据 PDF 保存到本地留存，以便上传异常时恢复。'),
              if (savedPath != null) ...[
                const SizedBox(height: 10),
                const Text(
                  '已保存到：',
                  style: TextStyle(fontSize: 12, color: _muted),
                ),
                SelectableText(
                  savedPath!,
                  style: const TextStyle(fontFamily: 'Menlo', fontSize: 12),
                ),
              ],
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('取消上传'),
          ),
          if (savedPath == null)
            FilledButton.icon(
              onPressed: () async {
                final path = await FilePicker.saveFile(
                  fileName: assetName.replaceAll(RegExp(r'[\\/:*?"<>|]'), '_'),
                  bytes: bytes,
                  dialogTitle: '备份当前单据 PDF（上传前必做）',
                );
                if (path != null) setState(() => savedPath = '$path');
              },
              icon: const Icon(Icons.save_alt, size: 18),
              label: const Text('保存备份文件'),
            )
          else
            FilledButton(
              onPressed: () => Navigator.pop(dialogContext, true),
              child: const Text('已备份，继续'),
            ),
        ],
      ),
    ),
  );
  return confirmed == true ? savedPath : null;
}

/// 第一级确认：展示单据号、CRM 流水号（受理流水）、业务月份与修复文件，
/// 目标 OBS 参数按当前文件预填、允许修改；返回确认后的目标参数，取消返回 null。
Future<Record?> confirmRepairTarget(
  BuildContext context,
  Record work,
  String fileName,
  int fileSize,
  Record preset,
) {
  final bucket = TextEditingController(text: '${preset['bucketName']}');
  final object = TextEditingController(text: '${preset['objectName']}');
  final ext8 = TextEditingController(text: '${preset['ext8']}');
  // 控制器不手动 dispose：关闭动画期间 TextField 仍在树中，
  // 提前释放会触发 use-after-dispose；该弹窗为低频手动操作，影响可忽略。
  return showDialog<Record>(
    context: context,
    barrierDismissible: false,
    builder: (dialogContext) => AlertDialog(
      title: const Text('确认单据信息（1 / 3）'),
      content: SizedBox(
        width: 520,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('单据号：${work['caseNo'] ?? '—'}'),
              const SizedBox(height: 6),
              Text('CRM 流水号（受理流水）：${work['sysAccept'] ?? '—'}'),
              const SizedBox(height: 6),
              Text('业务月份：${work['opMonth'] ?? '—'}'),
              const Divider(height: 28),
              Text(
                '修复文件：$fileName · ${(fileSize / 1024).toStringAsFixed(1)} KB',
              ),
              const SizedBox(height: 12),
              TextField(
                controller: bucket,
                decoration: const InputDecoration(
                  labelText: 'OBS 桶 bucketName',
                  isDense: true,
                ),
              ),
              const SizedBox(height: 8),
              TextField(
                controller: object,
                decoration: const InputDecoration(
                  labelText: '对象名 objectName',
                  isDense: true,
                ),
              ),
              const SizedBox(height: 8),
              TextField(
                controller: ext8,
                decoration: const InputDecoration(
                  labelText: '加密标识 ext8',
                  isDense: true,
                ),
              ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(dialogContext),
          child: const Text('取消'),
        ),
        FilledButton(
          onPressed: () {
            if (bucket.text.trim().isEmpty || object.text.trim().isEmpty) {
              return;
            }
            Navigator.pop(dialogContext, {
              'bucketName': bucket.text.trim(),
              'objectName': object.text.trim(),
              'ext8': ext8.text.trim().isEmpty ? '0' : ext8.text.trim(),
            });
          },
          child: const Text('确认无误，继续'),
        ),
      ],
    ),
  );
}

/// 第二级确认：展示备份保存路径，必须勾选确认已备份才能继续。
Future<bool> confirmRepairBackup(
  BuildContext context,
  String backupPath,
) async {
  var checked = false;
  final result = await showDialog<bool>(
    context: context,
    barrierDismissible: false,
    builder: (dialogContext) => StatefulBuilder(
      builder: (dialogContext, setState) => AlertDialog(
        title: const Text('确认备份（2 / 3）'),
        content: SizedBox(
          width: 520,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text('当前单据 PDF 已备份到：'),
              const SizedBox(height: 6),
              SelectableText(
                backupPath,
                style: const TextStyle(fontFamily: 'Menlo', fontSize: 12),
              ),
              CheckboxListTile(
                contentPadding: EdgeInsets.zero,
                controlAffinity: ListTileControlAffinity.leading,
                value: checked,
                onChanged: (value) => setState(() => checked = value ?? false),
                title: const Text('我确认当前单据已备份到本地留存'),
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
            onPressed: checked
                ? () => Navigator.pop(dialogContext, true)
                : null,
            child: const Text('已备份，继续'),
          ),
        ],
      ),
    ),
  );
  return result ?? false;
}

/// 第三级确认：红色警示的最终确认，点击「确认修复」才真正发起上传。
Future<bool> confirmRepairFinal(
  BuildContext context,
  String fileName,
  Record target,
) async {
  final result = await showDialog<bool>(
    context: context,
    barrierDismissible: false,
    builder: (dialogContext) => AlertDialog(
      title: const Text('确认修复（3 / 3）'),
      content: SizedBox(
        width: 520,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              '即将用「$fileName」覆盖 OBS 中的同名对象，此操作不可撤销！',
              style: const TextStyle(
                color: Colors.red,
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: 10),
            Text('OBS 桶：${target['bucketName']}'),
            const SizedBox(height: 6),
            Text('对象名：${target['objectName']}'),
            const SizedBox(height: 6),
            Text('加密标识 ext8：${target['ext8']}'),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(dialogContext, false),
          child: const Text('取消'),
        ),
        FilledButton(
          style: FilledButton.styleFrom(backgroundColor: Colors.red),
          onPressed: () => Navigator.pop(dialogContext, true),
          child: const Text('确认修复'),
        ),
      ],
    ),
  );
  return result ?? false;
}
