import '../batch_repair/pdf_optimizer.dart';
import '../contracts.dart';
import '../pdf_diagnostics.dart';
import 'dart:convert';
import 'dart:math' as math;
import 'package:image/image.dart' as img;
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'pdf_engine.dart';

class SharedPdfImage {
  final Uint8List png;
  final String source;
  final bool imported;
  final bool local;
  final bool staged;
  int? targetPage;
  int page;
  final double aspectRatio;
  Rect? bounds;
  Size? sourceSize;
  final String? objectId;
  List<Offset>? basis;
  SharedPdfImage(
    Uint8List bytes,
    this.source,
    this.page,
    this.aspectRatio, {
    this.imported = false,
    this.staged = false,
    bool? local,
    this.targetPage,
    this.bounds,
    this.sourceSize,
    this.objectId,
    this.basis,
  }) : local = local ?? imported,
       png = Uint8List.fromList(bytes);
}

class EditDocument {
  final String caseNo;
  final Uint8List original;
  Uint8List bytes;
  late Uint8List repairBase = original;
  late final List<int> sourcePageOrigins = List.generate(
    snapshot.pageCount,
    (page) => page,
  );
  final Set<int> mirrorPages = {};
  final Map<int, Uint8List> _thumbnails = {};
  final Map<int, _Request<Uint8List>> _pendingThumbnails = {};

  /// 缩略图低优先级渲染；[isNeeded] 与同页的其他请求合并，全部离开显示区域才跳过。
  Future<Uint8List> thumbnail(
    PdfEditEngine engine,
    int page, {
    bool Function()? isNeeded,
  }) {
    final cached = _thumbnails[page];
    if (cached != null) return Future.value(cached);
    final revision = bytes;
    return _request(_pendingThumbnails, page, isNeeded, (needed) {
      return PdfDiagnostics.trace(
        '缩略图排队及渲染',
        () => engine.thumbnail(revision, page, isNeeded: needed),
        data: {'页码': page + 1, '文档': identityHashCode(revision)},
      ).then((png) {
        if (identical(bytes, revision)) {
          _thumbnails[page] = png;
          while (_thumbnails.length > 40) {
            _thumbnails.remove(_thumbnails.keys.first);
          }
        }
        return png;
      });
    });
  }

  /// 同页请求去重：后来的请求共享进行中的任务，并把自己的 [isNeeded] 并入；
  /// 只有全部请求方都不再需要时，引擎才在轮到时跳过。
  Future<T> _request<T>(
    Map<int, _Request<T>> pending,
    int page,
    bool Function()? isNeeded,
    Future<T> Function(bool Function() needed) start,
  ) {
    final existing = pending[page];
    if (existing != null) {
      existing.needs.add(isNeeded ?? _always);
      return existing.future;
    }
    final request = _Request<T>(isNeeded ?? _always);
    pending[page] = request;
    final Future<T> future;
    try {
      future = start(request.needed);
    } catch (_) {
      pending.remove(page);
      rethrow;
    }
    request.future = future;
    future.then<void>(
      (_) {
        if (identical(pending[page], request)) pending.remove(page);
      },
      onError: (Object _, StackTrace _) {
        if (identical(pending[page], request)) pending.remove(page);
      },
    );
    return future;
  }

  static bool _always() => true;

  int page = 0;
  PdfPageSnapshot snapshot;
  final List<Uint8List> undo = [], redo = [];
  Uint8List? saved;
  final _pages = <int, PdfPageSnapshot>{};
  final _pendingPages = <int, _Request<PdfPageSnapshot>>{};
  List<Size> get pageSizes =>
      snapshot.pageSizes ?? List.filled(snapshot.pageCount, snapshot.size);

  /// 预览页缓存上限。快速编码的预览图约 0.3～0.6 MB，保留 8 页便于来回滚动。
  static const maxCachedPages = 8;

  /// 页面预览局部加载，不触发整个会话的 busy 或 notifyListeners。
  ///
  /// 各页请求直接交给引擎调度：PDFium 渲染在引擎内串行，PNG 编码在多个
  /// isolate 中并行；[isNeeded] 在真正轮到渲染时才判断，滚走的页面直接跳过。
  Future<PdfPageSnapshot> preview(
    PdfEditEngine engine,
    int index, {
    bool Function()? isNeeded,
  }) {
    if (index == page) return Future.value(snapshot);
    final cached = _pages.remove(index);
    if (cached != null) {
      _pages[index] = cached;
      return Future.value(cached);
    }
    final revision = bytes;
    return _request(_pendingPages, index, isNeeded, (needed) {
      PdfDiagnostics.record(
        '页面预览排队',
        data: {'页码': index + 1, '文档': identityHashCode(revision)},
      );
      return PdfDiagnostics.trace(
        '页面预览',
        () => engine.inspect(revision, index, isNeeded: needed),
        data: {'页码': index + 1, '文档': identityHashCode(revision)},
      ).then((result) {
        if (identical(bytes, revision)) {
          _pages[index] = result;
          // 预览随附的类型单独保留，预览页缓存淘汰后徽标仍能直接读取。
          if (result.kind != null) _kinds[index] = result.kind!;
          while (_pages.length > maxCachedPages ||
              (_pages.length > 1 &&
                  _pages.values.fold<int>(0, (n, p) => n + p.png.length) >
                      24 * 1024 * 1024)) {
            _pages.remove(_pages.keys.first);
          }
        }
        return result;
      });
    });
  }

  /// 页面组件销毁时调用。请求方的 isNeeded 已随销毁返回 false，进行中的任务保留，
  /// 重新滚回的页面可以直接接上，不重复排队。
  void releasePreview(int index, Future<PdfPageSnapshot> request) {}

  /// 页面类型识别结果，按当前字节版本缓存；修改单据后随预览一起清空。
  final Map<int, PdfPageKind> _kinds = {};
  final Map<int, _Request<PdfPageKind>> _pendingKinds = {};

  /// 已识别过的页面类型，未识别时为 null（同步读取，界面不必等一帧）。
  /// 预览过的页面直接取快照里随渲染一起识别的类型。
  PdfPageKind? pageKindNow(int page) =>
      _kinds[page] ??
      (page == this.page ? snapshot.kind : null) ??
      _pages[page]?.kind;

  Future<PdfPageKind> pageKind(
    PdfEditEngine engine,
    int page, {
    bool Function()? isNeeded,
  }) {
    final cached = pageKindNow(page);
    if (cached != null) return Future.value(cached);
    // 页面预览正在进行时等它带回类型。只等待、不并入它的需要判断：
    // 预览是否跳过仍只由页面组件决定，缩略图上的标签不会让滚走的页面照常渲染。
    final previewing = _pendingPages[page];
    if (previewing != null) {
      return previewing.future.then(
        (snapshot) =>
            snapshot.kind ?? pageKind(engine, page, isNeeded: isNeeded),
        // 预览因页面离开显示区域被跳过时改为自己识别；因文档释放作废时不回退，
        // 交给组件在下一帧确认仍显示后再请求，避免释放后重新加载旧文档。
        onError: (Object error) => error is PdfRenderSkipped && !error.released
            ? pageKind(engine, page, isNeeded: isNeeded)
            : Future<PdfPageKind>.error(error),
      );
    }
    final revision = bytes;
    return _request(_pendingKinds, page, isNeeded, (needed) {
      // 轮到识别时，若同页预览已经带回类型，直接跳过这次原生调用。
      bool stillUnknown() => pageKindNow(page) == null && needed();
      return engine
          .pageKind(revision, page, isNeeded: stillUnknown)
          .then(
            (kind) {
              if (identical(bytes, revision)) _kinds[page] = kind;
              return kind;
            },
            onError: (Object error) {
              final known = pageKindNow(page);
              if (error is PdfRenderSkipped && known != null) return known;
              throw error;
            },
          );
    });
  }

  void clearPreviews() {
    _kinds.clear();
    _pendingKinds.clear();
    _thumbnails.clear();
    _pendingThumbnails.clear();
    _pages.clear();
    _pendingPages.clear();
  }

  /// 写入已知的页面类型缓存，避免自动对齐补页后缩略图重复触发原生识别。
  void seedPageKinds(Map<int, PdfPageKind> kinds) {
    _kinds
      ..clear()
      ..addAll(kinds);
  }

  /// 字节数组从不原地修改（各操作都生成新数组），原始版本与当前版本可以共用同一份；
  /// [copy] 为 false 时直接沿用调用方已独占的数组，便于与首屏渲染、预览文档共享，
  /// 引擎的已打开文档缓存按字节身份命中。
  EditDocument(
    this.caseNo,
    Uint8List initial,
    this.snapshot, {
    bool copy = true,
  }) : original = copy ? Uint8List.fromList(initial) : initial,
       bytes = copy ? Uint8List.fromList(initial) : initial;

  /// 与已保存版本不同。逐字节比较数 MB 的 PDF 代价不低，而工具栏每次刷新都要读取，
  /// 结果按 (bytes, saved) 的对象身份缓存；各操作总是替换字节数组而非原地修改。
  bool get dirty {
    final key = (bytes, saved);
    if (_dirtyKey != key) {
      _dirtyKey = key;
      _dirty = !listEquals(bytes, saved ?? original);
    }
    return _dirty;
  }

  /// 与原始单据不同，按 bytes 身份缓存，理由同 [dirty]。
  bool get edited {
    if (!identical(_editedBytes, bytes)) {
      _editedBytes = bytes;
      _edited = !listEquals(bytes, original);
    }
    return _edited;
  }

  Object? _dirtyKey;
  bool _dirty = false;
  Uint8List? _editedBytes;
  bool _edited = false;
  void commit(Uint8List next) {
    undo.add(bytes);
    while (undo.length > 8 ||
        (undo.length > 1 &&
            undo.fold<int>(0, (n, b) => n + b.length) > 64 * 1024 * 1024)) {
      undo.removeAt(0);
    }
    redo.clear();
    bytes = next;
    clearPreviews();
  }
}

/// 加载新老单据后的签字页自动补齐结果。
class SignatureAlignResult {
  final int oldCount;
  final int newCount;

  /// true 表示老单据签字页较少，已在左侧镜像补齐；false 表示新单据签字页较少，已在右侧用新单据末页签字页补齐。
  final bool paddedOld;

  /// 用于复制/镜像的签字页最后一页（0-based）。
  final int sourcePage;

  /// 插入起始位置（0-based）。
  final int insertAt;

  /// 补充的页数。
  final int addedPages;

  const SignatureAlignResult({
    required this.oldCount,
    required this.newCount,
    required this.paddedOld,
    required this.sourcePage,
    required this.insertAt,
    required this.addedPages,
  });

  String get summary => paddedOld
      ? '已自动对齐签字页：旧单据签字页较少（旧 $oldCount 页 < 新 $newCount 页），已在旧单据第 ${sourcePage + 1} 页后镜像补充 $addedPages 页'
      : '已自动对齐签字页：新单据签字页较少（新 $newCount 页 < 旧 $oldCount 页），已用新单据第 ${sourcePage + 1} 页补齐 $addedPages 页';
}

/// Shared images are session-only. Closing/discarding an edit never writes OBS.
class PdfEditSession extends ChangeNotifier {
  final PdfEditEngine engine;
  final Future<OptimizeResult?> Function(Uint8List bytes) _optimize;
  EditDocument? source, target, previewTarget;
  Record? targetWork;
  final Map<int, List<PdfEditObject>> deletedImages = {};
  final List<SharedPdfImage> materials = [];
  bool busy = false;
  String? error;
  String? syncStatus;
  SignatureAlignResult? signatureAlign;
  OptimizeResult? optimization;
  bool needsSync = false;

  /// 共享区图片（增删、放置、页码）及删除标记的版本号。
  /// 共享区卡片、连线和画布预览只依赖这些数据，按版本号判断是否需要刷新，
  /// 不必随 busy 切换、同步状态文字等其它通知一起重建。
  int materialsRevision = 0;
  int _revision = 0;
  bool _disposed = false;
  PdfEditSession({
    PdfEditEngine? engine,
    Future<OptimizeResult?> Function(Uint8List bytes)? optimizer,
  }) : engine = engine ?? PdfEditEngine(),
       _optimize = optimizer ?? optimizePdf;

  Future<void> load(
    String targetNo,
    Uint8List targetBytes, {
    String? sourceNo,
    Uint8List? sourceBytes,
    Record? targetWork,
    bool autoAlignSignaturePages = true,
  }) async {
    final revision = ++_revision;
    busy = true;
    error = null;
    notifyListeners();
    // 独占一份副本，首屏渲染、目标与预览文档共用，引擎只需打开一次。
    final targetData = Uint8List.fromList(targetBytes);
    final sourceData = sourceBytes == null
        ? null
        : Uint8List.fromList(sourceBytes);
    try {
      // 新老单据同时发出：PDFium 渲染一份时，另一份的 PNG 编码并行进行。
      final targetTask = PdfDiagnostics.trace(
        '目标单据解析及渲染',
        () => engine.inspect(targetData, 0),
      );
      final sourceTask = sourceData == null
          ? null
          : PdfDiagnostics.trace(
              '来源单据解析及渲染',
              () => engine.inspect(sourceData, 0),
            );
      // 先挂上空监听，任一份先失败都不会变成未捕获异常；await 仍会收到错误。
      targetTask.ignore();
      sourceTask?.ignore();
      final nextTarget = await targetTask;
      final nextSource = await sourceTask;
      if (_disposed || revision != _revision) return;
      materials.clear();
      materialsRevision++;
      syncStatus = null;
      signatureAlign = null;
      optimization = null;
      needsSync = false;
      target = EditDocument(targetNo, targetData, nextTarget, copy: false);
      this.targetWork = targetWork;
      source = nextSource == null
          ? null
          : EditDocument(sourceNo!, sourceData!, nextSource, copy: false);
      previewTarget = EditDocument(
        targetNo,
        targetData,
        nextTarget,
        copy: false,
      );
      deletedImages.clear();
      if (autoAlignSignaturePages && source != null && target != null) {
        await _alignSignaturePages(revision);
      }
    } catch (e) {
      if (!_disposed && revision == _revision) error = _message(e);
    } finally {
      if (!_disposed && revision == _revision) {
        busy = false;
        notifyListeners();
      }
    }
  }

  /// 自动识别新老单据的签字页（[PdfPageKind.signature]）数量并补齐：
  /// - 老单据签字页较少：按新单据签字页数量，在老单据最后一页签字页后镜像补充；
  /// - 新单据签字页较少：按老单据签字页数量，用新单据最后一页签字页在右侧补齐。
  Future<void> _alignSignaturePages(int revision) async {
    final oldDoc = source, newDoc = target;
    if (oldDoc == null || newDoc == null) return;
    try {
      final oldKinds = <PdfPageKind>[];
      for (var i = 0; i < oldDoc.snapshot.pageCount; i++) {
        oldKinds.add(await oldDoc.pageKind(engine, i));
        if (_disposed || revision != _revision) return;
      }
      final newKinds = <PdfPageKind>[];
      for (var i = 0; i < newDoc.snapshot.pageCount; i++) {
        newKinds.add(await newDoc.pageKind(engine, i));
        if (_disposed || revision != _revision) return;
      }
      previewTarget?.seedPageKinds({
        for (var i = 0; i < newKinds.length; i++) i: newKinds[i],
      });

      final oldSigPages = <int>[
        for (var i = 0; i < oldKinds.length; i++)
          if (oldKinds[i] == PdfPageKind.signature) i,
      ];
      final newSigPages = <int>[
        for (var i = 0; i < newKinds.length; i++)
          if (newKinds[i] == PdfPageKind.signature) i,
      ];
      if (oldSigPages.isEmpty ||
          newSigPages.isEmpty ||
          oldSigPages.length == newSigPages.length) {
        return;
      }

      if (oldSigPages.length < newSigPages.length) {
        final diff = newSigPages.length - oldSigPages.length;
        final lastOldSig = oldSigPages.last;
        final insertBase = lastOldSig + 1;
        var nextBytes = oldDoc.bytes;
        for (var k = 0; k < diff; k++) {
          nextBytes = await engine.copyPage(
            nextBytes,
            nextBytes,
            lastOldSig,
            insertBase + k,
          );
          if (_disposed || revision != _revision) return;
        }
        final nextSnapshot = await engine.inspect(nextBytes, 0);
        if (_disposed || revision != _revision) return;

        final origins = List<int>.of(oldDoc.sourcePageOrigins);
        final originPage = origins[lastOldSig];
        origins.insertAll(insertBase, List<int>.filled(diff, originPage));
        final mirrors = {
          for (final m in oldDoc.mirrorPages) m >= insertBase ? m + diff : m,
          for (var k = 0; k < diff; k++) insertBase + k,
        };
        final updatedOldKinds = List<PdfPageKind>.of(oldKinds)
          ..insertAll(
            insertBase,
            List<PdfPageKind>.filled(diff, PdfPageKind.signature),
          );

        oldDoc.sourcePageOrigins
          ..clear()
          ..addAll(origins);
        oldDoc.mirrorPages
          ..clear()
          ..addAll(mirrors);
        oldDoc.commit(nextBytes);
        oldDoc.page = 0;
        oldDoc.snapshot = nextSnapshot;
        oldDoc.seedPageKinds({
          for (var i = 0; i < updatedOldKinds.length; i++)
            i: updatedOldKinds[i],
        });

        signatureAlign = SignatureAlignResult(
          oldCount: oldSigPages.length,
          newCount: newSigPages.length,
          paddedOld: true,
          sourcePage: lastOldSig,
          insertAt: insertBase,
          addedPages: diff,
        );
        syncStatus = signatureAlign!.summary;
        return;
      }

      // 新单据签字页较少：用新单据签字页的最后一页进行补齐。
      final diff = oldSigPages.length - newSigPages.length;
      final lastNewSig = newSigPages.last;
      final insertBase = lastNewSig + 1;
      var nextBytes = newDoc.repairBase;
      for (var k = 0; k < diff; k++) {
        nextBytes = await engine.copyPage(
          nextBytes,
          nextBytes,
          lastNewSig,
          insertBase + k,
        );
        if (_disposed || revision != _revision) return;
      }
      final nextSnapshot = await engine.inspect(nextBytes, 0);
      if (_disposed || revision != _revision) return;

      final updatedNewKinds = List<PdfPageKind>.of(newKinds)
        ..insertAll(
          insertBase,
          List<PdfPageKind>.filled(diff, PdfPageKind.signature),
        );
      final seededNewKinds = {
        for (var i = 0; i < updatedNewKinds.length; i++) i: updatedNewKinds[i],
      };

      newDoc.repairBase = nextBytes;
      newDoc.commit(nextBytes);
      newDoc.page = 0;
      newDoc.snapshot = nextSnapshot;
      newDoc.seedPageKinds(seededNewKinds);
      previewTarget = EditDocument(
        newDoc.caseNo,
        nextBytes,
        nextSnapshot,
        copy: false,
      )..seedPageKinds(seededNewKinds);

      needsSync = true;
      signatureAlign = SignatureAlignResult(
        oldCount: oldSigPages.length,
        newCount: newSigPages.length,
        paddedOld: false,
        sourcePage: lastNewSig,
        insertAt: insertBase,
        addedPages: diff,
      );
      syncStatus = '${signatureAlign!.summary} · 点击应用后生成单据';
    } on Object catch (e) {
      // 自动对齐失败不阻断正常加载单据，仅在状态栏提示原因。
      if (!_disposed && revision == _revision) {
        syncStatus = '签字页自动补齐跳过：${_message(e)}';
      }
    }
  }

  int targetPage(SharedPdfImage image) =>
      image.imported ? image.targetPage! : image.page - 1;
  List<SharedPdfImage> imagesForPage(int page) =>
      materials.where((m) => targetPage(m) == page).toList();
  int get unmatchedImages => materials
      .where((m) => targetPage(m) >= (target?.snapshot.pageCount ?? 0))
      .length;

  int get parkedImageCount =>
      materials.where((m) => m.staged && m.targetPage == -1).length;

  void previewChanged() {
    materialsRevision++;
    needsSync = true;
    optimization = null;
    syncStatus =
        '画布预览 · 点击应用后生成单据${unmatchedImages == 0 ? '' : ' · $unmatchedImages 张图片暂无对应页'}';
    notifyListeners();
  }

  void deleteTargetImage(int page, PdfEditObject object) {
    if (busy || target == null) return;
    final list = deletedImages.putIfAbsent(page, () => []);
    if (list.any((o) => o.id == object.id)) return;
    list.add(object);
    previewChanged();
  }

  /// 提取成功后才暂存并标记删除，失败不改变原图。
  Future<void> stashTargetImage(
    int page, {
    PdfEditObject? object,
    SharedPdfImage? material,
  }) async {
    final doc = previewTarget, revision = _revision;
    if (busy || doc == null || (object == null && material == null)) return;
    await _run(() async {
      if (page < 0 ||
          page >= doc.pageSizes.length ||
          (material != null && !materials.contains(material))) {
        throw const FormatException('图片已失效');
      }
      if (material == null &&
          (deletedImages[page]?.any((o) => o.id == object!.id) ?? false)) {
        return;
      }
      if (materials.length - (material == null ? 0 : 1) >= 30) {
        throw const FormatException('共享区最多保留 30 张图片');
      }
      final png =
          material?.png ?? await engine.extractImage(doc.bytes, page, object!);
      if (_disposed || revision != _revision) return;
      final used =
          materials.fold<int>(0, (n, m) => n + m.png.length) -
          (material?.png.length ?? 0);
      if (used + png.length > 64 * 1024 * 1024) {
        throw const FormatException('共享区超过 64 MiB');
      }
      final bounds = material?.bounds ?? object!.bounds;
      final image = SharedPdfImage(
        png,
        doc.caseNo,
        page + 1,
        bounds.width / bounds.height,
        imported: true,
        local: false,
        staged: true,
        targetPage: -1,
        bounds: bounds,
        sourceSize: material?.sourceSize ?? doc.pageSizes[page],
        basis: material?.basis ?? object?.basis,
      );
      if (material != null) materials.remove(material);
      materials.add(image);
      if (object != null) {
        final deleted = deletedImages.putIfAbsent(page, () => []);
        if (!deleted.any((o) => o.id == object.id)) deleted.add(object);
      }
      previewChanged();
    });
  }

  /// 拖放以鼠标落点为中心，保留图片尺寸和旋转，超出页面时等比缩小。
  void placeStagedImage(SharedPdfImage image, int page, Offset point) {
    final doc = previewTarget;
    if (busy ||
        doc == null ||
        !image.staged ||
        !materials.contains(image) ||
        page < 0 ||
        page >= doc.pageSizes.length) {
      return;
    }
    final old = image.bounds!,
        from = image.sourceSize!,
        to = doc.pageSizes[page];
    final w = old.width * from.width / to.width,
        h = old.height * from.height / to.height;
    final scale = math.min(1.0, math.min(1 / w, 1 / h));
    final width = w * scale, height = h * scale;
    final next = Rect.fromLTWH(
      (point.dx - width / 2).clamp(0.0, 1 - width),
      (point.dy - height / 2).clamp(0.0, 1 - height),
      width,
      height,
    );
    image.basis = image.basis
        ?.map(
          (p) => Offset(
            next.left + (p.dx - old.left) / old.width * next.width,
            next.top + (p.dy - old.top) / old.height * next.height,
          ),
        )
        .toList();
    image.bounds = next;
    image.sourceSize = to;
    image.targetPage = page;
    previewChanged();
  }

  void restoreDeletedImages(int page) {
    if (busy) return;
    deletedImages.remove(page);
    previewChanged();
  }

  Future<void> navigate(bool old, int page) async {
    final doc = old ? source : target;
    if (doc == null || busy || page < 0 || page >= doc.snapshot.pageCount) {
      return;
    }
    await _run(() async {
      final snapshot = await engine.inspect(doc.bytes, page);
      if (_disposed) return;
      doc.page = page;
      doc.snapshot = snapshot;
    });
  }

  Future<void> collect(PdfEditObject object) async {
    final doc = source;
    final revision = _revision;
    if (doc == null || busy) return;
    await _run(() async {
      if (materials.length >= 30) {
        throw const FormatException('共享素材最多保留 30 张，请先移除部分素材');
      }
      final png = await engine.extractImage(doc.bytes, doc.page, object);
      if (_disposed || revision != _revision) return;
      final image = img.decodePng(png)!;
      final ratio = image.width / image.height;
      final used = materials.fold<int>(0, (n, m) => n + m.png.length);
      if (used + png.length > 64 * 1024 * 1024) {
        throw const FormatException('共享素材超过 64 MiB，请先移除部分素材');
      }
      materials.add(SharedPdfImage(png, doc.caseNo, doc.page + 1, ratio));
      materialsRevision++;
    });
  }

  Future<void> collectSelected(
    List<({int page, PdfEditObject object, Size size})> selected,
  ) async {
    final doc = source, revision = _revision;
    if (doc == null || busy || selected.isEmpty) return;
    await _run(() async {
      final additions = <SharedPdfImage>[];
      var used = materials.fold<int>(0, (n, m) => n + m.png.length);
      for (final item in selected) {
        if (materials.any(
          (m) =>
              m.source == doc.caseNo &&
              m.page == item.page + 1 &&
              m.objectId == item.object.id,
        )) {
          continue;
        }
        if (materials.length + additions.length >= 30) {
          throw const FormatException('共享区最多保留 30 张图片');
        }
        final png = await engine.extractImage(
          doc.bytes,
          item.page,
          item.object,
        );
        if (_disposed || revision != _revision) return;
        used += png.length;
        if (used > 64 * 1024 * 1024) {
          throw const FormatException('共享区超过 64 MiB，请减少选图数量');
        }
        additions.add(
          SharedPdfImage(
            png,
            doc.caseNo,
            item.page + 1,
            item.object.bounds.width / item.object.bounds.height,
            bounds: item.object.bounds,
            sourceSize: item.size,
            objectId: item.object.id,
            basis: item.object.basis,
          ),
        );
      }
      materials.addAll(additions);
      if (additions.isNotEmpty) {
        materialsRevision++;
        needsSync = true;
        syncStatus = null;
      }
    });
    if (error == null && !_disposed && revision == _revision && needsSync) {
      previewChanged();
    }
  }

  Future<void> synchronize() async {
    final doc = target, revision = _revision;
    if (doc == null || busy || (materials.isEmpty && !needsSync)) return;
    await _run(() async {
      if (materials.any((m) => m.bounds == null || m.sourceSize == null)) {
        throw const FormatException('图片缺少原页码或坐标，请从旧单据重新选择');
      }
      syncStatus = '正在生成修复单据…';
      notifyListeners();
      final repaired = await engine.synchronizeImages(doc.repairBase, [
        for (final material in materials)
          if (targetPage(material) >= 0 &&
              targetPage(material) < doc.snapshot.pageCount)
            PdfImagePlacement(
              material.png,
              targetPage(material),
              material.bounds!,
              material.sourceSize!,
              basis: material.basis,
            ),
      ], removed: deletedImages);
      if (_disposed || revision != _revision) return;
      syncStatus = '正在压缩单据…';
      notifyListeners();
      final optimized = await PdfDiagnostics.trace(
        '单据压缩',
        () => _optimize(repaired),
        data: {'压缩前': repaired.length},
      );
      if (_disposed || revision != _revision) return;
      var next = repaired;
      OptimizeResult? result;
      PdfPageSnapshot? snapshot;
      var compressFailed = optimized == null;
      if (optimized != null) {
        if (optimized.bytes.length < repaired.length ||
            repaired.length > fileLimit) {
          try {
            final inspected = await engine.inspect(optimized.bytes, 0);
            if (_disposed || revision != _revision) return;
            if (inspected.pageCount == doc.snapshot.pageCount) {
              next = optimized.bytes;
              result = optimized;
              snapshot = inspected;
            } else {
              compressFailed = true;
            }
          } on Object {
            compressFailed = true;
          }
        } else {
          // 压缩后未变小且原文件已在上传限制内，保留原字节不徒增体积。
          result = OptimizeResult(
            repaired,
            0,
            repaired.length,
            fontsSubset: optimized.fontsSubset,
            objectsMerged: optimized.objectsMerged,
          );
        }
      }
      snapshot ??= await engine.inspect(next, 0);
      if (_disposed || revision != _revision) return;
      doc.commit(next);
      doc.page = 0;
      doc.snapshot = snapshot;
      optimization = result;
      needsSync = false;
      syncStatus = _syncSummary(
        next.length,
        repaired.length,
        result,
        compressFailed: compressFailed,
      );
    });
  }

  String _syncSummary(
    int after,
    int before,
    OptimizeResult? result, {
    required bool compressFailed,
  }) {
    final detail = result != null
        ? (result.bytes.length < before
              ? '压缩：${_formatFileSize(before)} → ${_formatFileSize(after)}（${result.label}）'
              : '体积 ${_formatFileSize(after)}（已是最小）')
        : '未压缩（${_formatFileSize(after)}，${compressFailed ? '文件结构无法整理' : '保持原样'}）';
    final notes = <String>[
      if (after > fileLimit) '超过 2MB 上传限制',
      if (parkedImageCount > 0) '$parkedImageCount 张暂存图片尚未放置',
      if (unmatchedImages > 0) '$unmatchedImages 张图片无对应页，未写入',
    ];
    return '已应用，可保存到本地 · $detail${notes.isEmpty ? '' : '；${notes.join('；')}'}';
  }

  static String _formatFileSize(int bytes) => bytes >= 1048576
      ? '${(bytes / 1048576).toStringAsFixed(2)} MB'
      : '${(bytes / 1024).toStringAsFixed(0)} KB';

  /// 左侧镜像只增加当前会话的来源页，右侧 PDF 及图片同步选择保持原意。
  Future<void> mirrorSourcePage({
    required int page,
    required int insertAt,
  }) async {
    final doc = source, destination = target, revision = _revision;
    if (doc == null || destination == null || busy) return;
    await _run(() async {
      if (page < 0 ||
          page >= doc.snapshot.pageCount ||
          insertAt < 0 ||
          insertAt > doc.snapshot.pageCount) {
        throw const FormatException('镜像来源或插入位置超出范围');
      }
      final origins = List<int>.of(doc.sourcePageOrigins);
      final next = await engine.copyPage(doc.bytes, doc.bytes, page, insertAt);
      final snapshot = await engine.inspect(next, 0);
      if (_disposed || revision != _revision) return;
      final mirrors =
          doc.mirrorPages.map((old) => old >= insertAt ? old + 1 : old).toSet()
            ..add(insertAt);
      doc.sourcePageOrigins
        ..clear()
        ..addAll(origins..insert(insertAt, origins[page]));
      doc.mirrorPages
        ..clear()
        ..addAll(mirrors);
      for (final material in materials.where((m) => !m.imported)) {
        if (material.page - 1 >= insertAt) material.page++;
      }
      doc.commit(next);
      doc.page = 0;
      doc.snapshot = snapshot;
      previewChanged();
    });
  }

  Future<void> copyPageToTarget({
    required bool fromOld,
    required int page,
    required int insertAt,
  }) async {
    final doc = target, from = fromOld ? source : target, revision = _revision;
    if (doc == null || from == null || busy) return;
    final copies = fromOld ? <SharedPdfImage>[] : imagesForPage(page);
    final copiedDeletes = fromOld
        ? <PdfEditObject>[]
        : List<PdfEditObject>.of(deletedImages[page] ?? []);
    await _run(() async {
      if (materials.length + copies.length > 30 ||
          [...materials, ...copies].fold<int>(0, (n, m) => n + m.png.length) >
              64 * 1024 * 1024) {
        throw const FormatException('复制后的共享图片超过容量，请先减少共享图片');
      }
      final next = await engine.copyPage(
        doc.repairBase,
        fromOld ? from.bytes : doc.repairBase,
        page,
        insertAt,
      );
      final snapshot = await engine.inspect(next, 0);
      if (_disposed || revision != _revision) return;
      doc.repairBase = next;
      final shifted = {
        for (final entry in deletedImages.entries)
          (entry.key >= insertAt ? entry.key + 1 : entry.key): entry.value,
      };
      deletedImages
        ..clear()
        ..addAll(shifted);
      if (copiedDeletes.isNotEmpty) deletedImages[insertAt] = copiedDeletes;
      for (final material in materials.where((m) => m.imported)) {
        if (material.targetPage! >= insertAt) {
          material.targetPage = material.targetPage! + 1;
        }
      }
      for (final m in copies) {
        materials.add(
          SharedPdfImage(
            m.png,
            m.source,
            insertAt + 1,
            m.aspectRatio,
            imported: true,
            local: m.local,
            staged: m.staged,
            targetPage: insertAt,
            bounds: m.bounds,
            sourceSize: m.sourceSize,
            basis: m.basis,
          ),
        );
      }
      doc.commit(next);
      doc.page = 0;
      doc.snapshot = snapshot;
      previewTarget = EditDocument(doc.caseNo, next, snapshot, copy: false);
      previewChanged();
    });
  }

  Future<void> importLocalImage(
    Uint8List bytes,
    String name,
    int page,
    Rect bounds,
  ) async {
    final doc = target, revision = _revision;
    if (doc == null || busy) return;
    await _run(() async {
      if (page < 0 || page >= doc.pageSizes.length) {
        throw const FormatException('目标页码超出范围');
      }
      if (materials.length >= 30 || bytes.length > 20 * 1024 * 1024) {
        throw const FormatException('共享区最多 30 张，单张图片不得超过 20 MiB');
      }
      final decoded = await compute(normalizeImportedImage, bytes);
      if (_disposed || revision != _revision) return;
      if (materials.fold<int>(decoded.png.length, (n, m) => n + m.png.length) >
          64 * 1024 * 1024) {
        throw const FormatException('共享区超过 64 MiB');
      }
      final material = SharedPdfImage(
        decoded.png,
        name,
        page + 1,
        decoded.ratio,
        imported: true,
        targetPage: page,
        bounds: bounds,
        sourceSize: doc.pageSizes[page],
      );
      materials.add(material);
      previewChanged();
    });
  }

  Future<void> _change(
    Future<Uint8List> Function(EditDocument) operation, {
    bool nextPage = false,
  }) async {
    final doc = target;
    if (doc == null || busy) return;
    await _run(() async {
      final bytes = await operation(doc);
      final page = doc.page + (nextPage ? 1 : 0);
      final snapshot = await engine.inspect(bytes, page);
      if (_disposed) return;
      doc.commit(bytes);
      doc.page = page;
      doc.snapshot = snapshot;
    });
  }

  Future<void> text(PdfEditObject object, String value) => _change((doc) async {
    final font = await rootBundle.load('assets/fonts/NotoSansSC-Regular.ttf');
    final raw =
        jsonDecode(
              await rootBundle.loadString('assets/fonts/NotoSansSC.cmap.json'),
            )
            as Map<String, dynamic>;
    final glyphs = {
      for (final e in raw.entries) int.parse(e.key): e.value as int,
    };
    return engine.replaceText(
      doc.bytes,
      doc.page,
      object,
      value,
      glyphs: glyphs,
      fontBytes: font.buffer.asUint8List(
        font.offsetInBytes,
        font.lengthInBytes,
      ),
    );
  });
  Future<void> insert(SharedPdfImage material, Offset at) => _change((doc) {
    final width = .38;
    final height =
        (width *
                doc.snapshot.size.width /
                material.aspectRatio /
                doc.snapshot.size.height)
            .clamp(.01, .8);
    final rect = Rect.fromLTWH(
      (at.dx - width / 2).clamp(0, 1 - width),
      (at.dy - height / 2).clamp(0, 1 - height),
      width,
      height,
    );
    return engine.insertImage(doc.bytes, doc.page, material.png, rect);
  });
  Future<void> replace(PdfEditObject object, Uint8List png) =>
      _change((doc) => engine.replaceImage(doc.bytes, doc.page, object, png));
  Future<void> move(PdfEditObject object, Rect bounds) =>
      _change((doc) => engine.moveImage(doc.bytes, doc.page, object, bounds));
  Future<void> delete(PdfEditObject object) =>
      _change((doc) => engine.deleteImage(doc.bytes, doc.page, object));
  Future<void> duplicate() => _change(
    (doc) => engine.duplicatePage(doc.bytes, doc.page),
    nextPage: true,
  );

  Future<void> discardChanges() async {
    final doc = target;
    if (doc == null || busy) return;
    await _run(() async {
      final snapshot = await engine.inspect(doc.original, 0);
      if (_disposed) return;
      doc.bytes = Uint8List.fromList(doc.original);
      doc.page = 0;
      doc.snapshot = snapshot;
      doc.undo.clear();
      doc.redo.clear();
      doc.saved = null;
      optimization = null;
    });
  }

  Future<void> history(bool redo) async {
    final doc = target;
    if (doc == null || busy) return;
    final from = redo ? doc.redo : doc.undo, to = redo ? doc.undo : doc.redo;
    if (from.isEmpty) return;
    await _run(() async {
      final next = from.last;
      var page = doc.page;
      // A duplicated last page may disappear on undo.
      PdfPageSnapshot snapshot;
      try {
        snapshot = await engine.inspect(next, page);
      } on FormatException {
        page = 0;
        snapshot = await engine.inspect(next, page);
      }
      if (_disposed) return;
      from.removeLast();
      to.add(doc.bytes);
      doc.bytes = next;
      doc.page = page;
      doc.snapshot = snapshot;
    });
  }

  void markSaved(Uint8List saved) {
    if (_disposed || target == null || !listEquals(target!.bytes, saved)) {
      return;
    }
    target!.saved = Uint8List.fromList(saved);
    notifyListeners();
  }

  Future<void> removeMaterial(SharedPdfImage image) async {
    if (busy) return;
    materials.remove(image);
    previewChanged();
  }

  void clearMaterials() {
    materials.clear();
    previewChanged();
  }

  void reset() {
    _revision++;
    engine.releaseDocuments();
    busy = false;
    source = target = previewTarget = null;
    targetWork = null;
    deletedImages.clear();
    materials.clear();
    materialsRevision++;
    needsSync = false;
    syncStatus = null;
    signatureAlign = null;
    optimization = null;
    error = null;
    notifyListeners();
  }

  Future<void> _run(Future<void> Function() task) async {
    if (busy) return;
    final revision = _revision;
    busy = true;
    error = null;
    notifyListeners();
    try {
      await task();
    } catch (e) {
      if (!_disposed && revision == _revision) error = _message(e);
    } finally {
      if (!_disposed && revision == _revision) {
        busy = false;
        notifyListeners();
      }
    }
  }

  static String _message(Object e) =>
      e is FormatException ? e.message : 'PDF 操作失败（${e.runtimeType}）';
  @override
  void dispose() {
    _disposed = true;
    _revision++;
    engine.releaseDocuments();
    materials.clear();
    source = target = previewTarget = null;
    targetWork = null;
    deletedImages.clear();
    super.dispose();
  }
}

({Uint8List png, double ratio}) normalizeImportedImage(Uint8List bytes) {
  final decoder = img.findDecoderForData(bytes);
  final info = decoder?.startDecode(bytes);
  if (info == null ||
      info.width <= 0 ||
      info.height <= 0 ||
      info.width * info.height > 40000000) {
    throw const FormatException('图片无法读取或超过 4000 万像素');
  }
  final frame = decoder!.decodeFrame(0);
  if (frame == null) throw const FormatException('图片解码失败');
  final image = img.bakeOrientation(frame);
  return (
    png: Uint8List.fromList(img.encodePng(image)),
    ratio: image.width / image.height,
  );
}

/// 一次进行中的请求及其全部请求方的需要判断。
class _Request<T> {
  _Request(bool Function() first) : needs = [first];
  final List<bool Function()> needs;
  late Future<T> future;
  bool needed() => needs.any((need) => need());
}
