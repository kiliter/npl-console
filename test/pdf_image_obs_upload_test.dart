import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:image/image.dart' as img;
import 'package:pdfrx/pdfrx.dart';
import 'package:npl_maintenance/core/contracts.dart';
import 'package:npl_maintenance/core/maintenance_controller.dart';
import 'package:npl_maintenance/core/pdf_editor/pdf_engine.dart';
import 'package:npl_maintenance/core/pdf_image_obs.dart';
import 'package:npl_maintenance/core/request_log_store.dart';
import 'package:npl_maintenance/ui/pdf_image_obs_upload_dialog.dart';
import 'package:npl_maintenance/ui/pdf_reader.dart';
import 'support/pdfium_test_module.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  const settings = ConnectionSettings(
    baseUrl: 'https://example.invalid/npl',
    loginNo: 'test',
    channel: 'test',
  );

  Uint8List makePng(int r, int g, int b, {int a = 255}) {
    final image = img.Image(width: 40, height: 30, numChannels: 4);
    img.fill(image, color: img.ColorRgba8(r, g, b, a));
    return Uint8List.fromList(img.encodePng(image));
  }

  bool hasSub(List<int> haystack, List<int> needle) {
    if (needle.length > haystack.length) return false;
    for (var i = 0; i + needle.length <= haystack.length; i++) {
      var match = true;
      for (var j = 0; j < needle.length; j++) {
        if (haystack[i + j] != needle[j]) {
          match = false;
          break;
        }
      }
      if (match) return true;
    }
    return false;
  }

  MaintenanceController makeController(http.BaseClient client) {
    final logDir = Directory.systemTemp.createTempSync('npl_obs_upload_test_');
    addTearDown(() {
      if (logDir.existsSync()) logDir.deleteSync(recursive: true);
    });
    return MaintenanceController(
      clientFactory: () => client,
      testToken: () => 'temporary-test-token',
      logStore: RequestLogStore(directoryProvider: () async => logDir),
    )..settings = settings;
  }

  group('resolvePicObsTarget', () {
    test('解析 /besdate 与普通 NAS 路径', () {
      final work = <String, dynamic>{
        'caseNo': '993581123835666432',
        'regionCode': '22',
        'ext8': '2',
      };
      final target = resolvePicObsTarget({
        'picPath':
            '/besdate/ngpdf/image/22/200666560568414260delegate1794377591499.jpg',
      }, work, settings);
      expect(target.bucketName, 'receipt22');
      expect(
        target.objectName,
        '200666560568414260delegate1794377591499.jpg',
      );
      expect(target.ext8, '2');
      expect(target.isBesdate, isTrue);
      expect(target.isObsComposite, isFalse);
      expect(target.bucketOverridden, isFalse);

      final winTarget = resolvePicObsTarget({
        'picPath': r'C:\nas\pic\win_photo.png',
      }, {'regionCode': '025', 'ext8': ''}, settings);
      expect(winTarget.bucketName, 'receipt025');
      expect(winTarget.objectName, 'win_photo.png');
      expect(winTarget.ext8, '0');
      expect(winTarget.isBesdate, isFalse);
    });

    test('解析 & 拼接的 OBS 路径并支持覆盖桶', () {
      final work = <String, dynamic>{'regionCode': '22', 'ext8': '2'};
      final composite = resolvePicObsTarget({
        'picPath': 'attached&abc_cert.jpg',
      }, work, settings);
      expect(composite.bucketName, 'attached');
      expect(composite.objectName, 'abc_cert.jpg');
      expect(composite.ext8, '0');
      expect(composite.isObsComposite, isTrue);

      const overriddenSettings = ConnectionSettings(
        baseUrl: 'https://example.invalid/npl',
        bucket: 'test-bucket',
        loginNo: 'test',
        channel: 'test',
      );
      final overridden = resolvePicObsTarget({
        'picPath': '/besdate/ngpdf/image/22/sample.jpg',
      }, work, overriddenSettings);
      expect(overridden.bucketName, 'test-bucket');
      expect(overridden.bucketOverridden, isTrue);
    });

    test('缺少必要字段或格式错误时抛 FormatException', () {
      expect(
        () => resolvePicObsTarget(
          {'picPath': '  '},
          {'regionCode': '22'},
          settings,
        ),
        throwsFormatException,
      );
      expect(
        () => resolvePicObsTarget(
          {'picPath': '/besdate/a.jpg'},
          {'regionCode': ''},
          settings,
        ),
        throwsFormatException,
      );
      expect(
        () => resolvePicObsTarget(
          {'picPath': 'attached&'},
          {'regionCode': '22'},
          settings,
        ),
        throwsFormatException,
      );
    });
  });

  group('encodeImageForObs', () {
    test('目标为 .jpg 时将透明通道合成为白底标准 JPEG', () {
      final png = makePng(200, 10, 10, a: 0);
      final encoded = encodeImageForObs(png, 'delegate.jpg');
      expect(encoded.format, 'JPEG');
      expect(encoded.width, 40);
      expect(encoded.height, 30);
      expect(encoded.bytes[0], 0xff);
      expect(encoded.bytes[1], 0xd8);
      final decoded = img.decodeJpg(encoded.bytes)!;
      final pixel = decoded.getPixel(5, 5);
      expect(pixel.r, greaterThan(245));
      expect(pixel.g, greaterThan(245));
      expect(pixel.b, greaterThan(245));
    });

    test('目标为 .png 时保持 PNG', () {
      final png = makePng(10, 20, 200);
      final encoded = encodeImageForObs(png, 'sign_0.png');
      expect(encoded.format, 'PNG');
      expect(encoded.bytes, png);
    });
  });

  group('MaintenanceController 非破坏性查询与上传', () {
    test('fetchWorkPictures 查询 /api/wopic/queryList 且不改变主界面状态，支持缓存与刷新', () async {
      var calls = 0;
      final client = MockClient((request) async {
        calls++;
        expect(request.url.path, '/npl/api/wopic/queryList');
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(body, {'caseNo': 'CASE-1', 'opMonth': '202611'});
        return http.Response(
          jsonEncode([
            {
              'id': 'PIC-1',
              'picPath': '/besdate/ngpdf/image/22/test.jpg',
              'picType': '99',
            },
          ]),
          200,
        );
      });
      final c = makeController(client);
      final work = <String, dynamic>{
        'caseNo': 'CASE-1',
        'opMonth': '202611',
        'regionCode': '22',
      };
      c.chooseWork(work);
      final sentinelPdf = Uint8List.fromList([37, 80, 68, 70]);
      c.bytes = sentinelPdf;
      c.contentType = 'pdf';

      final rows1 = await c.fetchWorkPictures(work);
      expect(rows1, hasLength(1));
      expect(calls, 1);
      expect(c.busy, isFalse);
      expect(identical(c.bytes, sentinelPdf), isTrue);
      expect(identical(c.work, work), isTrue);

      final rows2 = await c.fetchWorkPictures(work);
      expect(rows2, hasLength(1));
      expect(calls, 1);
      expect(c.cacheHits, 1);

      final rows3 = await c.fetchWorkPictures(work, forceRefresh: true);
      expect(rows3, hasLength(1));
      expect(calls, 2);
      c.dispose();
    });

    test('uploadFile keepView=true 不切换 busy 且上传后失效同目标 OBS 读缓存', () async {
      var unLookCalls = 0;
      var lookCalls = 0;
      final client = MockClient((request) async {
        if (request.url.path.endsWith('/test/un_look')) {
          unLookCalls++;
          return http.Response.bytes([137, 80, 78, 71, 1, 2, 3], 200);
        }
        if (request.url.path.endsWith('/test/look')) {
          lookCalls++;
          return http.Response('true', 200);
        }
        return http.Response('not found', 404);
      });
      final c = makeController(client);
      final work = <String, dynamic>{
        'caseNo': 'CASE-1',
        'regionCode': '22',
        'ext8': '2',
      };
      final picAsset = const Asset('test.jpg', '图片', 'image', {});
      c.chooseWork(work);
      await c.loadAsset(picAsset);
      expect(unLookCalls, 1);

      var sawBusyTrue = false;
      c.addListener(() {
        if (c.busy) sawBusyTrue = true;
      });
      await c.uploadFile(
        'test.jpg',
        Uint8List.fromList([255, 216, 255, 224]),
        'receipt22',
        'test.jpg',
        '2',
        keepView: true,
      );
      expect(lookCalls, 1);
      expect(sawBusyTrue, isFalse);

      // 已上传后重新读取应再次发起 /test/un_look 而非命中旧缓存。
      await c.loadAsset(picAsset);
      expect(unLookCalls, 2);
      c.dispose();
    });
  });

  group('PdfEditEngine + UI 选图上传全流程', () {
    late Uint8List pdfWithImage;
    late PdfEditEngine engine;

    setUpAll(() async {
      Pdfrx.pdfiumModulePath = pdfiumTestModule();
      await pdfrxInitialize();
      engine = PdfEditEngine();
      final base = File('test/fixtures/reader.pdf').readAsBytesSync();
      pdfWithImage = await engine.insertImage(
        base,
        0,
        makePng(255, 0, 0),
        const Rect.fromLTWH(.2, .3, .4, .2),
      );
    });

    tearDownAll(() async {
      await engine.releaseDocuments();
    });

    test('PdfEditEngine.pageImages 仅提取图片对象且坐标与 extractImage 匹配', () async {
      final images = await engine.pageImages(pdfWithImage, 0);
      expect(images, hasLength(1));
      expect(images.single.kind, PdfObjectKind.image);
      expect(images.single.basis, isNull);
      expect(images.single.bounds.left, closeTo(.2, .002));
      expect(images.single.bounds.top, closeTo(.3, .002));
      final png = await engine.extractImage(pdfWithImage, 0, images.single);
      final decoded = img.decodePng(png)!;
      expect(decoded.getPixel(5, 5).r, greaterThan(240));
    });

    test('PdfEditEngine.pageImagesBatch 单次原生调用提取多页图片', () async {
      final before = engine.debugNativeCount;
      final batch = await engine.pageImagesBatch(pdfWithImage, [0, 1, 2, 99]);
      expect(engine.debugNativeCount - before, 1);
      expect(batch.keys.toList()..sort(), [0, 1, 2]);
      expect(batch[0], hasLength(1));
      expect(batch[0]!.single.basis, isNull);
    });

    testWidgets(
      'PdfImageObsUploadDialog：关联查询 -> 选择 /besdate -> 预览桶名与文件 -> 二次确认覆盖',
      (tester) async {
        await tester.binding.setSurfaceSize(const Size(1200, 900));
        addTearDown(() => tester.binding.setSurfaceSize(null));

        http.Request? uploadRequest;
        final c = makeController(
          MockClient((request) async {
            if (request.url.path.endsWith('/api/wopic/queryList')) {
              return http.Response.bytes(
                utf8.encode(
                  jsonEncode([
                    {
                      'id': '993581124959739904',
                      'picPath':
                          '/besdate/ngpdf/image/22/200666560568414260delegate1794377591499.jpg',
                      'picType': '99',
                      'picTypeName': '业务照片',
                      'custName': '郭勇红',
                      'opTime': '2026-11-11 14:13:15',
                    },
                  ]),
                ),
                200,
              );
            }
            if (request.url.path.endsWith('/test/look')) {
              uploadRequest = request;
              return http.Response('true', 200);
            }
            return http.Response('unexpected', 500);
          }),
        );
        final work = <String, dynamic>{
          'caseNo': '993581123835666432',
          'sysAccept': '200666560568414260',
          'opMonth': '202611',
          'regionCode': '22',
          'ext7': '1',
          'ext8': '2',
        };
        final objects = (await tester.runAsync(
          () => engine.pageImages(pdfWithImage, 0),
        ))!;
        final selection = PdfSelectedImage(
          pageIndex: 0,
          object: objects.single,
        );

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: Builder(
                builder: (context) => Center(
                  child: ElevatedButton(
                    onPressed: () => showPdfImageObsUploadDialog(
                      context,
                      controller: c,
                      work: work,
                      pdfBytes: pdfWithImage,
                      selection: selection,
                      engine: engine,
                    ),
                    child: const Text('打开弹窗'),
                  ),
                ),
              ),
            ),
          ),
        );

        await tester.tap(find.text('打开弹窗'));
        for (var i = 0; i < 40; i++) {
          await tester.pump(const Duration(milliseconds: 50));
          await tester.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 20)),
          );
          if (find.byKey(const ValueKey('pic-record-0')).evaluate().isNotEmpty &&
              find.byType(Image).evaluate().isNotEmpty) {
            break;
          }
        }
        expect(find.text('/besdate 未同步 OBS'), findsOneWidget);
        expect(
          find.textContaining(
            '200666560568414260delegate1794377591499.jpg',
          ),
          findsWidgets,
        );

        // 未选图片记录前「上传」不可点。
        final nextBtnBefore = tester.widget<FilledButton>(
          find.byKey(const ValueKey('pdf-image-obs-next')),
        );
        expect(nextBtnBefore.onPressed, isNull);

        await tester.tap(find.byKey(const ValueKey('pic-record-0')));
        await tester.pump();
        await tester.tap(find.byKey(const ValueKey('pdf-image-obs-next')));

        for (var i = 0; i < 40; i++) {
          await tester.pump(const Duration(milliseconds: 50));
          await tester.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 20)),
          );
          if (find
              .byKey(const ValueKey('pdf-image-obs-confirm-step'))
              .evaluate()
              .isNotEmpty) {
            break;
          }
        }
        expect(find.text('即将上传到的 OBS 目标信息'), findsOneWidget);
        expect(find.text('receipt22'), findsOneWidget);
        expect(
          find.text('200666560568414260delegate1794377591499.jpg'),
          findsOneWidget,
        );

        // 点击「确认覆盖上传」弹出二次确认；点「取消」不发出请求。
        await tester.tap(find.byKey(const ValueKey('pdf-image-obs-confirm-step')));
        await tester.pumpAndSettle();
        expect(find.text('二次确认 · 覆盖 OBS 文件'), findsOneWidget);
        await tester.tap(find.text('取消').last);
        await tester.pumpAndSettle();
        expect(uploadRequest, isNull);

        // 再次确认并点「确认覆盖」，校验请求体参数与 JPEG 内容。
        await tester.tap(find.byKey(const ValueKey('pdf-image-obs-confirm-step')));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const ValueKey('pdf-image-obs-final-confirm')));
        for (var i = 0; i < 40; i++) {
          await tester.pump(const Duration(milliseconds: 50));
          await tester.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 20)),
          );
          if (uploadRequest != null &&
              find.byType(PdfImageObsUploadDialog).evaluate().isEmpty) {
            break;
          }
        }
        await tester.pump(const Duration(milliseconds: 100));

        expect(uploadRequest, isNotNull);
        expect(uploadRequest!.url.path, '/npl/test/look');
        final body = uploadRequest!.bodyBytes;
        expect(
          hasSub(body, utf8.encode('name="bucketName"\r\n\r\nreceipt22')),
          isTrue,
        );
        expect(
          hasSub(
            body,
            utf8.encode(
              'name="objectName"\r\n\r\n200666560568414260delegate1794377591499.jpg',
            ),
          ),
          isTrue,
        );
        expect(hasSub(body, utf8.encode('name="ext8"\r\n\r\n2')), isTrue);
        // JPEG 魔数 FF D8 FF
        expect(hasSub(body, [0xff, 0xd8, 0xff]), isTrue);
        expect(find.textContaining('已上传到 OBS：receipt22'), findsOneWidget);
        c.dispose();
      },
    );

    testWidgets('PdfReader 点击页面中的图片后选中高亮并激活「上传 OBS」按钮', (tester) async {
      await tester.binding.setSurfaceSize(const Size(1000, 800));
      addTearDown(() => tester.binding.setSurfaceSize(null));

      PdfSelectedImage? triggered;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: PdfReader(
              bytes: pdfWithImage,
              name: 'reader.pdf',
              imageEngine: engine,
              onUploadImage: (context, sel) => triggered = sel,
            ),
          ),
        ),
      );

      for (var i = 0; i < 60; i++) {
        await tester.pump(const Duration(milliseconds: 80));
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 20)),
        );
        if (find.text('1 / 3 页').evaluate().isNotEmpty) break;
      }

      final viewer = tester.widget<PdfViewer>(find.byType(PdfViewer));
      final ctrl = viewer.controller!;
      expect(ctrl.isReady, isTrue);

      // 初始未选中图片，「上传 OBS」禁用。
      final btnBefore = tester.widget<FilledButton>(
        find.byKey(const ValueKey('pdf-upload-image-obs')),
      );
      expect(btnBefore.onPressed, isNull);

      // 确保第 1 页图片边界已预索引后，点击页面上图片的中心位置（归一化 x=0.4, y=0.4）。
      // 命中缓存后仅需一次 pump() 即可即时选中，无需等待 300ms 双击超时。
      for (var i = 0; i < 30; i++) {
        await tester.pump(const Duration(milliseconds: 50));
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 20)),
        );
      }
      final pageRect = ctrl.layout.pageLayouts[0];
      final targetDocOffset = Offset(
        pageRect.left + pageRect.width * .4,
        pageRect.top + pageRect.height * .4,
      );
      final globalPos = ctrl.documentToGlobal(targetDocOffset)!;
      await tester.tapAt(globalPos);
      await tester.pump();

      expect(find.text('已选第 1 页图片'), findsOneWidget);
      final btnAfter = tester.widget<FilledButton>(
        find.byKey(const ValueKey('pdf-upload-image-obs')),
      );
      expect(btnAfter.onPressed, isNotNull);

      await tester.tap(find.byKey(const ValueKey('pdf-upload-image-obs')));
      await tester.pump();
      expect(triggered, isNotNull);
      expect(triggered!.pageIndex, 0);
      expect(triggered!.object.bounds.left, closeTo(.2, .002));

      await tester.pumpWidget(const SizedBox());
      await tester.pumpAndSettle();
    });

    testWidgets('PdfReader 在图片区域拖拽超过阈值时不会误触发图片选中', (tester) async {
      await tester.binding.setSurfaceSize(const Size(1000, 800));
      addTearDown(() => tester.binding.setSurfaceSize(null));

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: PdfReader(
              bytes: pdfWithImage,
              name: 'reader.pdf',
              imageEngine: engine,
              onUploadImage: (context, sel) {},
            ),
          ),
        ),
      );

      for (var i = 0; i < 60; i++) {
        await tester.pump(const Duration(milliseconds: 80));
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 20)),
        );
        if (find.text('1 / 3 页').evaluate().isNotEmpty) break;
      }

      final viewer = tester.widget<PdfViewer>(find.byType(PdfViewer));
      final ctrl = viewer.controller!;
      expect(ctrl.isReady, isTrue);

      for (var i = 0; i < 20; i++) {
        await tester.pump(const Duration(milliseconds: 50));
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 20)),
        );
      }

      final pageRect = ctrl.layout.pageLayouts[0];
      final targetDocOffset = Offset(
        pageRect.left + pageRect.width * .4,
        pageRect.top + pageRect.height * .4,
      );
      final globalPos = ctrl.documentToGlobal(targetDocOffset)!;
      final gesture = await tester.startGesture(globalPos);
      await tester.pump(const Duration(milliseconds: 20));
      await gesture.moveBy(const Offset(40, 0));
      await tester.pump(const Duration(milliseconds: 20));
      await gesture.up();
      await tester.pump();

      expect(find.text('已选第 1 页图片'), findsNothing);
      final btnAfterDrag = tester.widget<FilledButton>(
        find.byKey(const ValueKey('pdf-upload-image-obs')),
      );
      expect(btnAfterDrag.onPressed, isNull);

      await tester.pumpWidget(const SizedBox());
      await tester.pumpAndSettle();
    });
  });
}
