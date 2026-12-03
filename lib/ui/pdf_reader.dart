import 'dart:async';
import '../core/pdf_diagnostics.dart';
import '../core/pdf_editor/pdf_engine.dart';
import '../core/pdf_memory_document.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';
import 'package:pdfrx/pdfrx.dart';

/// 单据 PDF 阅读器中选中的图片对象。
class PdfSelectedImage {
  final int pageIndex;
  final PdfEditObject object;

  const PdfSelectedImage({required this.pageIndex, required this.object});

  String get key => '$pageIndex:${object.id}';

  @override
  bool operator ==(Object other) =>
      other is PdfSelectedImage &&
      other.pageIndex == pageIndex &&
      other.object.id == object.id;

  @override
  int get hashCode => Object.hash(pageIndex, object.id);
}

/// 真实 PDF 阅读器，共享文档生成缩略图，连续阅读不重新请求 OBS。
class PdfReader extends StatefulWidget {
  final Uint8List bytes;
  final String name;
  final int initialPage;
  final ValueChanged<int>? onPageChanged;

  /// 点击选中 PDF 图片后触发「上传 OBS」的回调；为空时不开启选图交互。
  final void Function(BuildContext context, PdfSelectedImage selection)?
  onUploadImage;

  /// 可选外部图片对象提取引擎（测试可注入）；未传时内部按需创建并自行释放。
  final PdfEditEngine? imageEngine;

  const PdfReader({
    super.key,
    required this.bytes,
    required this.name,
    this.initialPage = 1,
    this.onPageChanged,
    this.onUploadImage,
    this.imageEngine,
  });
  @override
  State<PdfReader> createState() => _PdfReaderState();
}

class _PdfReaderState extends State<PdfReader> {
  static const _batchPrefetchLimit = 24;

  final controller = PdfViewerController();
  final ValueNotifier<PdfSelectedImage?> _selected = ValueNotifier(null);
  final ValueNotifier<bool> _locating = ValueNotifier(false);
  final Map<int, List<PdfEditObject>> _pageImages = {};
  final Map<int, Future<List<PdfEditObject>>> _pendingPageImages = {};
  final Map<int, Future<List<PdfEditObject>>> _urgentPendingPageImages = {};
  Future<void>? _batchPrefetchFuture;
  PdfEditEngine? _ownedEngine;
  int _docRevision = 0;
  int _tapSeq = 0;

  final Set<int> _activePointers = {};
  int? _tapPointer;
  Offset? _tapDownPos;
  DateTime? _tapDownTime;
  bool _tapMoved = false;
  bool _multiTouch = false;
  int? _ignoredTapPointer;

  String diagnosticId = '';
  Timer? loadingTimer;
  bool errorLogged = false;

  bool get _selectionEnabled => widget.onUploadImage != null;
  PdfEditEngine get _engine =>
      widget.imageEngine ?? (_ownedEngine ??= PdfEditEngine());

  void _resetImageSelection({bool release = true}) {
    _docRevision++;
    _tapSeq++;
    _selected.value = null;
    _locating.value = false;
    _pageImages.clear();
    _pendingPageImages.clear();
    _urgentPendingPageImages.clear();
    _batchPrefetchFuture = null;
    _activePointers.clear();
    _tapPointer = null;
    _tapDownPos = null;
    _tapDownTime = null;
    _tapMoved = false;
    _multiTouch = false;
    _ignoredTapPointer = null;
    if (release) {
      _ownedEngine?.releaseDocuments().ignore();
    }
  }

  void _prefetchInitialImages(int pageCount, {required int currentPageIndex}) {
    if (!_selectionEnabled || pageCount <= 0) return;
    if (pageCount <= _batchPrefetchLimit) {
      if (_batchPrefetchFuture != null) return;
      final bytes = widget.bytes;
      final revision = _docRevision;
      final indices = [
        currentPageIndex,
        for (var i = 0; i < pageCount; i++)
          if (i != currentPageIndex) i,
      ];
      _batchPrefetchFuture = _engine
          .pageImagesBatch(
            bytes,
            indices,
            low: true,
            isNeeded: () => mounted && revision == _docRevision,
          )
          .then((map) {
            if (mounted && revision == _docRevision) {
              _pageImages.addAll(map);
            }
          })
          .catchError((Object _) {})
          .whenComplete(() {
            if (revision == _docRevision) {
              _batchPrefetchFuture = null;
            }
          });
      return;
    }
    _ensurePageImages(currentPageIndex);
  }

  Future<List<PdfEditObject>> _ensurePageImages(
    int pageIndex, {
    bool urgent = false,
  }) {
    final cached = _pageImages[pageIndex];
    if (cached != null) return Future.value(cached);
    final pending = urgent
        ? _urgentPendingPageImages[pageIndex]
        : (_urgentPendingPageImages[pageIndex] ??
              _pendingPageImages[pageIndex]);
    if (pending != null) return pending;
    final bytes = widget.bytes;
    final revision = _docRevision;
    final targetMap = urgent ? _urgentPendingPageImages : _pendingPageImages;
    final future = _engine
        .pageImages(
          bytes,
          pageIndex,
          low: !urgent,
          isNeeded: () =>
              mounted &&
              revision == _docRevision &&
              !_pageImages.containsKey(pageIndex),
        )
        .then((objects) {
          if (mounted && revision == _docRevision) {
            _pageImages[pageIndex] = objects;
          }
          return objects;
        })
        .catchError(
          (Object _) => _pageImages[pageIndex] ?? const <PdfEditObject>[],
        )
        .whenComplete(() {
          if (revision == _docRevision) {
            targetMap.remove(pageIndex);
          }
        });
    targetMap[pageIndex] = future;
    return future;
  }

  bool _applyImageTap(int pageIndex, Offset normalizedAt) {
    final objects = _pageImages[pageIndex];
    if (objects == null) return false;
    final hits = objects.reversed
        .where((object) => object.bounds.contains(normalizedAt))
        .toList();
    if (hits.isEmpty) {
      if (_selected.value != null) _selected.value = null;
      return false;
    }
    final current = _selected.value;
    PdfEditObject next = hits.first;
    if (current != null && current.pageIndex == pageIndex && hits.length > 1) {
      final idx = hits.indexWhere((o) => o.id == current.object.id);
      if (idx >= 0) next = hits[(idx + 1) % hits.length];
    }
    _selected.value = PdfSelectedImage(pageIndex: pageIndex, object: next);
    return true;
  }

  void _handlePointerDown(PointerDownEvent e) {
    _activePointers.add(e.pointer);
    if (_activePointers.length > 1) {
      _multiTouch = true;
      _tapPointer = null;
      return;
    }
    if (_ignoredTapPointer == e.pointer) return;
    if (e.kind != PointerDeviceKind.touch && (e.buttons & kPrimaryButton) == 0) {
      return;
    }
    _multiTouch = false;
    _tapPointer = e.pointer;
    _tapDownPos = e.position;
    _tapDownTime = DateTime.now();
    _tapMoved = false;
  }

  void _handlePointerMove(PointerMoveEvent e) {
    if (_tapPointer != e.pointer || _tapMoved || _tapDownPos == null) return;
    final slop = e.kind == PointerDeviceKind.touch ? kTouchSlop : 6.0;
    if ((e.position - _tapDownPos!).distance > slop) {
      _tapMoved = true;
    }
  }

  void _handlePointerUp(PointerUpEvent e) {
    final wasMultiTouch = _multiTouch;
    _activePointers.remove(e.pointer);
    final isIgnored = _ignoredTapPointer == e.pointer;
    if (isIgnored) _ignoredTapPointer = null;
    final isCandidate =
        !isIgnored &&
        _tapPointer == e.pointer &&
        !wasMultiTouch &&
        !_tapMoved &&
        _tapDownTime != null &&
        DateTime.now().difference(_tapDownTime!).inMilliseconds < 450;
    if (_activePointers.isEmpty) {
      _multiTouch = false;
    }
    if (_tapPointer == e.pointer) {
      _tapPointer = null;
      _tapDownPos = null;
      _tapDownTime = null;
      _tapMoved = false;
    }
    if (isCandidate) {
      _handleTapAtGlobalPosition(e.position);
    }
  }

  void _handlePointerCancel(PointerCancelEvent e) {
    _activePointers.remove(e.pointer);
    if (_activePointers.isEmpty) {
      _multiTouch = false;
    }
    if (_ignoredTapPointer == e.pointer) {
      _ignoredTapPointer = null;
    }
    if (_tapPointer == e.pointer) {
      _tapPointer = null;
      _tapDownPos = null;
      _tapDownTime = null;
      _tapMoved = false;
    }
  }

  void _handleTapAtGlobalPosition(Offset globalPos) {
    if (!_selectionEnabled || !controller.isReady) return;
    final pos = controller.globalToDocument(globalPos);
    if (pos == null) return;
    final layouts = controller.layout.pageLayouts;
    var hitPage = -1;
    Rect? pageRect;
    for (var i = 0; i < layouts.length; i++) {
      if (layouts[i].contains(pos)) {
        hitPage = i;
        pageRect = layouts[i];
        break;
      }
    }
    if (hitPage < 0 || pageRect == null || pageRect.isEmpty) {
      _tapSeq++;
      if (_locating.value) _locating.value = false;
      if (_selected.value != null) _selected.value = null;
      return;
    }
    final normalizedAt = Offset(
      ((pos.dx - pageRect.left) / pageRect.width).clamp(0.0, 1.0),
      ((pos.dy - pageRect.top) / pageRect.height).clamp(0.0, 1.0),
    );
    final seq = ++_tapSeq;
    if (_pageImages.containsKey(hitPage)) {
      if (_locating.value) _locating.value = false;
      _applyImageTap(hitPage, normalizedAt);
      return;
    }
    final revision = _docRevision;
    _locating.value = true;
    _ensurePageImages(hitPage, urgent: true).then((_) {
      if (!mounted || revision != _docRevision || seq != _tapSeq) return;
      _locating.value = false;
      _applyImageTap(hitPage, normalizedAt);
    });
  }

  void startDiagnostic() {
    loadingTimer?.cancel();
    diagnosticId = PdfDiagnostics.nextId();
    errorLogged = false;
    PdfDiagnostics.record(
      '预览开始',
      id: diagnosticId,
      data: {'字节数': widget.bytes.length},
    );
    loadingTimer = Timer(const Duration(seconds: 20), () {
      PdfDiagnostics.record('预览等待超过20秒', id: diagnosticId);
    });
  }

  @override
  void initState() {
    super.initState();
    startDiagnostic();
  }

  @override
  void didUpdateWidget(covariant PdfReader oldWidget) {
    super.didUpdateWidget(oldWidget);
    final docChanged =
        !identical(oldWidget.bytes, widget.bytes) ||
        oldWidget.name != widget.name;
    final selectionToggled =
        (oldWidget.onUploadImage == null) != (widget.onUploadImage == null);
    if (docChanged) {
      PdfDiagnostics.record('预览切换', id: diagnosticId);
      document = null;
      page = widget.initialPage;
      _viewer = null;
      _resetImageSelection();
      startDiagnostic();
    } else if (selectionToggled) {
      _viewer = null;
      if (!_selectionEnabled) _resetImageSelection();
    }
  }

  /// 同一份文档复用同一个 PdfViewer 实例：翻页、缩放、状态条或接口记录更新
  /// 引起的重建会被 Flutter 直接跳过，pdfrx 不必比较参数或重新布局页面。
  Widget? _viewer;

  Widget _buildViewer() {
    final viewer = PdfViewer(
      memoryPdfReference(
        widget.bytes,
        'preview-${identityHashCode(widget.bytes)}',
      ),
      controller: controller,
      initialPageNumber: widget.initialPage,
      params: PdfViewerParams(
        errorBannerBuilder: (context, error, stack, ref) {
          loadingTimer?.cancel();
          if (!errorLogged) {
            errorLogged = true;
            PdfDiagnostics.record(
              '预览失败',
              id: diagnosticId,
              data: {
                '异常类型': error.runtimeType.toString(),
                '调用栈': stack?.toString(),
              },
            );
          }
          return const Center(child: Text('PDF 加载失败，请查看接口记录中的日志文件'));
        },
        margin: 18,
        backgroundColor: const Color(0xffdfe7f1),
        pageDropShadow: const BoxShadow(
          color: Color(0x280f1e36),
          blurRadius: 16,
          offset: Offset(0, 6),
        ),
        // 右侧可拖拽滚动条：长文档可直接拖到末尾，并显示当前页码。
        viewerOverlayBuilder: (context, size, handleLinkTap) => [
          PdfViewerScrollThumb(
            controller: controller,
            thumbSize: const Size(22, 48),
            margin: 4,
            thumbBuilder: (context, thumbSize, pageNumber, _) => Listener(
              onPointerDown: (e) => _ignoredTapPointer = e.pointer,
              child: Container(
                decoration: BoxDecoration(
                  color: const Color(0xff2563eb),
                  borderRadius: BorderRadius.circular(11),
                ),
                alignment: Alignment.center,
                child: pageNumber == null
                    ? null
                    : Text(
                        '$pageNumber',
                        style: const TextStyle(
                          color: Colors.white,
                          fontSize: 11,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
              ),
            ),
          ),
        ],
        pageOverlaysBuilder: _selectionEnabled
            ? (context, pageRectInViewer, pdfPage) {
                final pageIndex = pdfPage.pageNumber - 1;
                return [
                  ValueListenableBuilder<PdfSelectedImage?>(
                    valueListenable: _selected,
                    builder: (context, selected, _) {
                      if (selected == null || selected.pageIndex != pageIndex) {
                        return const SizedBox.shrink();
                      }
                      final b = selected.object.bounds;
                      return Stack(
                        children: [
                          Positioned(
                            left: b.left * pageRectInViewer.width,
                            top: b.top * pageRectInViewer.height,
                            width: b.width * pageRectInViewer.width,
                            height: b.height * pageRectInViewer.height,
                            child: IgnorePointer(
                              child: DecoratedBox(
                                decoration: BoxDecoration(
                                  color: const Color(0x222563eb),
                                  border: Border.all(
                                    color: const Color(0xff2563eb),
                                    width: 2,
                                  ),
                                ),
                                child: const Align(
                                  alignment: Alignment.topRight,
                                  child: Padding(
                                    padding: EdgeInsets.all(2),
                                    child: Icon(
                                      Icons.check_circle,
                                      size: 20,
                                      color: Color(0xff2563eb),
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ],
                      );
                    },
                  ),
                ];
              }
            : null,
        onViewerReady: (doc, ctrl) {
          if (!mounted) return;
          loadingTimer?.cancel();
          PdfDiagnostics.record(
            '预览就绪',
            id: diagnosticId,
            data: {'页数': doc.pages.length},
          );
          setState(() => document = doc);
          if (_selectionEnabled && doc.pages.isNotEmpty) {
            _prefetchInitialImages(
              doc.pages.length,
              currentPageIndex: (page - 1).clamp(0, doc.pages.length - 1),
            );
          }
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (mounted && controller.isReady) applyFit(fit);
          });
        },
        onPageChanged: (value) {
          if (value != null && mounted) {
            setState(() => page = value);
            if (_selectionEnabled &&
                document != null &&
                document!.pages.length > _batchPrefetchLimit &&
                document!.pages.isNotEmpty) {
              _ensurePageImages((value - 1).clamp(0, document!.pages.length - 1));
            }
            widget.onPageChanged?.call(value);
          }
        },
      ),
    );
    if (!_selectionEnabled) return viewer;
    return Listener(
      behavior: HitTestBehavior.translucent,
      onPointerDown: _handlePointerDown,
      onPointerMove: _handlePointerMove,
      onPointerUp: _handlePointerUp,
      onPointerCancel: _handlePointerCancel,
      child: viewer,
    );
  }

  @override
  void dispose() {
    loadingTimer?.cancel();
    _docRevision++;
    _tapSeq++;
    _selected.dispose();
    _locating.dispose();
    _ownedEngine?.releaseDocuments().ignore();
    PdfDiagnostics.record('预览关闭', id: diagnosticId);
    super.dispose();
  }

  PdfDocument? document;
  late int page = widget.initialPage;
  // null = 跟随宽度（≥900 默认开启缩略图导航）；手动开关后记住选择。
  bool? thumbs;
  // 默认适应整页：一屏看到完整页面，手动缩放后标记为 manual。
  String fit = 'page';

  /// 布局完成后使用阅读器坐标计算适应比例，按钮与实际纸张缩放保持一致。
  void applyFit(String value) {
    setState(() => fit = value);
    if (!controller.isReady) return;
    if (value == 'actual') {
      controller.setZoom(controller.visibleRect.center, 1);
      return;
    }
    controller.goTo(
      value == 'page'
          ? controller.calcMatrixForFit(pageNumber: page)
          : controller.calcMatrixFitWidthForPage(pageNumber: page),
    );
  }

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, size) {
      // 宽屏默认展开页导航缩略图，窄屏（<900）默认收起，可手动切换。
      final showThumbs = thumbs ?? size.maxWidth >= 900;
      return Column(
        children: [
          Container(
            color: Colors.white,
            height: 48,
            child: Row(
              children: [
                IconButton(
                  tooltip: '页面缩略图',
                  isSelected: showThumbs,
                  onPressed: () => setState(() => thumbs = !showThumbs),
                  icon: const Icon(Icons.view_sidebar_outlined, size: 19),
                ),
                Expanded(
                  child: SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: Row(
                      children: [
                        Text(
                          '$page / ${document?.pages.length ?? '—'} 页',
                          style: const TextStyle(
                            fontSize: 12,
                            color: Color(0xff71839c),
                          ),
                        ),
                        const SizedBox(width: 12),
                        DropdownButton<String>(
                          value: fit,
                          underline: const SizedBox(),
                          style: const TextStyle(
                            fontSize: 12,
                            color: Color(0xff253b59),
                          ),
                          items: [
                            // 手动缩放后临时出现当前态，避免下拉值悬空。
                            if (fit == 'manual')
                              const DropdownMenuItem(
                                value: 'manual',
                                child: Text('手动缩放'),
                              ),
                            const DropdownMenuItem(
                              value: 'width',
                              child: Text('适应宽度'),
                            ),
                            const DropdownMenuItem(
                              value: 'page',
                              child: Text('适应整页'),
                            ),
                            const DropdownMenuItem(
                              value: 'actual',
                              child: Text('实际大小'),
                            ),
                          ],
                          onChanged: (v) {
                            if (v != null && v != 'manual') applyFit(v);
                          },
                        ),
                        IconButton(
                          tooltip: '缩小 PDF',
                          onPressed: () {
                            if (!controller.isReady) return;
                            setState(() => fit = 'manual');
                            controller.zoomDown();
                          },
                          icon: const Icon(Icons.remove, size: 18),
                        ),
                        ListenableBuilder(
                          listenable: controller,
                          builder: (context, _) => Text(
                            controller.isReady
                                ? '${(controller.currentZoom * 100).round()}%'
                                : '—',
                            style: const TextStyle(fontSize: 11),
                          ),
                        ),
                        IconButton(
                          tooltip: '放大 PDF',
                          onPressed: () {
                            if (!controller.isReady) return;
                            setState(() => fit = 'manual');
                            controller.zoomUp();
                          },
                          icon: const Icon(Icons.add, size: 18),
                        ),
                        if (_selectionEnabled) ...[
                          const SizedBox(width: 8),
                          ListenableBuilder(
                            listenable: Listenable.merge([_selected, _locating]),
                            builder: (context, _) {
                              final selected = _selected.value;
                              final locating = _locating.value;
                              return Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  if (locating) ...[
                                    Container(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 8,
                                        vertical: 3,
                                      ),
                                      decoration: BoxDecoration(
                                        color: const Color(0xfff1f5f9),
                                        borderRadius: BorderRadius.circular(999),
                                        border: Border.all(
                                          color: const Color(0xffcbd5e1),
                                        ),
                                      ),
                                      child: const Row(
                                        mainAxisSize: MainAxisSize.min,
                                        children: [
                                          SizedBox(
                                            width: 11,
                                            height: 11,
                                            child: CircularProgressIndicator(
                                              strokeWidth: 1.8,
                                            ),
                                          ),
                                          SizedBox(width: 5),
                                          Text(
                                            '识别图片中…',
                                            style: TextStyle(
                                              fontSize: 11,
                                              fontWeight: FontWeight.w600,
                                              color: Color(0xff475569),
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                    const SizedBox(width: 8),
                                  ] else if (selected != null) ...[
                                    Container(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 8,
                                        vertical: 3,
                                      ),
                                      decoration: BoxDecoration(
                                        color: const Color(0xffeaf2ff),
                                        borderRadius: BorderRadius.circular(999),
                                        border: Border.all(
                                          color: const Color(0xffbfd6ff),
                                        ),
                                      ),
                                      child: Row(
                                        mainAxisSize: MainAxisSize.min,
                                        children: [
                                          Text(
                                            '已选第 ${selected.pageIndex + 1} 页图片',
                                            style: const TextStyle(
                                              fontSize: 11,
                                              fontWeight: FontWeight.w600,
                                              color: Color(0xff2563eb),
                                            ),
                                          ),
                                          const SizedBox(width: 4),
                                          InkWell(
                                            onTap: () => _selected.value = null,
                                            child: const Tooltip(
                                              message: '取消选中图片',
                                              child: Icon(
                                                Icons.close,
                                                size: 14,
                                                color: Color(0xff2563eb),
                                              ),
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                    const SizedBox(width: 8),
                                  ],
                                  Tooltip(
                                    message: selected == null
                                        ? '请先点击 PDF 页面中的图片将其选中'
                                        : '上传选中图片到关联 picPath 的 OBS',
                                    child: FilledButton.icon(
                                      key: const ValueKey(
                                        'pdf-upload-image-obs',
                                      ),
                                      onPressed: selected == null
                                          ? null
                                          : () => widget.onUploadImage!(
                                              context,
                                              selected,
                                            ),
                                      style: FilledButton.styleFrom(
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 10,
                                          vertical: 0,
                                        ),
                                        minimumSize: const Size(0, 32),
                                        textStyle: const TextStyle(
                                          fontSize: 12,
                                          fontWeight: FontWeight.w600,
                                        ),
                                      ),
                                      icon: const Icon(
                                        Icons.cloud_upload_outlined,
                                        size: 16,
                                      ),
                                      label: const Text('上传 OBS'),
                                    ),
                                  ),
                                ],
                              );
                            },
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
              ],
            ),
          ),
          const Divider(height: 1),
          Expanded(
            child: Row(
              children: [
                if (showThumbs && document != null)
                  Container(
                    width: size.maxWidth < 500 ? 76 : 108,
                    decoration: const BoxDecoration(
                      color: Color(0xfff5f8fc),
                      border: Border(
                        right: BorderSide(color: Color(0xffdde6f1)),
                      ),
                    ),
                    child: ListView.builder(
                      itemCount: document!.pages.length,
                      padding: const EdgeInsets.all(8),
                      itemBuilder: (context, index) => InkWell(
                        borderRadius: BorderRadius.circular(7),
                        onTap: () => controller.goToPage(pageNumber: index + 1),
                        child: Container(
                          margin: const EdgeInsets.only(bottom: 12),
                          padding: const EdgeInsets.all(5),
                          decoration: BoxDecoration(
                            color: page == index + 1
                                ? const Color(0xffeaf2ff)
                                : Colors.white,
                            border: Border.all(
                              color: page == index + 1
                                  ? const Color(0xff2563eb)
                                  : const Color(0xffdde6f1),
                              width: page == index + 1 ? 1.8 : 1,
                            ),
                            borderRadius: BorderRadius.circular(7),
                          ),
                          child: Column(
                            children: [
                              AspectRatio(
                                aspectRatio:
                                    document!.pages[index].width /
                                    document!.pages[index].height,
                                child: PdfPageView(
                                  document: document,
                                  pageNumber: index + 1,
                                  maximumDpi: 80,
                                ),
                              ),
                              const SizedBox(height: 5),
                              Text(
                                '${index + 1}',
                                style: TextStyle(
                                  fontFamily: 'Menlo',
                                  fontSize: 10.5,
                                  fontWeight: page == index + 1
                                      ? FontWeight.w700
                                      : FontWeight.w500,
                                  color: page == index + 1
                                      ? const Color(0xff2563eb)
                                      : const Color(0xff7f91ab),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                Expanded(child: _viewer ??= _buildViewer()),
              ],
            ),
          ),
          Container(
            height: 28,
            decoration: const BoxDecoration(
              color: Color(0xfff5f8fc),
              border: Border(top: BorderSide(color: Color(0xffdde6f1))),
            ),
            alignment: Alignment.center,
            child: Text(
              _selectionEnabled
                  ? '连续阅读 · 点击页面中的图片可选中并上传到 OBS · 双指缩放'
                  : '连续阅读 · 滚动浏览全部页面 · 双指缩放',
              style: const TextStyle(fontSize: 10.5, color: Color(0xff7f91ab)),
            ),
          ),
        ],
      );
    },
  );
}
