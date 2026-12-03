import 'repair_connections.dart';
import '../../core/pdf_diagnostics.dart';
import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';
import 'package:flutter/gestures.dart' show DragStartBehavior;
import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart' show compute;
import 'package:file_picker/file_picker.dart';
import '../../core/batch_repair/pdf_optimizer.dart';
import '../../core/contracts.dart';
import '../../core/maintenance_controller.dart';
import '../../core/pdf_editor/edit_session.dart';
import '../listenable_selector.dart';
import '../repair_upload_dialogs.dart';
import 'editor_canvas.dart';
import 'repair_preview.dart';

class PdfEditorScreen extends StatefulWidget {
  final MaintenanceController controller;
  final PdfEditSession? session;
  const PdfEditorScreen({super.key, required this.controller, this.session});
  @override
  State<PdfEditorScreen> createState() => PdfEditorScreenState();
}

class PdfEditorScreenState extends State<PdfEditorScreen> {
  late final PdfEditSession session = widget.session ?? PdfEditSession();
  final oldNo = TextEditingController(), newNo = TextEditingController();
  final connections = RepairConnections();
  final selection = ValueNotifier<Map<String, RepairSelection>>({});
  final scrollLink = ValueNotifier<RepairScrollPosition?>(null);

  /// 两栏共享的缩放倍数与横向滚动位置，对照同一片区域。
  final zoom = ValueNotifier<double>(RepairZoom.min);
  final horizontalLink = ValueNotifier<RepairHorizontalPosition?>(null);
  final thumbnailLink = ValueNotifier<RepairThumbnailPosition?>(null);

  /// 宽屏三栏布局：左栏占（总宽 − 共享区 − 分隔条）的比例与共享区宽度。
  /// 拖动分隔条只改这里，画布实例不重建，只重新布局。
  final split = ValueNotifier<({double left, double shared})>(defaultSplit);
  static const defaultSplit = (left: .5, shared: 184.0);
  static const minCanvasWidth = 260.0, minShared = 140.0, maxShared = 420.0;
  static const handleWidth = 8.0;
  bool loading = false, saving = false, uploading = false, showSource = true;
  String? loadError;
  late String connection = jsonEncode(widget.controller.settings.toJson());
  late Object _settings = widget.controller.settings;
  int loadRevision = 0;
  bool get busy => session.busy || loading || saving || uploading;

  @override
  void initState() {
    super.initState();
    oldNo.text = session.source?.caseNo ?? '';
    newNo.text = session.target?.caseNo ?? '';
    _materialsRevision = session.materialsRevision;
    connections.setImages(session.materials);
    session.addListener(update);
    widget.controller.addListener(connectionChanged);
  }

  int _materialsRevision = 0;

  /// 会话通知不再整页 setState：顶栏、状态行、共享区与左右画布各自用
  /// [watch] 选择依赖字段局部重建。这里只在共享图片变化时同步连线数据。
  void update() {
    if (session.materialsRevision == _materialsRevision) return;
    _materialsRevision = session.materialsRevision;
    connections.setImages(session.materials);
    // 移出共享区、重置或重新加载后，及时释放不再使用的解码位图。
    RepairPreviewCache.of(session).prune();
  }

  /// 局部监听会话：仅 [select] 结果变化时重建 [build]。
  Widget watch<T>(T Function() select, Widget Function() build) =>
      ListenableSelector<T>(
        listenable: session,
        selector: select,
        builder: (context, _) => build(),
      );

  /// 缩放控件：两栏共用一个倍数；点中间的倍数恢复适应宽度。
  Widget zoomControls() => ValueListenableBuilder<double>(
    valueListenable: zoom,
    builder: (context, value, _) => Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        IconButton(
          key: const ValueKey('repair-zoom-out'),
          tooltip: '缩小',
          iconSize: 18,
          onPressed: value <= RepairZoom.min
              ? null
              : () => zoom.value = RepairZoom.down(value),
          icon: const Icon(Icons.zoom_out),
        ),
        Tooltip(
          message: 'Ctrl/⌘ + 滚轮或触控板捏合缩放，点击恢复适应宽度',
          child: TextButton(
            key: const ValueKey('repair-zoom-reset'),
            onPressed: value <= RepairZoom.min
                ? null
                : () => zoom.value = RepairZoom.min,
            child: SizedBox(
              width: 58,
              child: Text(
                RepairZoom.label(value),
                textAlign: TextAlign.center,
                style: const TextStyle(fontSize: 12),
              ),
            ),
          ),
        ),
        IconButton(
          key: const ValueKey('repair-zoom-in'),
          tooltip: '放大',
          iconSize: 18,
          onPressed: value >= RepairZoom.max
              ? null
              : () => zoom.value = RepairZoom.up(value),
          icon: const Icon(Icons.zoom_in),
        ),
      ],
    ),
  );

  /// 画布依赖：文档对象及其字节、当前快照、镜像页，以及是否可操作。
  /// 共享图片变化由画布内的 RepairPreview 自行监听，不在此重建整块画布。
  Object? _canvasKey(bool source) {
    final doc = source ? session.source : session.previewTarget;
    return (doc, doc?.bytes, doc?.snapshot, doc?.mirrorPages.length, busy);
  }

  void connectionChanged() {
    // 控制器任意变化都会回调；设置对象未替换时直接返回，免去每次序列化比较。
    final settings = widget.controller.settings;
    if (identical(settings, _settings)) return;
    _settings = settings;
    final next = jsonEncode(settings.toJson());
    if (next == connection) return;
    connection = next;
    loadRevision++;
    loading = false;
    selection.value = {};
    session.reset();
    if (mounted) setState(() => loadError = '连接环境已更改，请重新加载单据');
  }

  @override
  void dispose() {
    loadRevision++;
    widget.controller.removeListener(connectionChanged);
    session.removeListener(update);
    RepairPreviewCache.release(session);
    if (widget.session == null) session.dispose();
    oldNo.dispose();
    newNo.dispose();
    selection.dispose();
    scrollLink.dispose();
    split.dispose();
    zoom.dispose();
    horizontalLink.dispose();
    thumbnailLink.dispose();
    connections.dispose();
    super.dispose();
  }

  Future<bool> confirmDiscard() async {
    if (session.target?.dirty != true &&
        !session.needsSync &&
        session.materials.isEmpty) {
      return true;
    }
    return await showDialog<bool>(
          context: context,
          builder: (context) => AlertDialog(
            title: const Text('重新加载单据？'),
            content: const Text('当前修复结果和共享区将被清空，请先保存需要保留的单据。'),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(context, false),
                child: const Text('取消'),
              ),
              FilledButton(
                onPressed: () => Navigator.pop(context, true),
                child: const Text('重新加载'),
              ),
            ],
          ),
        ) ??
        false;
  }

  /// 从工单查询页直接送入一对新老单据号并自动开始加载。
  Future<void> loadPair({
    required String oldCaseNo,
    required String newCaseNo,
  }) async {
    if (busy) return;
    final sourceNo = oldCaseNo.trim(), targetNo = newCaseNo.trim();
    if (sourceNo.isEmpty || targetNo.isEmpty || sourceNo == targetNo) {
      setState(() => loadError = '请选择两个不同的单据号');
      return;
    }
    if (!await confirmDiscard() || !mounted) return;
    oldNo.text = sourceNo;
    newNo.text = targetNo;
    await load(skipConfirm: true);
  }

  Future<void> load({bool skipConfirm = false}) async {
    if (busy) return;
    final targetNo = newNo.text.trim(), sourceNo = oldNo.text.trim();
    if (targetNo.isEmpty || sourceNo.isEmpty) {
      setState(() => loadError = '请填写新老单据号');
      return;
    }
    if (targetNo == sourceNo) {
      setState(() => loadError = '新老单据号不能相同');
      return;
    }
    if (!skipConfirm && (!await confirmDiscard() || !mounted)) return;
    final revision = ++loadRevision;
    setState(() {
      loading = true;
      loadError = null;
    });
    try {
      final target = await PdfDiagnostics.trace(
        '目标单据查询及下载',
        () => widget.controller.loadEditorPdf(targetNo),
      );
      if (!mounted || revision != loadRevision) return;
      final source = await PdfDiagnostics.trace(
        '来源单据查询及下载',
        () => widget.controller.loadEditorPdf(sourceNo),
      );
      if (!mounted || revision != loadRevision) return;
      await session.load(
        targetNo,
        target.bytes,
        sourceNo: sourceNo,
        sourceBytes: source.bytes,
        targetWork: target.work,
      );
      if (!mounted || revision != loadRevision) return;
      selection.value = {};
      setState(() => showSource = true);
    } catch (e) {
      if (mounted && revision == loadRevision) {
        setState(
          () => loadError = e is FormatException
              ? e.message
              : '单据加载失败（${e.runtimeType}）',
        );
      }
    } finally {
      if (mounted && revision == loadRevision) setState(() => loading = false);
    }
  }

  Future<void> collect() async {
    await session.collectSelected(selection.value.values.toList());
    if (mounted && session.error == null) selection.value = {};
  }

  Future<void> synchronize() async {
    setState(() => loadError = null);
    await session.synchronize();
    if (mounted && session.error == null) setState(() => showSource = false);
  }

  Future<void> save() async {
    final doc = session.target;
    if (doc == null || busy || session.needsSync) {
      return;
    }
    final bytes = Uint8List.fromList(doc.bytes), revision = loadRevision;
    setState(() {
      saving = true;
      loadError = null;
    });
    try {
      final result = await FilePicker.saveFile(
        bytes: bytes,
        mimeType: 'application/pdf',
        fileName:
            '${doc.caseNo.replaceAll(RegExp(r'[\\/:*?"<>|]'), '_')}_修复.pdf',
        dialogTitle: '保存修复后的单据',
      );
      if (!mounted || result == null || revision != loadRevision) return;
      session.markSaved(bytes);
      final opt = session.optimization;
      final sizeText = bytes.length >= 1048576
          ? '${(bytes.length / 1048576).toStringAsFixed(2)} MB'
          : '${(bytes.length / 1024).toStringAsFixed(0)} KB';
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            opt == null
                ? '修复后的单据已保存到本地（$sizeText）'
                : '修复后的单据已保存到本地（$sizeText · ${opt.label}）',
          ),
        ),
      );
    } catch (e) {
      if (mounted) {
        setState(() => loadError = '保存失败（${e.runtimeType}），修复结果仍保留，可重试');
      }
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  /// 一键上传到 OBS：使用新单据号对应的 OBS 路径，先备份原始单据再经三级确认覆盖上传。
  Future<void> uploadToObs() async {
    final doc = session.target, work = session.targetWork;
    if (doc == null || work == null || busy || !doc.edited || session.needsSync) {
      return;
    }
    final bytes = Uint8List.fromList(doc.bytes);
    if (bytes.isEmpty) {
      setState(() => loadError = '修复后的单据为空，无法上传');
      return;
    }
    if (bytes.length > fileLimit) {
      setState(
        () => loadError =
            '当前单据 ${(bytes.length / 1048576).toStringAsFixed(2)} MB，超过上传接口 2MB 限制，无法上传',
      );
      return;
    }
    final Asset asset;
    final Record preset;
    try {
      asset = Asset.fromRecords(Category.work, [], work).single;
      preset = asset.obsBody(work, widget.controller.settings);
    } on FormatException catch (e) {
      setState(() => loadError = e.message);
      return;
    }
    final uploadFileName =
        '${doc.caseNo.replaceAll(RegExp(r'[\\/:*?"<>|]'), '_')}_修复.pdf';
    final revision = loadRevision;
    setState(() => loadError = null);

    // 备份新单据原始 PDF，未备份或取消立即终止。
    final backup = await promptRepairBackup(context, asset.name, doc.original);
    if (!mounted || revision != loadRevision) return;
    if (backup == null) {
      setState(() => loadError = '已取消备份，上传终止。');
      return;
    }
    // 第一级确认：核对单据信息与目标 OBS 路径。
    final target = await confirmRepairTarget(
      context,
      work,
      uploadFileName,
      bytes.length,
      preset,
    );
    if (!mounted || revision != loadRevision || target == null) return;
    // 第二级确认：确认原始单据已备份。
    final backupOk = await confirmRepairBackup(context, backup);
    if (!mounted || revision != loadRevision || !backupOk) return;
    // 第三级确认：最终确认覆盖 OBS 对象。
    final repairOk = await confirmRepairFinal(context, uploadFileName, target);
    if (!mounted || revision != loadRevision || !repairOk) return;

    setState(() {
      uploading = true;
      loadError = null;
    });
    try {
      await widget.controller.uploadFile(
        uploadFileName,
        bytes,
        '${target['bucketName']}',
        '${target['objectName']}',
        '${target['ext8']}',
        keepView: true,
      );
      if (!mounted || revision != loadRevision) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            '已上传到 OBS：${target['bucketName']} / ${target['objectName']}',
          ),
        ),
      );
    } catch (e) {
      if (mounted && revision == loadRevision) {
        setState(
          () => loadError = e is FormatException
              ? e.message
              : '上传失败（${e.runtimeType}）',
        );
      }
    } finally {
      if (mounted) setState(() => uploading = false);
    }
  }

  Future<void> copyPage(bool fromOld, int page) async {
    final doc = session.target,
        source = fromOld ? session.source : session.target;
    if (busy || doc == null || source == null) return;
    final revision = loadRevision;
    final choice = await showDialog<({int page, int insertAt})>(
      context: context,
      builder: (_) => _CopyPageDialog(
        fromOld: fromOld,
        page: page,
        sourceCount: source.snapshot.pageCount,
        targetCount: doc.snapshot.pageCount,
      ),
    );
    if (choice == null || !mounted || revision != loadRevision || busy) return;
    await session.copyPageToTarget(
      fromOld: fromOld,
      page: choice.page,
      insertAt: choice.insertAt,
    );
    if (mounted && session.error == null) setState(() => showSource = false);
  }

  Future<void> mirrorPage(int page) async {
    final doc = session.source, revision = loadRevision;
    if (doc == null || busy) return;
    final choice = await showDialog<({int page, int insertAt})>(
      context: context,
      builder: (_) => _CopyPageDialog(
        fromOld: true,
        page: page,
        sourceCount: doc.snapshot.pageCount,
        targetCount: doc.snapshot.pageCount,
        suggestedInsert: page + 1,
        mirror: true,
      ),
    );
    if (choice == null || !mounted || revision != loadRevision || busy) return;
    final before = doc.bytes;
    await session.mirrorSourcePage(
      page: choice.page,
      insertAt: choice.insertAt,
    );
    if (!mounted || revision != loadRevision || identical(before, doc.bytes)) {
      return;
    }
    // 尚未加入共享区的选框也跟随原页面，镜像页默认不选中任何图片。
    selection.value = {
      for (final item in selection.value.values)
        '${item.page >= choice.insertAt ? item.page + 1 : item.page}:${item.object.id}':
            (
              page: item.page >= choice.insertAt ? item.page + 1 : item.page,
              object: item.object,
              size: item.size,
            ),
    };
    setState(() => showSource = true);
  }

  Future<void> importImage() async {
    final doc = session.target, revision = loadRevision;
    if (doc == null || busy) return;
    setState(() {
      loading = true;
      loadError = null;
    });
    try {
      final files = await FilePicker.pickFiles(
        type: FileType.custom,
        allowedExtensions: ['png', 'jpg', 'jpeg', 'webp'],
        dialogTitle: '导入本地图片',
      );
      if (files.isEmpty || !mounted || revision != loadRevision) return;
      final file = files.single;
      if (await file.length() > 20 * 1024 * 1024) {
        throw const FormatException('图片文件不能超过 20 MiB');
      }
      final normalized = await compute(
        normalizeImportedImage,
        await file.readAsBytes(),
      );
      if (!mounted || revision != loadRevision) return;
      final choice = await showDialog<({int page, Rect bounds})>(
        context: context,
        builder: (_) => _ImportImageDialog(
          document: doc,
          png: normalized.png,
          ratio: normalized.ratio,
        ),
      );
      if (choice == null || !mounted || revision != loadRevision) return;
      await session.importLocalImage(
        normalized.png,
        file.name,
        choice.page,
        choice.bounds,
      );
      if (mounted && session.error == null) setState(() => showSource = false);
    } catch (e) {
      if (mounted && revision == loadRevision) {
        setState(
          () => loadError = e is FormatException ? e.message : '本地图片导入失败',
        );
      }
    } finally {
      if (mounted && revision == loadRevision) setState(() => loading = false);
    }
  }

  Widget document(bool source) =>
      watch(() => _canvasKey(source), () => _document(source));

  Widget _document(bool source) {
    final doc = source ? session.source : session.previewTarget;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
          decoration: const BoxDecoration(
            color: Colors.white,
            border: Border(bottom: BorderSide(color: Color(0xffdde6f1))),
          ),
          child: Row(
            children: [
              Container(
                width: 8,
                height: 8,
                decoration: BoxDecoration(
                  color: source
                      ? const Color(0xff2563eb)
                      : const Color(0xff10b981),
                  shape: BoxShape.circle,
                ),
              ),
              const SizedBox(width: 7),
              Expanded(
                child: Text(
                  '${source ? '旧单据 · 选择图片' : '新单据 · 修复预览'}${doc == null ? '' : '  ${doc.caseNo}'}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    fontWeight: FontWeight.w700,
                    fontSize: 12.5,
                    color: Color(0xff0f1e36),
                  ),
                ),
              ),
              // 待应用状态不切换 busy、不重建画布，单独监听。
              if (doc != null)
                watch(
                  () => (session.needsSync, doc.snapshot.pageCount),
                  () => Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 7,
                      vertical: 2,
                    ),
                    decoration: BoxDecoration(
                      color: !source && session.needsSync
                          ? const Color(0xfffef5e7)
                          : const Color(0xfff4f7fb),
                      borderRadius: BorderRadius.circular(999),
                      border: Border.all(
                        color: !source && session.needsSync
                            ? const Color(0xfff8d8a5)
                            : const Color(0xffdde6f1),
                      ),
                    ),
                    child: Text(
                      !source && session.needsSync
                          ? '• 实时预览 · 待应用'
                          : '共 ${doc.snapshot.pageCount} 页',
                      style: TextStyle(
                        fontSize: 10,
                        fontWeight: FontWeight.w600,
                        color: !source && session.needsSync
                            ? const Color(0xffc66908)
                            : const Color(0xff7f91ab),
                      ),
                    ),
                  ),
                ),
            ],
          ),
        ),
        Expanded(
          child: doc == null
              ? Center(
                  child: Text(
                    source ? '加载后，选择需要同步的旧单据图片' : '加入共享区后，在这里实时预览',
                    style: const TextStyle(color: Color(0xff7f91ab)),
                  ),
                )
              : EditorCanvas(
                  key: ValueKey(source ? 'source-canvas' : 'target-canvas'),
                  document: doc,
                  engine: session.engine,
                  source: source,
                  enabled: !busy,
                  selection: selection,
                  onCopyPage: (page) => copyPage(source, page),
                  onMirrorPage: source ? mirrorPage : null,
                  scrollLink: scrollLink,
                  zoom: zoom,
                  horizontalLink: horizontalLink,
                  thumbnailLink: thumbnailLink,
                  connections: connections,
                  session: source ? null : session,
                ),
        ),
      ],
    );
  }

  /// 共享区只依赖共享图片、可操作状态与新单据页数（判断“缺页”）。
  Widget shared(bool compact) => watch(
    () => (session.materialsRevision, busy, session.target?.snapshot.pageCount),
    () => _shared(compact),
  );

  Widget _shared(bool compact) => NotificationListener<ScrollNotification>(
    onNotification: (_) {
      connections.refresh();
      return false;
    },
    child: Container(
      decoration: const BoxDecoration(
        color: Colors.white,
        border: Border.symmetric(
          vertical: BorderSide(color: Color(0xffdde6f1)),
        ),
      ),
      padding: const EdgeInsets.all(8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              const Icon(
                Icons.collections_outlined,
                size: 15,
                color: Color(0xff2563eb),
              ),
              const SizedBox(width: 5),
              Text(
                '共享区 ${session.materials.length}',
                style: const TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w700,
                  color: Color(0xff0f1e36),
                ),
              ),
              const Spacer(),
              const Icon(Icons.bolt, size: 14, color: Color(0xff0d8a6a)),
            ],
          ),
          const SizedBox(height: 6),
          Expanded(
            child: session.materials.isEmpty
                ? const Center(
                    child: Text(
                      '选图或导入后实时预览',
                      textAlign: TextAlign.center,
                      style: TextStyle(color: Color(0xff7f91ab), fontSize: 11),
                    ),
                  )
                : GridView.builder(
                    scrollDirection: compact ? Axis.horizontal : Axis.vertical,
                    gridDelegate: compact
                        ? const SliverGridDelegateWithFixedCrossAxisCount(
                            crossAxisCount: 1,
                            mainAxisExtent: 86,
                            mainAxisSpacing: 6,
                          )
                        : const SliverGridDelegateWithFixedCrossAxisCount(
                            crossAxisCount: 2,
                            childAspectRatio: 1.12,
                            crossAxisSpacing: 6,
                            mainAxisSpacing: 6,
                          ),
                    itemCount: session.materials.length,
                    itemBuilder: (context, index) {
                      final image = session.materials[index];
                      final missing =
                          session.targetPage(image) >=
                          (session.target?.snapshot.pageCount ?? 0);
                      final color = image.staged
                          ? const Color(0xff7c3aed)
                          : image.local
                          ? const Color(0xffc66908)
                          : const Color(0xff2563eb);
                      final card = Tooltip(
                        message: image.staged
                            ? '暂存图片：拖到右侧页面放置，拖到页面外不改变位置'
                            : '${image.source}${missing ? ' · 新单据暂无对应页' : ''}',
                        child: Container(
                          decoration: BoxDecoration(
                            color: const Color(0xfff5f8fc),
                            borderRadius: BorderRadius.circular(8),
                            border: Border.all(
                              color: missing
                                  ? const Color(0xfff8d8a5)
                                  : const Color(0xffdde6f1),
                            ),
                          ),
                          child: Column(
                            children: [
                              Expanded(
                                child: Stack(
                                  children: [
                                    Positioned.fill(
                                      child: Padding(
                                        padding: const EdgeInsets.all(4),
                                        child: Image.memory(
                                          image.png,
                                          fit: BoxFit.contain,
                                          cacheWidth: 160,
                                        ),
                                      ),
                                    ),
                                    Positioned(
                                      right: 0,
                                      top: 0,
                                      child: SizedBox(
                                        width: 24,
                                        height: 24,
                                        child: IconButton(
                                          tooltip: '移除第 ${index + 1} 张图片',
                                          padding: EdgeInsets.zero,
                                          iconSize: 13,
                                          onPressed: busy
                                              ? null
                                              : () => session.removeMaterial(
                                                  image,
                                                ),
                                          icon: const Icon(Icons.close),
                                        ),
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              Container(
                                width: double.infinity,
                                padding: const EdgeInsets.symmetric(
                                  vertical: 2,
                                ),
                                decoration: BoxDecoration(
                                  color: color.withValues(alpha: .1),
                                  borderRadius: const BorderRadius.vertical(
                                    bottom: Radius.circular(7),
                                  ),
                                ),
                                child: Text(
                                  image.staged
                                      ? (image.targetPage == -1
                                            ? '暂存 · 拖到右侧'
                                            : '暂存 · ${image.targetPage! + 1}页')
                                      : image.local
                                      ? '本地 · ${image.targetPage! + 1}页'
                                      : '旧图 · ${image.page}页${missing ? ' 缺页' : ''}',
                                  textAlign: TextAlign.center,
                                  maxLines: 1,
                                  style: TextStyle(
                                    fontSize: 10,
                                    fontWeight: FontWeight.w600,
                                    color: color,
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ),
                      );
                      final hoverCard = RepairSharedAnchor(
                        key: ValueKey(image),
                        connections: connections,
                        image: image,
                        child: card,
                      );
                      if (!image.staged) return hoverCard;
                      return Draggable<SharedPdfImage>(
                        data: image,
                        maxSimultaneousDrags: busy ? 0 : 1,
                        dragAnchorStrategy: pointerDragAnchorStrategy,
                        feedback: Material(
                          elevation: 6,
                          borderRadius: BorderRadius.circular(6),
                          child: SizedBox(
                            width: 100,
                            height: 70,
                            child: Image.memory(
                              image.png,
                              fit: BoxFit.contain,
                              cacheWidth: 200,
                            ),
                          ),
                        ),
                        childWhenDragging: Opacity(
                          opacity: .35,
                          child: hoverCard,
                        ),
                        child: hoverCard,
                      );
                    },
                  ),
          ),
        ],
      ),
    ),
  );

  Widget _inputPill({
    required bool source,
    required TextEditingController controller,
    required bool compact,
    ValueChanged<String>? onSubmitted,
  }) => Container(
    padding: const EdgeInsets.fromLTRB(6, 2, 10, 2),
    decoration: BoxDecoration(
      color: const Color(0xfff4f7fb),
      borderRadius: BorderRadius.circular(9),
      border: Border.all(color: const Color(0xffdde6f1)),
    ),
    child: Row(
      children: [
        if (!compact) ...[
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
            decoration: BoxDecoration(
              color: source ? const Color(0xffeaf2ff) : const Color(0xffe6f7f2),
              borderRadius: BorderRadius.circular(6),
            ),
            child: Text(
              source ? '来源' : '目标',
              style: TextStyle(
                fontSize: 10.5,
                fontWeight: FontWeight.w700,
                color: source
                    ? const Color(0xff2563eb)
                    : const Color(0xff0d8a6a),
              ),
            ),
          ),
          const SizedBox(width: 7),
        ],
        Expanded(
          child: TextField(
            controller: controller,
            enabled: !busy,
            onSubmitted: onSubmitted,
            style: const TextStyle(
              fontFamily: 'Menlo',
              fontSize: 12,
              fontWeight: FontWeight.w600,
              color: Color(0xff0f1e36),
            ),
            decoration: InputDecoration(
              labelText: source ? '旧单据号' : '新单据号',
              floatingLabelStyle: const TextStyle(
                fontSize: 10,
                color: Color(0xff7f91ab),
              ),
              isDense: true,
              filled: false,
              border: InputBorder.none,
              enabledBorder: InputBorder.none,
              focusedBorder: InputBorder.none,
              disabledBorder: InputBorder.none,
              contentPadding: const EdgeInsets.symmetric(vertical: 4),
            ),
          ),
        ),
      ],
    ),
  );

  Widget _actionButtons() => Wrap(
    spacing: 8,
    runSpacing: 4,
    crossAxisAlignment: WrapCrossAlignment.center,
    children: [
      OutlinedButton(
        onPressed: busy ? null : load,
        child: Text(loading ? '加载中…' : '加载单据'),
      ),
      ValueListenableBuilder<Map<String, RepairSelection>>(
        valueListenable: selection,
        builder: (context, selected, _) => OutlinedButton(
          onPressed: busy || selected.isEmpty ? null : collect,
          child: Text(selected.isEmpty ? '加入共享区' : '加入共享区（${selected.length}）'),
        ),
      ),
      OutlinedButton.icon(
        onPressed: busy || session.target == null ? null : importImage,
        icon: const Icon(Icons.add_photo_alternate_outlined, size: 16),
        label: const Text('导入本地图片'),
      ),
      FilledButton(
        onPressed: busy || session.target == null || !session.needsSync
            ? null
            : synchronize,
        child: const Text('应用'),
      ),
      OutlinedButton.icon(
        onPressed: busy || session.target?.edited != true || session.needsSync
            ? null
            : save,
        icon: const Icon(Icons.save_alt, size: 16),
        label: Text(saving ? '保存中…' : '保存到本地'),
      ),
      OutlinedButton.icon(
        key: const ValueKey('repair-upload-obs'),
        onPressed:
            busy ||
                session.target?.edited != true ||
                session.needsSync ||
                session.targetWork == null
            ? null
            : uploadToObs,
        icon: const Icon(Icons.cloud_upload_outlined, size: 16),
        label: Text(uploading ? '上传中…' : '上传到 OBS'),
      ),
      zoomControls(),
    ],
  );

  Widget _legendTooltipIcon() => Tooltip(
    message: '连线颜色图例：\n• 蓝色：旧单据图片同步\n• 紫色：右侧页面暂存\n• 琥珀：本地图片导入',
    waitDuration: const Duration(milliseconds: 150),
    child: Container(
      height: 30,
      padding: const EdgeInsets.symmetric(horizontal: 8),
      decoration: BoxDecoration(
        color: const Color(0xfff4f7fb),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: const Color(0xffdde6f1)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          for (final c in const [
            Color(0xff2563eb),
            Color(0xff7c3aed),
            Color(0xffc66908),
          ])
            Container(
              width: 6,
              height: 6,
              margin: const EdgeInsets.symmetric(horizontal: 2),
              decoration: BoxDecoration(color: c, shape: BoxShape.circle),
            ),
        ],
      ),
    ),
  );

  Widget _helpTooltipIcon() => Tooltip(
    message:
        '操作说明：\n• 按住 Ctrl / ⌘ 多选加入共享区，按当前页序实时预览\n• 右键可镜像、复制或删除图片，点击「应用」后保存\n• Ctrl / ⌘ + 滚轮缩放，两侧同步滚动',
    waitDuration: const Duration(milliseconds: 150),
    child: Container(
      width: 30,
      height: 30,
      decoration: BoxDecoration(
        color: const Color(0xfff4f7fb),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: const Color(0xffdde6f1)),
      ),
      child: const Icon(
        Icons.help_outline_rounded,
        size: 16,
        color: Color(0xff4a5d78),
      ),
    ),
  );

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, constraints) {
      final compact = constraints.maxWidth < 900;
      return RepairConnectionOverlay(
        connections: connections,
        enabled: !compact,
        child: Column(
          children: [
            Container(
              margin: compact
                  ? EdgeInsets.zero
                  : const EdgeInsets.fromLTRB(12, 8, 12, 6),
              padding: compact
                  ? const EdgeInsets.fromLTRB(12, 8, 12, 6)
                  : const EdgeInsets.fromLTRB(12, 9, 12, 8),
              decoration: compact
                  ? null
                  : BoxDecoration(
                      color: Colors.white,
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(color: const Color(0xffdde6f1)),
                    ),
              child: Column(
                children: [
                  watch(
                    () => busy,
                    () => Row(
                      children: [
                        Expanded(
                          child: _inputPill(
                            source: true,
                            controller: oldNo,
                            compact: compact,
                          ),
                        ),
                        const Padding(
                          padding: EdgeInsets.symmetric(horizontal: 8),
                          child: Icon(
                            Icons.arrow_forward,
                            size: 17,
                            color: Color(0xff7f91ab),
                          ),
                        ),
                        Expanded(
                          child: _inputPill(
                            source: false,
                            controller: newNo,
                            compact: compact,
                            onSubmitted: (_) => load(),
                          ),
                        ),
                        const SizedBox(width: 8),
                        _legendTooltipIcon(),
                        const SizedBox(width: 6),
                        _helpTooltipIcon(),
                      ],
                    ),
                  ),
                  const SizedBox(height: 6),
                  Align(
                    alignment: Alignment.centerLeft,
                    child: watch(
                      () => (
                        busy,
                        session.target,
                        session.targetWork,
                        session.target?.bytes,
                        session.target?.saved,
                        session.needsSync,
                      ),
                      () => _actionButtons(),
                    ),
                  ),
                ],
              ),
            ),
            watch(
              () => session.signatureAlign,
              () {
                final align = session.signatureAlign;
                if (align == null) return const SizedBox.shrink();
                return Container(
                  key: const ValueKey('repair-signature-align-banner'),
                  margin: const EdgeInsets.fromLTRB(12, 0, 12, 6),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 5,
                  ),
                  decoration: BoxDecoration(
                    color: align.paddedOld
                        ? const Color(0xffeff6ff)
                        : const Color(0xffecfdf5),
                    borderRadius: BorderRadius.circular(8),
                    border: Border.all(
                      color: align.paddedOld
                          ? const Color(0xffbfdbfe)
                          : const Color(0xffa7f3d0),
                    ),
                  ),
                  child: Row(
                    children: [
                      Icon(
                        align.paddedOld
                            ? Icons.flip_rounded
                            : Icons.auto_fix_high_rounded,
                        size: 15,
                        color: align.paddedOld
                            ? const Color(0xff2563eb)
                            : const Color(0xff0d8a6a),
                      ),
                      const SizedBox(width: 6),
                      Expanded(
                        child: Text(
                          align.summary,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 11,
                            fontWeight: FontWeight.w600,
                            color: align.paddedOld
                                ? const Color(0xff1e3a8a)
                                : const Color(0xff065f46),
                          ),
                        ),
                      ),
                    ],
                  ),
                );
              },
            ),
            watch(
              () => (
                session.source?.snapshot.pageCount,
                session.target?.snapshot.pageCount,
              ),
              () =>
                  session.source == null ||
                      session.target == null ||
                      session.source!.snapshot.pageCount ==
                          session.target!.snapshot.pageCount
                  ? const SizedBox.shrink()
                  : Container(
                      margin: const EdgeInsets.fromLTRB(12, 0, 12, 6),
                      padding: const EdgeInsets.symmetric(
                        horizontal: 10,
                        vertical: 5,
                      ),
                      decoration: BoxDecoration(
                        color: const Color(0xfffef5e7),
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(color: const Color(0xfff8d8a5)),
                      ),
                      child: Row(
                        children: [
                          const Icon(
                            Icons.info_outline,
                            size: 16,
                            color: Color(0xffc66908),
                          ),
                          const SizedBox(width: 6),
                          Expanded(
                            child: Text(
                              '页数不一致：旧 ${session.source!.snapshot.pageCount} 页，新 ${session.target!.snapshot.pageCount} 页。可用镜像或复制页面对齐。',
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                fontSize: 11,
                                fontWeight: FontWeight.w500,
                                color: Color(0xffc66908),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
            ),
            watch(
              () => busy,
              () => busy
                  ? const LinearProgressIndicator(minHeight: 2)
                  : const SizedBox.shrink(),
            ),
            watch(
              () => (
                session.error,
                session.syncStatus,
                session.optimization,
                session.target?.bytes.length,
                session.needsSync,
              ),
              () {
                final overLimit =
                    !session.needsSync &&
                    session.target != null &&
                    session.target!.bytes.length > fileLimit;
                return loadError == null &&
                        session.error == null &&
                        session.syncStatus == null
                    ? const SizedBox.shrink()
                    : Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 12,
                          vertical: 4,
                        ),
                        child: Align(
                          alignment: Alignment.centerLeft,
                          child: Text(
                            loadError ?? session.error ?? session.syncStatus!,
                            style: TextStyle(
                              fontSize: 12,
                              color: loadError != null || session.error != null
                                  ? Colors.red.shade700
                                  : overLimit
                                  ? const Color(0xffc66908)
                                  : const Color(0xff2869e8),
                            ),
                          ),
                        ),
                      );
              },
            ),
            if (compact)
              Padding(
                padding: const EdgeInsets.only(bottom: 6),
                child: SegmentedButton<bool>(
                  segments: const [
                    ButtonSegment(value: true, label: Text('旧单据')),
                    ButtonSegment(value: false, label: Text('新单据')),
                  ],
                  selected: {showSource},
                  onSelectionChanged: (value) =>
                      setState(() => showSource = value.single),
                ),
              ),
            Expanded(
              child: compact
                  ? IndexedStack(
                      index: showSource ? 0 : 1,
                      children: [document(true), document(false)],
                    )
                  : _splitView(document(true), shared(false), document(false)),
            ),
            if (compact) SizedBox(height: 104, child: shared(true)),
          ],
        ),
      );
    },
  );
}

extension on PdfEditorScreenState {
  /// 可拖动调整宽度的三栏：旧单据 | 共享区 | 新单据。
  /// 三栏组件在外部创建一次传入，拖动时 Flutter 复用同一实例，只做布局。
  Widget _splitView(Widget left, Widget middle, Widget right) => LayoutBuilder(
    builder: (context, box) => ValueListenableBuilder(
      valueListenable: split,
      builder: (context, value, _) {
        final (:leftWidth, :sharedWidth, :rightWidth) = _widths(
          box.maxWidth,
          value,
        );
        return Row(
          children: [
            SizedBox(width: leftWidth, child: left),
            _SplitHandle(
              key: const ValueKey('repair-split-left'),
              onDrag: (dx) => _dragLeft(box.maxWidth, dx),
              onReset: () => split.value = PdfEditorScreenState.defaultSplit,
            ),
            SizedBox(
              key: const ValueKey('repair-shared-column'),
              width: sharedWidth,
              child: middle,
            ),
            _SplitHandle(
              key: const ValueKey('repair-split-right'),
              onDrag: (dx) => _dragShared(box.maxWidth, dx),
              onReset: () => split.value = PdfEditorScreenState.defaultSplit,
            ),
            SizedBox(width: rightWidth, child: right),
          ],
        );
      },
    ),
  );

  /// 按当前总宽计算三栏宽度；窗口缩小时先保证两侧画布的最小宽度。
  ({double leftWidth, double sharedWidth, double rightWidth}) _widths(
    double total,
    ({double left, double shared}) value,
  ) {
    const min = PdfEditorScreenState.minCanvasWidth;
    final free = math.max(0.0, total - 2 * PdfEditorScreenState.handleWidth);
    final shared = value.shared
        .clamp(
          PdfEditorScreenState.minShared,
          math.max(PdfEditorScreenState.minShared, free - 2 * min),
        )
        .toDouble();
    final canvases = math.max(0.0, free - shared);
    final left = canvases < 2 * min
        ? canvases / 2
        : (canvases * value.left).clamp(min, canvases - min).toDouble();
    return (leftWidth: left, sharedWidth: shared, rightWidth: canvases - left);
  }

  /// 左分隔条：左栏变宽、右栏变窄，共享区宽度不变。
  void _dragLeft(double total, double dx) {
    final current = _widths(total, split.value);
    final canvases = current.leftWidth + current.rightWidth;
    if (canvases <= 0) return;
    split.value = (
      left: ((current.leftWidth + dx) / canvases).clamp(0.0, 1.0),
      shared: current.sharedWidth,
    );
  }

  /// 右分隔条：共享区变宽、右栏变窄，左栏宽度不变。
  void _dragShared(double total, double dx) {
    final current = _widths(total, split.value);
    final shared = (current.sharedWidth + dx)
        .clamp(
          PdfEditorScreenState.minShared,
          math.min(
            PdfEditorScreenState.maxShared,
            current.sharedWidth +
                current.rightWidth -
                PdfEditorScreenState.minCanvasWidth,
          ),
        )
        .toDouble();
    final canvases =
        current.leftWidth + current.rightWidth + current.sharedWidth - shared;
    if (canvases <= 0) return;
    split.value = (left: current.leftWidth / canvases, shared: shared);
  }
}

/// 栏间分隔条：左右拖动调整宽度，双击恢复默认布局。
class _SplitHandle extends StatefulWidget {
  final ValueChanged<double> onDrag;
  final VoidCallback onReset;
  const _SplitHandle({super.key, required this.onDrag, required this.onReset});
  @override
  State<_SplitHandle> createState() => _SplitHandleState();
}

class _SplitHandleState extends State<_SplitHandle> {
  bool active = false;
  void highlight(bool value) {
    if (value != active) setState(() => active = value);
  }

  @override
  Widget build(BuildContext context) => Tooltip(
    message: '左右拖动调整宽度，双击恢复',
    waitDuration: const Duration(milliseconds: 600),
    child: MouseRegion(
      cursor: SystemMouseCursors.resizeColumn,
      onEnter: (_) => highlight(true),
      onExit: (_) => highlight(false),
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        // 从按下处开始计算位移，越过拖动阈值前的距离不丢失，分隔条紧跟指针。
        dragStartBehavior: DragStartBehavior.down,
        onHorizontalDragStart: (_) => highlight(true),
        onHorizontalDragUpdate: (details) => widget.onDrag(details.delta.dx),
        onHorizontalDragEnd: (_) => highlight(false),
        onDoubleTap: widget.onReset,
        child: SizedBox(
          width: PdfEditorScreenState.handleWidth,
          child: Center(
            child: Container(
              width: active ? 3 : 1,
              color: active ? const Color(0xff2869e8) : const Color(0xffd5dee9),
            ),
          ),
        ),
      ),
    ),
  );
}

class _CopyPageDialog extends StatefulWidget {
  final bool fromOld, mirror;
  final int page, sourceCount, targetCount;
  final int? suggestedInsert;
  const _CopyPageDialog({
    required this.fromOld,
    this.mirror = false,
    required this.page,
    required this.sourceCount,
    required this.targetCount,
    this.suggestedInsert,
  });
  @override
  State<_CopyPageDialog> createState() => _CopyPageDialogState();
}

class _CopyPageDialogState extends State<_CopyPageDialog> {
  late final page = TextEditingController(text: '${widget.page + 1}');
  late final after = TextEditingController(
    text:
        '${widget.suggestedInsert ?? (widget.fromOld ? widget.targetCount : widget.page + 1)}',
  );
  String? error;
  @override
  void dispose() {
    page.dispose();
    after.dispose();
    super.dispose();
  }

  void submit() {
    final source = int.tryParse(page.text), target = int.tryParse(after.text);
    if (source == null ||
        source < 1 ||
        source > widget.sourceCount ||
        target == null ||
        target < 0 ||
        target > widget.targetCount) {
      setState(() => error = '请填写有效页码');
      return;
    }
    Navigator.pop(context, (page: source - 1, insertAt: target));
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: Text(
      widget.mirror
          ? '在左侧复制为镜像页'
          : widget.fromOld
          ? '复制旧单据页面到新单据'
          : '复制新单据页面',
    ),
    content: SizedBox(
      width: 360,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          TextField(
            controller: page,
            keyboardType: TextInputType.number,
            decoration: InputDecoration(
              labelText: '来源页码（1–${widget.sourceCount}）',
            ),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: after,
            keyboardType: TextInputType.number,
            decoration: InputDecoration(
              labelText:
                  '${widget.mirror ? '左侧' : '右侧'}插入到第几页之后（0–${widget.targetCount}）',
              helperText: '0 表示最前，最大值表示末尾',
            ),
          ),
          if (error != null)
            Text(error!, style: const TextStyle(color: Colors.red)),
        ],
      ),
    ),
    actions: [
      TextButton(
        onPressed: () => Navigator.pop(context),
        child: const Text('取消'),
      ),
      FilledButton(
        onPressed: submit,
        child: Text(widget.mirror ? '创建镜像页' : '复制页面'),
      ),
    ],
  );
}

class _ImportImageDialog extends StatefulWidget {
  final EditDocument document;
  final Uint8List png;
  final double ratio;
  const _ImportImageDialog({
    required this.document,
    required this.png,
    required this.ratio,
  });
  @override
  State<_ImportImageDialog> createState() => _ImportImageDialogState();
}

class _ImportImageDialogState extends State<_ImportImageDialog> {
  final page = TextEditingController(text: '1'),
      x = TextEditingController(text: '10'),
      y = TextEditingController(text: '10'),
      width = TextEditingController(text: '35');
  String? error;
  @override
  void dispose() {
    for (final c in [page, x, y, width]) {
      c.dispose();
    }
    super.dispose();
  }

  void submit() {
    final p = int.tryParse(page.text),
        left = double.tryParse(x.text),
        top = double.tryParse(y.text),
        w = double.tryParse(width.text);
    if (p == null ||
        p < 1 ||
        p > widget.document.pageSizes.length ||
        left == null ||
        top == null ||
        w == null) {
      setState(() => error = '请填写有效页码和位置');
      return;
    }
    final size = widget.document.pageSizes[p - 1];
    final h = w / widget.ratio * size.width / size.height;
    if (![left, top, w, h].every((n) => n.isFinite) ||
        left < 0 ||
        top < 0 ||
        w <= 0 ||
        left + w > 100 ||
        top + h > 100) {
      setState(() => error = '图片超出页面，请减小宽度或调整位置');
      return;
    }
    Navigator.pop(context, (
      page: p - 1,
      bounds: Rect.fromLTWH(left / 100, top / 100, w / 100, h / 100),
    ));
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('导入图片到新单据'),
    content: SizedBox(
      width: 380,
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            SizedBox(
              height: 100,
              child: Image.memory(widget.png, fit: BoxFit.contain),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: page,
              keyboardType: TextInputType.number,
              decoration: InputDecoration(
                labelText: '目标页码（1–${widget.document.pageSizes.length}）',
              ),
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: x,
                    keyboardType: TextInputType.number,
                    decoration: const InputDecoration(labelText: '距左侧 %'),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: TextField(
                    controller: y,
                    keyboardType: TextInputType.number,
                    decoration: const InputDecoration(labelText: '距顶部 %'),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            TextField(
              controller: width,
              keyboardType: TextInputType.number,
              decoration: const InputDecoration(labelText: '图片宽度占页面 %'),
            ),
            const SizedBox(height: 8),
            const Text(
              '保持原图比例，导入后实时预览；点击应用后保存到本地。',
              style: TextStyle(fontSize: 12),
            ),
            if (error != null)
              Text(error!, style: const TextStyle(color: Colors.red)),
          ],
        ),
      ),
    ),
    actions: [
      TextButton(
        onPressed: () => Navigator.pop(context),
        child: const Text('取消'),
      ),
      FilledButton(onPressed: submit, child: const Text('导入并预览')),
    ],
  );
}
