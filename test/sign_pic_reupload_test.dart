import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:image/image.dart' as img;
import 'package:npl_maintenance/core/contracts.dart';
import 'package:npl_maintenance/core/maintenance_controller.dart';
import 'package:npl_maintenance/core/request_log_store.dart';
import 'package:npl_maintenance/core/sign_pic_reupload.dart';
import 'package:npl_maintenance/ui/maintenance_screen.dart';
import 'package:npl_maintenance/ui/reupload_screen.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  const settings = ConnectionSettings(
    baseUrl: 'http://example.invalid:8080/js/nplmgr',
    loginNo: 'test',
    channel: 'test',
  );

  Uint8List makeJpgBytes() {
    final image = img.Image(width: 24, height: 16);
    img.fill(image, color: img.ColorRgb8(37, 99, 235));
    return Uint8List.fromList(img.encodeJpg(image));
  }

  MaintenanceController makeController(
    http.Client Function() clientFactory, {
    ConnectionSettings customSettings = settings,
  }) {
    final logDir = Directory.systemTemp.createTempSync('npl_sign_reupload_');
    addTearDown(() {
      if (logDir.existsSync()) logDir.deleteSync(recursive: true);
    });
    return MaintenanceController(
      clientFactory: clientFactory,
      testToken: () => 'temporary-test-token',
      logStore: RequestLogStore(directoryProvider: () async => logDir),
    )..settings = customSettings;
  }

  Future<void> pumpUntil(
    WidgetTester tester,
    bool Function() condition, {
    int maxSteps = 50,
  }) async {
    for (var i = 0; i < maxSteps; i++) {
      if (condition()) return;
      await tester.pump(const Duration(milliseconds: 30));
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 10)),
      );
    }
    await tester.pump();
  }

  group('SignPicSaveRequest & OBS 定位', () {
    test('按 picContent 计算 MD5 并生成目标请求结构', () {
      final bytes = makeJpgBytes();
      final base64Str = base64Encode(bytes);
      final req = SignPicSaveRequest(
        crmId: ' CRM1001 ',
        picSeq: ' SEQ20261204 ',
        region: ' 14 ',
        picContent: base64Str,
      );
      req.validate();
      final json = req.toJson();
      expect(json['crmId'], 'CRM1001');
      expect(json['picSeq'], 'SEQ20261204');
      expect(json['region'], '14');
      final list = json['woSignList'] as List;
      expect(list, hasLength(1));
      final item = list.single as Map<String, dynamic>;
      expect(item['custType'], '3');
      expect(item['signType'], '1');
      expect(item['picContent'], base64Str);
      expect(item['picMD5'], computePicMd5(base64Str));
      expect(item['picMD5'], hasLength(32));

      final logJson = req.toLogJson();
      final logItem = (logJson['woSignList'] as List).single as Map;
      expect(logItem['picContent'], contains('base64 省略'));
      expect(logItem['picMD5'], item['picMD5']);
    });

    test('按地市拼 receipt+region 为桶名，picSeq.jpg 为文件名', () {
      final target = resolveSignPicObsTarget('14', 'PIC9988', settings);
      expect(target.bucketName, 'receipt14');
      expect(target.objectName, 'PIC9988.jpg');
      expect(target.ext8, '0');
      expect(target.bucketOverridden, isFalse);

      final withSuffix = resolveSignPicObsTarget('14', 'PIC9988.jpg', settings);
      expect(withSuffix.objectName, 'PIC9988.jpg');

      const overridden = ConnectionSettings(
        baseUrl: 'http://example.invalid/js/nplmgr/cmdjs00301',
        bucket: 'custom_bucket',
        loginNo: 'test',
        channel: 'test',
      );
      final custom = resolveSignPicObsTarget('', 'PIC9988', overridden);
      expect(custom.bucketName, 'custom_bucket');
      expect(custom.bucketOverridden, isTrue);
    });
  });

  group('MaintenanceController 补传链路', () {
    test('从 OBS 拉取图片字节并提交到 /agapi/pic/save', () async {
      final jpgBytes = makeJpgBytes();
      final expectedBase64 = base64Encode(jpgBytes);
      final expectedMd5 = computePicMd5(expectedBase64);

      Uri? obsUri;
      String? obsBody;
      Uri? saveUri;
      Map<String, dynamic>? saveJson;
      Map<String, String>? saveHeaders;

      final controller = makeController(
        () => MockClient((request) async {
          if (request.url.path.endsWith(MaintenanceController.obsEndpoint)) {
            obsUri = request.url;
            obsBody = request.body;
            return http.Response.bytes(
              jpgBytes,
              200,
              headers: {'content-type': 'image/jpeg'},
            );
          }
          if (request.url.path.endsWith(
            MaintenanceController.picSaveEndpoint,
          )) {
            saveUri = request.url;
            saveHeaders = request.headers;
            saveJson = jsonDecode(request.body) as Map<String, dynamic>;
            return http.Response(
              jsonEncode({'result': 0, 'desc': '保存成功'}),
              200,
              headers: {'content-type': 'application/json'},
            );
          }
          return http.Response('not found', 404);
        }),
      );
      addTearDown(controller.dispose);

      final downloaded = await controller.downloadObsImage(
        'receipt14',
        'SEQ001.jpg',
      );
      expect(downloaded, jpgBytes);
      expect(
        obsUri.toString(),
        'http://example.invalid:8080/js/nplmgr/test/un_look',
      );
      expect(obsBody, contains('bucketName=receipt14'));
      expect(obsBody, contains('objectName=SEQ001.jpg'));

      final result = await controller.saveSignPicture(
        SignPicSaveRequest(
          crmId: 'CRM888',
          picSeq: 'SEQ001',
          region: '14',
          picContent: base64Encode(downloaded),
        ),
      );
      expect(result.success, isTrue);
      expect(
        saveUri.toString(),
        'http://example.invalid:8080/js/nplmgr/cmdjs00301/agapi/pic/save',
      );
      expect(saveHeaders?['kkk'], 'temporary-test-token');
      expect(saveHeaders?['agAuthorization'], 'temporary-test-token');
      expect(saveJson?['crmId'], 'CRM888');
      expect(saveJson?['picSeq'], 'SEQ001');
      expect(saveJson?['region'], '14');
      final signItem = (saveJson?['woSignList'] as List).single as Map;
      expect(signItem['picContent'], expectedBase64);
      expect(signItem['picMD5'], expectedMd5);
      expect(signItem['custType'], '3');
      expect(signItem['signType'], '1');

      // 确认接口记录已写入且 picContent 已脱敏
      expect(controller.logs.first.label, '甩单签字图片补传');
      expect(controller.logs.first.requestBody, contains('base64 省略'));
    });
  });

  group('补传 Tab 与表单弹窗交互', () {
    testWidgets('切换到补传 Tab，弹出表单并从 OBS 加载后提交成功', (tester) async {
      await tester.binding.setSurfaceSize(const Size(1400, 900));
      addTearDown(() => tester.binding.setSurfaceSize(null));

      final jpgBytes = makeJpgBytes();
      final expectedMd5 = computePicMd5(base64Encode(jpgBytes));
      Map<String, dynamic>? submitted;

      final controller = makeController(
        () => MockClient((request) async {
          if (request.url.path.endsWith(MaintenanceController.obsEndpoint)) {
            return http.Response.bytes(
              jpgBytes,
              200,
              headers: {'content-type': 'image/jpeg'},
            );
          }
          if (request.url.path.endsWith(
            MaintenanceController.picSaveEndpoint,
          )) {
            submitted = jsonDecode(request.body) as Map<String, dynamic>;
            return http.Response(
              jsonEncode({'result': '0', 'desc': 'ok'}),
              200,
              headers: {'content-type': 'application/json'},
            );
          }
          return http.Response('not found', 404);
        }),
      );
      addTearDown(controller.dispose);

      await tester.pumpWidget(
        MaterialApp(home: MaintenanceScreen(controller: controller)),
      );
      await tester.pumpAndSettle();

      // 1. 点击「补传」Tab
      await tester.tap(find.byKey(const ValueKey('reupload-tab')));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('open-sign-pic-reupload-btn')), findsOneWidget);

      // 2. 点击「甩单签字图片补传」按钮弹出表单
      await tester.tap(find.byKey(const ValueKey('open-sign-pic-reupload-btn')));
      await tester.pumpAndSettle();

      // 3. 填写表单字段
      await tester.enterText(
        find.byKey(const ValueKey('sign-pic-crm-id')),
        'CRM2026',
      );
      await tester.enterText(
        find.byKey(const ValueKey('sign-pic-region')),
        '11',
      );
      await tester.enterText(
        find.byKey(const ValueKey('sign-pic-seq')),
        'PIC12345',
      );
      await tester.pump();

      // 4. 切换到「加载 OBS」并点击拉取
      await tester.tap(find.text('加载 OBS'));
      await tester.pumpAndSettle();
      expect(find.text('receipt11'), findsOneWidget);
      expect(find.text('PIC12345.jpg'), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('sign-pic-load-obs')));
      await pumpUntil(
        tester,
        () => find.text(expectedMd5).evaluate().isNotEmpty,
      );
      expect(find.text(expectedMd5), findsOneWidget);

      // 5. 先点击「预览请求体」，确认尚未发起推送并展示 JSON 预览
      await tester.tap(find.byKey(const ValueKey('sign-pic-preview-btn')));
      await tester.pumpAndSettle();
      expect(submitted, isNull);
      final previewText = tester
          .widget<SelectableText>(
            find.byKey(const ValueKey('sign-pic-json-preview')),
          )
          .data!;
      expect(previewText, contains('"crmId": "CRM2026"'));
      expect(previewText, contains('"picSeq": "PIC12345"'));
      expect(previewText, contains('"region": "11"'));
      expect(previewText, contains('"woSignList"'));
      expect(previewText, contains('"picMD5": "$expectedMd5"'));
      expect(previewText, contains('"custType": "3"'));
      expect(previewText, contains('"signType": "1"'));

      // 6. 点击「确认推送」正式提交
      await tester.tap(find.byKey(const ValueKey('sign-pic-submit')));
      await pumpUntil(
        tester,
        () => find.byKey(const ValueKey('sign-pic-submit')).evaluate().isEmpty,
      );
      await tester.pumpAndSettle();

      expect(submitted, isNotNull);
      expect(submitted?['crmId'], 'CRM2026');
      expect(submitted?['picSeq'], 'PIC12345');
      expect(submitted?['region'], '11');
      final item = (submitted?['woSignList'] as List).single as Map;
      expect(item['picMD5'], expectedMd5);
      expect(item['custType'], '3');
      expect(item['signType'], '1');

      // 弹窗已关闭且补传记录出现在列表中
      expect(find.byKey(const ValueKey('sign-pic-submit')), findsNothing);
      expect(find.textContaining('crmId: CRM2026'), findsOneWidget);
    });

    testWidgets('支持选择本地图片并计算 MD5 提交补传', (tester) async {
      await tester.binding.setSurfaceSize(const Size(1280, 860));
      addTearDown(() => tester.binding.setSurfaceSize(null));

      final jpgBytes = makeJpgBytes();
      final expectedMd5 = computePicMd5(base64Encode(jpgBytes));
      Map<String, dynamic>? submitted;

      final controller = makeController(
        () => MockClient((request) async {
          if (request.url.path.endsWith(
            MaintenanceController.picSaveEndpoint,
          )) {
            submitted = jsonDecode(request.body) as Map<String, dynamic>;
            return http.Response(jsonEncode({'result': 0}), 200);
          }
          return http.Response('not found', 404);
        }),
      );
      addTearDown(controller.dispose);

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ReuploadScreen(
              controller: controller,
              pickLocalImage: () async => (name: 'sign.jpg', bytes: jpgBytes),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const ValueKey('open-sign-pic-reupload-btn')));
      await tester.pumpAndSettle();

      await tester.enterText(
        find.byKey(const ValueKey('sign-pic-crm-id')),
        'CRM_LOCAL',
      );
      await tester.enterText(
        find.byKey(const ValueKey('sign-pic-region')),
        '12',
      );
      await tester.enterText(
        find.byKey(const ValueKey('sign-pic-seq')),
        'SEQ_LOCAL',
      );
      await tester.tap(find.byKey(const ValueKey('sign-pic-pick-local')));
      await tester.pumpAndSettle();

      expect(find.text('本地 · sign.jpg'), findsOneWidget);
      expect(find.text(expectedMd5), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('sign-pic-preview-btn')));
      await tester.pumpAndSettle();
      expect(submitted, isNull);
      expect(find.byKey(const ValueKey('sign-pic-json-preview')), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('sign-pic-submit')));
      await pumpUntil(
        tester,
        () => find.byKey(const ValueKey('sign-pic-submit')).evaluate().isEmpty,
      );
      await tester.pumpAndSettle();

      expect(submitted?['crmId'], 'CRM_LOCAL');
      expect((submitted?['woSignList'] as List).single['picMD5'], expectedMd5);
    });

    testWidgets('接口返回 HTTP 302 时在弹窗打印 Location 与响应详情', (tester) async {
      await tester.binding.setSurfaceSize(const Size(1280, 860));
      addTearDown(() => tester.binding.setSurfaceSize(null));

      final jpgBytes = makeJpgBytes();
      final controller = makeController(
        () => MockClient((request) async {
          if (request.url.path.endsWith(
            MaintenanceController.picSaveEndpoint,
          )) {
            return http.Response(
              '<html>Redirect to login</html>',
              302,
              headers: {'location': 'http://sso.example.invalid/login'},
            );
          }
          return http.Response('not found', 404);
        }),
      );
      addTearDown(controller.dispose);

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ReuploadScreen(
              controller: controller,
              pickLocalImage: () async => (name: 'sign.jpg', bytes: jpgBytes),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const ValueKey('open-sign-pic-reupload-btn')));
      await tester.pumpAndSettle();

      await tester.enterText(
        find.byKey(const ValueKey('sign-pic-crm-id')),
        'CRM_ERR',
      );
      await tester.enterText(
        find.byKey(const ValueKey('sign-pic-region')),
        '12',
      );
      await tester.enterText(
        find.byKey(const ValueKey('sign-pic-seq')),
        'SEQ_ERR',
      );
      await tester.tap(find.byKey(const ValueKey('sign-pic-pick-local')));
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const ValueKey('sign-pic-preview-btn')));
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const ValueKey('sign-pic-submit')));
      await pumpUntil(
        tester,
        () => find.byKey(const ValueKey('sign-pic-error-detail')).evaluate().isNotEmpty,
      );

      final errSummary = tester
          .widget<SelectableText>(find.byKey(const ValueKey('sign-pic-error')))
          .data!;
      final errDetail = tester
          .widget<SelectableText>(
            find.byKey(const ValueKey('sign-pic-error-detail')),
          )
          .data!;
      expect(errSummary, contains('HTTP 302'));
      expect(errSummary, contains('http://sso.example.invalid/login'));
      expect(errDetail, contains('Location: http://sso.example.invalid/login'));
      expect(errDetail, contains('Redirect to login'));
    });
  });
}
