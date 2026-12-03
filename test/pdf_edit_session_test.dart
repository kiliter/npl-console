import 'dart:async';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:npl_maintenance/core/batch_repair/pdf_optimizer.dart';
import 'package:npl_maintenance/core/pdf_editor/edit_session.dart';
import 'package:npl_maintenance/core/pdf_editor/pdf_engine.dart';

class _DelayedEngine extends PdfEditEngine {
  // 假引擎没有真实文字层，页面类型固定为地市协议页，避免调用原生识别。
  @override
  Future<PdfPageKind> pageKind(
    Uint8List bytes,
    int index, {
    bool Function()? isNeeded,
  }) async => PdfPageKind.cityAgreement;

  final first = Completer<PdfPageSnapshot>();
  int calls = 0;
  @override
  Future<PdfPageSnapshot> inspect(
    Uint8List bytes,
    int pageIndex, {
    bool Function()? isNeeded,
  }) async {
    if (calls++ == 0) return first.future;
    return PdfPageSnapshot(Uint8List(0), const Size(595, 842), [], 1);
  }
}

void main() {
  test(
    'environment reset cannot be overwritten by an old document load',
    () async {
      final engine = _DelayedEngine();
      final active = PdfEditSession(engine: engine);
      final loading = active.load('OLD_ENV', Uint8List.fromList([1]));
      active.reset();
      await active.load('NEW_ENV', Uint8List.fromList([2]));
      engine.first.complete(
        PdfPageSnapshot(Uint8List(0), const Size(595, 842), [], 1),
      );
      await loading;
      expect(active.target!.caseNo, 'NEW_ENV');
      expect(active.busy, isFalse);
      active.dispose();
    },
  );
  test(
    'disposing while a load is in flight does not notify or restore a document',
    () async {
      final engine = _DelayedEngine();
      final active = PdfEditSession(engine: engine);
      var notices = 0;
      active.addListener(() => notices++);
      final loading = active.load('OLD', Uint8List.fromList([1]));
      active.dispose();
      engine.first.complete(
        PdfPageSnapshot(Uint8List(0), const Size(595, 842), [], 1),
      );
      await loading;
      expect(notices, 1);
      expect(active.target, isNull);
    },
  );
  test(
    'failed saves and saving an old revision cannot clear new dirty state',
    () {
      final first = Uint8List.fromList([1]), next = Uint8List.fromList([2]);
      final doc = EditDocument(
        'A',
        first,
        PdfPageSnapshot(Uint8List(0), const Size(595, 842), [], 1),
      );
      final session = PdfEditSession()..target = doc;
      doc.commit(next);
      session.markSaved(first);
      expect(doc.dirty, isTrue);
      session.markSaved(next);
      expect(doc.dirty, isFalse);
      doc.commit(Uint8List.fromList([3]));
      expect(doc.dirty, isTrue);
      session.dispose();
    },
  );
  test('synchronize 压缩成功、已是最小、无法整理和超限提示行为正确', () async {
    final raw = Uint8List(4096);
    final smaller = Uint8List(1024);
    final larger = Uint8List(5120);
    final overLimit = Uint8List(fileLimit + 64);

    final engine = _SyncFakeEngine(raw);
    var mode = 'smaller';
    final session = PdfEditSession(
      engine: engine,
      optimizer: (bytes) async => switch (mode) {
        'smaller' => OptimizeResult(smaller, 0, bytes.length),
        'larger' => OptimizeResult(larger, 0, bytes.length),
        'over' => OptimizeResult(overLimit, 4, bytes.length),
        'badInspect' => OptimizeResult(Uint8List(512), 0, bytes.length),
        _ => null,
      },
    );
    await session.load('NEW', Uint8List.fromList([1]));
    session.previewChanged();

    // 1. 压缩变小：采用压缩结果并展示前后体积与档位。
    await session.synchronize();
    expect(session.error, isNull);
    expect(session.target!.bytes, same(smaller));
    expect(session.optimization?.level, 0);
    expect(session.syncStatus, contains('压缩：4 KB → 1 KB'));
    expect(session.syncStatus, contains(optimizeLevels[0]));

    // 2. 压缩后反而变大且原文件在限制内：保留原字节。
    mode = 'larger';
    session.previewChanged();
    expect(session.optimization, isNull);
    await session.synchronize();
    expect(session.target!.bytes, same(raw));
    expect(session.syncStatus, contains('已是最小'));

    // 3. 压缩返回 null：回退原字节并提示未压缩。
    mode = 'null';
    session.previewChanged();
    await session.synchronize();
    expect(session.target!.bytes, same(raw));
    expect(session.optimization, isNull);
    expect(session.syncStatus, contains('未压缩'));

    // 4. 压缩结果无法被引擎打开（页数异常）：回退原字节并提示未压缩。
    mode = 'badInspect';
    engine.badBytesLength = 512;
    session.previewChanged();
    await session.synchronize();
    expect(session.target!.bytes, same(raw));
    expect(session.optimization, isNull);
    expect(session.syncStatus, contains('未压缩'));
    engine.badBytesLength = null;

    // 5. 压缩后仍超过 2MB 上传限制：给出超限提示。
    mode = 'over';
    engine.repairedBytes = Uint8List(fileLimit + 2048);
    session.previewChanged();
    await session.synchronize();
    expect(session.target!.bytes, same(overLimit));
    expect(session.optimization?.fits, isFalse);
    expect(session.syncStatus, contains('超过 2MB 上传限制'));

    session.dispose();
  });
}

class _SyncFakeEngine extends PdfEditEngine {
  Uint8List repairedBytes;
  int? badBytesLength;
  _SyncFakeEngine(this.repairedBytes);

  @override
  Future<PdfPageKind> pageKind(
    Uint8List bytes,
    int index, {
    bool Function()? isNeeded,
  }) async => PdfPageKind.cityAgreement;

  @override
  Future<PdfPageSnapshot> inspect(
    Uint8List bytes,
    int pageIndex, {
    bool Function()? isNeeded,
  }) async {
    if (badBytesLength != null && bytes.length == badBytesLength) {
      throw const FormatException('压缩结果损坏');
    }
    return PdfPageSnapshot(Uint8List(0), const Size(595, 842), [], 1);
  }

  @override
  Future<Uint8List> synchronizeImages(
    Uint8List bytes,
    List<PdfImagePlacement> images, {
    Map<int, List<PdfEditObject>> removed = const {},
  }) async => repairedBytes;
}
