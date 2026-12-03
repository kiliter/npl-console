import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:npl_maintenance/core/maintenance_controller.dart';
import 'package:npl_maintenance/core/pdf_editor/edit_session.dart';
import 'package:npl_maintenance/core/pdf_editor/pdf_engine.dart';
import 'package:npl_maintenance/ui/pdf_editor/pdf_editor_screen.dart';

/// 1x1 透明 PNG，用于假引擎返回合法预览图。
final _png = Uint8List.fromList(const [
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0,
  0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120,
  156, 99, 248, 255, 255, 63, 0, 5, 254, 2, 254, 167, 53, 129, 132, 0, 0, 0, 0,
  73, 69, 78, 68, 174, 66, 96, 130,
]);

/// 用字节序列本身编码每页的 [PdfPageKind.index]，便于精确验证 copyPage 的来源页与插入顺序。
Uint8List _encodeDoc(List<PdfPageKind> kinds) =>
    Uint8List.fromList([for (final k in kinds) k.index]);

class _CopyRecord {
  final int index;
  final int insertAt;
  final Uint8List targetBefore;
  final Uint8List sourceBefore;
  const _CopyRecord({
    required this.index,
    required this.insertAt,
    required this.targetBefore,
    required this.sourceBefore,
  });
}

class _KindTrackingEngine extends PdfEditEngine {
  final List<_CopyRecord> copies = [];

  @override
  Future<PdfPageSnapshot> inspect(
    Uint8List bytes,
    int pageIndex, {
    bool Function()? isNeeded,
  }) async => PdfPageSnapshot(
    _png,
    const Size(595, 842),
    const [],
    bytes.length,
    kind: PdfPageKind.values[bytes[pageIndex]],
  );

  @override
  Future<PdfPageKind> pageKind(
    Uint8List bytes,
    int index, {
    bool Function()? isNeeded,
  }) async => PdfPageKind.values[bytes[index]];

  @override
  Future<Uint8List> thumbnail(
    Uint8List bytes,
    int index, {
    bool Function()? isNeeded,
  }) async => _png;

  @override
  Future<Uint8List> previewBackground(
    Uint8List bytes,
    int page,
    List<PdfEditObject> hidden,
  ) async => _png;

  @override
  Future<Uint8List> copyPage(
    Uint8List target,
    Uint8List source,
    int index,
    int insertAt,
  ) async {
    copies.add(
      _CopyRecord(
        index: index,
        insertAt: insertAt,
        targetBefore: Uint8List.fromList(target),
        sourceBefore: Uint8List.fromList(source),
      ),
    );
    final next = List<int>.of(target)..insert(insertAt, source[index]);
    return Uint8List.fromList(next);
  }
}

void main() {
  test('老单据签字页较少时，按新单据签字页数在老单据签字页最后一页后自动镜像补充', () async {
    final engine = _KindTrackingEngine();
    final session = PdfEditSession(engine: engine);
    addTearDown(session.dispose);

    // 老单据：受理、签字(1)、签字(2)、抄录 -> 共 2 页签字，最后一页签字在索引 2。
    final oldBytes = _encodeDoc([
      PdfPageKind.acceptance,
      PdfPageKind.signature,
      PdfPageKind.signature,
      PdfPageKind.riskTranscript,
    ]);
    // 新单据：受理、签字、签字、签字、签字、抄录 -> 共 4 页签字。
    final newBytes = _encodeDoc([
      PdfPageKind.acceptance,
      PdfPageKind.signature,
      PdfPageKind.signature,
      PdfPageKind.signature,
      PdfPageKind.signature,
      PdfPageKind.riskTranscript,
    ]);

    await session.load(
      'NEW_001',
      newBytes,
      sourceNo: 'OLD_001',
      sourceBytes: oldBytes,
    );

    expect(session.error, isNull);
    expect(session.signatureAlign, isNotNull);
    expect(session.signatureAlign!.paddedOld, isTrue);
    expect(session.signatureAlign!.oldCount, 2);
    expect(session.signatureAlign!.newCount, 4);
    expect(session.signatureAlign!.sourcePage, 2); // 老单据签字页的最后一页
    expect(session.signatureAlign!.insertAt, 3);
    expect(session.signatureAlign!.addedPages, 2);

    // 老单据页数从 4 补齐到 6，新增镜像页位于 3 和 4，原始来源均为第 2 页。
    expect(session.source!.snapshot.pageCount, 6);
    expect(session.source!.mirrorPages, {3, 4});
    expect(session.source!.sourcePageOrigins, [0, 1, 2, 2, 2, 3]);
    expect(
      [for (var i = 0; i < 6; i++) session.source!.pageKindNow(i)],
      [
        PdfPageKind.acceptance,
        PdfPageKind.signature,
        PdfPageKind.signature,
        PdfPageKind.signature,
        PdfPageKind.signature,
        PdfPageKind.riskTranscript,
      ],
    );
    // 复制来源确实是老单据索引 2，插入位置为 3 和 4。
    expect(engine.copies.length, 2);
    expect(engine.copies[0].index, 2);
    expect(engine.copies[0].insertAt, 3);
    expect(engine.copies[1].index, 2);
    expect(engine.copies[1].insertAt, 4);

    // 右侧新单据未被修改。
    expect(session.target!.snapshot.pageCount, 6);
    expect(session.target!.edited, isFalse);
    expect(session.needsSync, isFalse);
  });

  test('新单据签字页较少时，用新单据签字页最后一页自动补齐右侧新单据', () async {
    final engine = _KindTrackingEngine();
    final session = PdfEditSession(engine: engine);
    addTearDown(session.dispose);

    // 老单据：受理、签字、签字、签字、协议 -> 共 3 页签字。
    final oldBytes = _encodeDoc([
      PdfPageKind.acceptance,
      PdfPageKind.signature,
      PdfPageKind.signature,
      PdfPageKind.signature,
      PdfPageKind.cityAgreement,
    ]);
    // 新单据：受理、签字(1)、协议(2) -> 只有 1 页签字，最后一页签字在索引 1。
    final newBytes = _encodeDoc([
      PdfPageKind.acceptance,
      PdfPageKind.signature,
      PdfPageKind.cityAgreement,
    ]);

    await session.load(
      'NEW_002',
      newBytes,
      sourceNo: 'OLD_002',
      sourceBytes: oldBytes,
    );

    expect(session.error, isNull);
    expect(session.signatureAlign, isNotNull);
    expect(session.signatureAlign!.paddedOld, isFalse);
    expect(session.signatureAlign!.oldCount, 3);
    expect(session.signatureAlign!.newCount, 1);
    expect(session.signatureAlign!.sourcePage, 1); // 新单据签字页的最后一页
    expect(session.signatureAlign!.insertAt, 2);
    expect(session.signatureAlign!.addedPages, 2);

    // 右侧新单据与预览文档均从 3 页补齐到 5 页。
    expect(session.target!.snapshot.pageCount, 5);
    expect(session.previewTarget!.snapshot.pageCount, 5);
    expect(session.target!.edited, isTrue);
    expect(session.needsSync, isTrue);
    expect(session.target!.repairBase, session.target!.bytes);
    expect(
      [for (var i = 0; i < 5; i++) session.target!.pageKindNow(i)],
      [
        PdfPageKind.acceptance,
        PdfPageKind.signature,
        PdfPageKind.signature,
        PdfPageKind.signature,
        PdfPageKind.cityAgreement,
      ],
    );
    // 复制来源确实是新单据自身索引 1（不是老单据），依次插在 2 和 3。
    expect(engine.copies.length, 2);
    expect(engine.copies[0].index, 1);
    expect(engine.copies[0].insertAt, 2);
    expect(engine.copies[0].sourceBefore, newBytes);
    expect(engine.copies[1].index, 1);
    expect(engine.copies[1].insertAt, 3);

    // 老单据未被镜像修改。
    expect(session.source!.snapshot.pageCount, 5);
    expect(session.source!.mirrorPages, isEmpty);
  });

  test('签字页数量一致或任一单据无签字页时不触发自动补齐', () async {
    final engine = _KindTrackingEngine();
    final session = PdfEditSession(engine: engine);
    addTearDown(session.dispose);

    final twoSigs = _encodeDoc([
      PdfPageKind.acceptance,
      PdfPageKind.signature,
      PdfPageKind.signature,
    ]);
    await session.load(
      'NEW_EQ',
      twoSigs,
      sourceNo: 'OLD_EQ',
      sourceBytes: twoSigs,
    );
    expect(session.signatureAlign, isNull);
    expect(engine.copies, isEmpty);

    final noSig = _encodeDoc([PdfPageKind.acceptance, PdfPageKind.cityAgreement]);
    await session.load(
      'NEW_ZERO',
      noSig,
      sourceNo: 'OLD_TWO',
      sourceBytes: twoSigs,
    );
    expect(session.signatureAlign, isNull);
    expect(engine.copies, isEmpty);
  });

  testWidgets('单据图片修复页展示签字页自动补齐提示横幅', (tester) async {
    tester.view.physicalSize = const Size(1280, 800);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final engine = _KindTrackingEngine();
    final session = PdfEditSession(engine: engine);
    final controller = MaintenanceController();
    addTearDown(session.dispose);
    addTearDown(controller.dispose);

    await session.load(
      'NEW_UI',
      _encodeDoc([PdfPageKind.acceptance, PdfPageKind.signature]),
      sourceNo: 'OLD_UI',
      sourceBytes: _encodeDoc([
        PdfPageKind.acceptance,
        PdfPageKind.signature,
        PdfPageKind.signature,
      ]),
    );

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: PdfEditorScreen(controller: controller, session: session),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(
      find.byKey(const ValueKey('repair-signature-align-banner')),
      findsOneWidget,
    );
    expect(find.textContaining('已自动对齐签字页'), findsWidgets);
    expect(find.textContaining('新 1 页 < 旧 2 页'), findsWidgets);
  });
}
