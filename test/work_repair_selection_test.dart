import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:npl_maintenance/core/contracts.dart';
import 'package:npl_maintenance/core/maintenance_controller.dart';
import 'package:npl_maintenance/core/request_log_store.dart';
import 'package:npl_maintenance/main.dart';
import 'package:npl_maintenance/ui/maintenance_screen.dart';
import 'package:npl_maintenance/ui/pdf_editor/pdf_editor_screen.dart';

void main() {
  test('resolveRepairCasePair 按单据号大小判定新旧单据（大的为新、小的为旧）', () {
    expect(
      resolveRepairCasePair('20261203000105', '20261203000099'),
      (oldCaseNo: '20261203000099', newCaseNo: '20261203000105'),
    );
    expect(
      resolveRepairCasePair('20261203000099', '20261203000105'),
      (oldCaseNo: '20261203000099', newCaseNo: '20261203000105'),
    );
    // 不等长纯数字按数值大小比较，而非字典序。
    expect(
      resolveRepairCasePair('999', '1000'),
      (oldCaseNo: '999', newCaseNo: '1000'),
    );
    // 带字母前缀的单据号按自然序比较。
    expect(
      resolveRepairCasePair('JS202612030010', 'JS202612030009'),
      (oldCaseNo: 'JS202612030009', newCaseNo: 'JS202612030010'),
    );
  });

  group('工单查询双选送入图片修复', () {
    late Directory directory;
    setUp(() async {
      directory = await Directory.systemTemp.createTemp('npl-work-repair-');
    });
    tearDown(() => directory.delete(recursive: true));

    final settings = ConnectionSettings.multi(
      environments: const [
        Environment(name: '测试', baseUrl: 'https://server.invalid/npl'),
      ],
      loginNo: 'test',
      channel: 'test',
    );

    MaintenanceController buildController(http.Client client) =>
        MaintenanceController(
          clientFactory: () => client,
          testToken: () => 'temporary-test-token',
          logStore: RequestLogStore(directoryProvider: () async => directory),
        )..settings = settings;

    testWidgets('支持复选框与 Cmd/Ctrl 点击选两张单据，自动按 caseNo 区分新旧并送入修复页，同时已移除旧按钮', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(1440, 900);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      final requestedCaseNos = <String>[];
      final c = buildController(
        MockClient((request) async {
          if (request.url.path.endsWith('/api/wo/queryList')) {
            final body = jsonDecode(request.body) as Map;
            final caseNo = '${body['caseNo'] ?? ''}';
            if (caseNo.isNotEmpty) requestedCaseNos.add(caseNo);
            return http.Response.bytes(
              utf8.encode(
                jsonEncode({'resultCode': '500', 'resultDesc': '测试拦截'}),
              ),
              200,
            );
          }
          return http.Response.bytes(
            utf8.encode(jsonEncode({'resultCode': '0', 'data': []})),
            200,
          );
        }),
      );
      addTearDown(c.dispose);

      c.works = [
        {
          'caseNo': '20261203000102',
          'opName': '补换卡业务',
          'regionName': '南京',
          'sysAccept': '200001',
          'opTime': '2026-12-03 10:00:00',
          'stsDesc': '正常',
        },
        {
          'caseNo': '20261203000108',
          'opName': '补换卡业务（新）',
          'regionName': '南京',
          'sysAccept': '200002',
          'opTime': '2026-12-03 11:00:00',
          'stsDesc': '正常',
        },
        {
          'caseNo': '20261203000101',
          'opName': '早期单据',
          'regionName': '南京',
          'sysAccept': '200000',
          'opTime': '2026-12-03 09:00:00',
          'stsDesc': '正常',
        },
      ];
      c.work = c.works.first;

      await tester.pumpWidget(MaintenanceApp(controller: c));
      await tester.pumpAndSettle();

      // 老的工单详情区顶部「送入图片修复」按钮已移除。
      expect(find.text('送入图片修复'), findsNothing);
      expect(find.text('复制单据号'), findsOneWidget);

      // 1. 通过复选框选中较大的单据号 20261203000108。
      await tester.tap(
        find.byKey(const ValueKey('work-repair-check-20261203000108')),
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('work-repair-bar')), findsOneWidget);
      expect(find.textContaining('已选 1/2 个单据'), findsOneWidget);

      // 2. 通过按住 Cmd (Meta) 点击卡片选中较小的单据号 20261203000102。
      await tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
      await tester.tap(find.text('20261203000102').first);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
      await tester.pumpAndSettle();

      // 验证自动按大小判定：大的为新单据、小的为旧单据。
      expect(find.text('旧：20261203000102'), findsOneWidget);
      expect(find.text('新：20261203000108'), findsOneWidget);
      expect(find.text('新单据'), findsOneWidget);
      expect(find.text('旧单据'), findsOneWidget);
      expect(find.byKey(const ValueKey('work-send-to-repair')), findsOneWidget);

      // 3. 已满 2 个再勾第 3 个，给出提示且保持原 2 个不变。
      await tester.tap(
        find.byKey(const ValueKey('work-repair-check-20261203000101')),
      );
      await tester.pumpAndSettle();
      expect(find.text('单据图片修复最多选择 2 个单据，请先取消一个'), findsOneWidget);
      expect(find.text('旧：20261203000102'), findsOneWidget);
      expect(find.text('新：20261203000108'), findsOneWidget);

      // 4. 点击「送入图片修复」切换到修复页，并自动填入旧/新单据号并发起加载。
      await tester.tap(find.byKey(const ValueKey('work-send-to-repair')));
      await tester.pump();
      final editorState = tester.state<PdfEditorScreenState>(
        find.byType(PdfEditorScreen),
      );
      for (var i = 0; i < 40; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 20)),
        );
        await tester.pump();
        if (requestedCaseNos.isNotEmpty && !editorState.loading) break;
      }
      await tester.pumpAndSettle();

      expect(editorState.oldNo.text, '20261203000102');
      expect(editorState.newNo.text, '20261203000108');
      // 加载顺序先请求目标（新）单据号 20261203000108。
      expect(requestedCaseNos, contains('20261203000108'));
    });

    testWidgets('单条工单结果不显示多选复选框', (tester) async {
      tester.view.physicalSize = const Size(1440, 900);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      final c = buildController(MockClient((_) async => http.Response('{}', 200)));
      addTearDown(c.dispose);
      c.works = [
        {'caseNo': '20261203000102', 'opName': '单条工单', 'stsDesc': '正常'},
      ];
      c.work = c.works.first;

      await tester.pumpWidget(MaintenanceApp(controller: c));
      await tester.pumpAndSettle();

      expect(find.text('v1.6.2'), findsNothing);
      expect(
        find.byKey(const ValueKey('work-repair-check-20261203000102')),
        findsNothing,
      );
      expect(find.byKey(const ValueKey('work-repair-bar')), findsNothing);
    });
  });
}
