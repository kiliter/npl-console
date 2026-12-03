import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:npl_maintenance/core/contracts.dart';
import 'package:npl_maintenance/core/maintenance_controller.dart';
import 'package:npl_maintenance/core/request_log_store.dart';
import 'package:npl_maintenance/ui/log_files_sheet.dart';

void main() {
  final settings = ConnectionSettings.multi(
    environments: const [
      Environment(
        name: '测试',
        baseUrl: 'https://server.invalid/npl',
        webBaseUrl: 'https://web.invalid/nplweb',
      ),
    ],
    loginNo: 'test',
    channel: 'test',
  );

  http.Response jsonResponse(Object body, [int status = 200]) =>
      http.Response.bytes(utf8.encode(jsonEncode(body)), status);

  late Directory directory;
  setUp(() async {
    directory = await Directory.systemTemp.createTemp('npl-log-sheet-');
  });
  tearDown(() => directory.delete(recursive: true));

  MaintenanceController buildController(http.Client client) =>
      MaintenanceController(
        clientFactory: () => client,
        testToken: () => 'temporary-test-token',
        logStore: RequestLogStore(directoryProvider: () async => directory),
      )..settings = settings;

  Widget wrap(Widget child, {Size size = const Size(980, 720)}) => MaterialApp(
    home: MediaQuery(
      data: MediaQueryData(size: size),
      child: Scaffold(
        body: SizedBox(width: size.width, height: size.height, child: child),
      ),
    ),
  );

  /// 等待包含真实文件日志写入与后台 isolate 解码的加载态结束。
  Future<void> waitLoaded(WidgetTester tester) async {
    for (var i = 0; i < 40; i++) {
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 20)),
      );
      await tester.pump();
      if (find.byType(CircularProgressIndicator).evaluate().isEmpty) break;
    }
    await tester.pumpAndSettle();
  }

  testWidgets('大量日志文件采用虚拟化表格渲染，不一次性构建全部行', (tester) async {
    tester.view.physicalSize = const Size(980, 720);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final c = buildController(
      MockClient((request) async {
        final center = request.url.queryParameters['centerflag'] ?? 'N';
        List<Map<String, Object>> makeEntries(String prefix) => List.generate(
          1000,
          (i) => {
            'path': '$prefix-${i.toString().padLeft(4, '0')}.log',
            'type': 'FILE',
            'size': 2048 + i,
            'lastModified':
                '2026-10-15 ${(i ~/ 60 % 24).toString().padLeft(2, '0')}:${(i % 60).toString().padLeft(2, '0')}:00',
            'fileKey': '$prefix-$i',
          },
        );
        return jsonResponse({
          'resultCode': '0',
          'resultDesc': 'SUCCESS',
          'instances': [
            {
              'instance': center == 'N' ? '10.0.0.1:8080' : '10.0.1.1:8080',
              'pod': center == 'N' ? 'npl-srv-n0' : 'npl-srv-y0',
              'status': 'OK',
              'entries': makeEntries(center == 'N' ? 'app-n' : 'app-y'),
            },
          ],
        });
      }),
    );
    addTearDown(c.dispose);

    await tester.pumpWidget(wrap(LogFilesSheet(controller: c)));
    await waitLoaded(tester);

    expect(find.byKey(const ValueKey('log-files-table-list')), findsOneWidget);
    expect(find.text('共 2000 项'), findsOneWidget);
    // 虚拟化生效：只渲染视口及缓冲区域内的少量行，远小于 2000 条。
    final builtDownloadIcons = tester
        .widgetList(find.byIcon(Icons.download_outlined))
        .length;
    expect(builtDownloadIcons, greaterThan(0));
    expect(builtDownloadIcons, lessThan(60));

    // 滚动到列表末尾依然正常渲染。
    final listFinder = find.byKey(const ValueKey('log-files-table-list'));
    final listView = tester.widget<ListView>(listFinder);
    listView.controller!.jumpTo(listView.controller!.position.maxScrollExtent);
    await tester.pump();
    expect(find.text('app-n-0000.log'), findsOneWidget);
  });

  testWidgets('支持双中心标识、中心/副本筛选、文件名搜索、列排序、目录进入与异常副本提示', (tester) async {
    tester.view.physicalSize = const Size(980, 720);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final calls = <String>[];
    final c = buildController(
      MockClient((request) async {
        final center = request.url.queryParameters['centerflag'];
        final dir = (jsonDecode(request.body) as Map)['dir'] as String;
        calls.add('$center:$dir');
        if (dir == 'archive') {
          return jsonResponse({
            'resultCode': '0',
            'resultDesc': 'SUCCESS',
            'instances': center == 'N'
                ? [
                    {
                      'instance': '10.0.0.1:8080',
                      'pod': 'npl-srv-0',
                      'status': 'OK',
                      'entries': [
                        {
                          'path': 'archive/old.log.gz',
                          'type': 'FILE',
                          'size': 512,
                          'lastModified': '2026-10-01 08:00:00',
                          'fileKey': 'k-old',
                        },
                      ],
                    },
                  ]
                : [],
          });
        }
        if (center == 'N') {
          return jsonResponse({
            'resultCode': '0',
            'resultDesc': 'SUCCESS',
            'instances': [
              {
                'instance': '10.0.0.1:8080',
                'pod': 'npl-srv-0',
                'status': 'OK',
                'entries': [
                  {
                    'path': 'archive',
                    'type': 'DIR',
                    'size': 0,
                    'lastModified': '2026-10-14 09:00:00',
                    'fileKey': '',
                  },
                  {
                    'path': 'small.log',
                    'type': 'FILE',
                    'size': 100,
                    'lastModified': '2026-10-15 10:00:00',
                    'fileKey': 'k1',
                  },
                ],
              },
            ],
          });
        }
        return jsonResponse({
          'resultCode': '0',
          'resultDesc': 'SUCCESS',
          'instances': [
            {
              'instance': '10.0.1.2:8080',
              'pod': 'npl-srv-1',
              'status': 'OK',
              'entries': [
                {
                  'path': 'huge.log',
                  'type': 'FILE',
                  'size': 5 * 1024 * 1024,
                  'lastModified': '2026-10-15 12:00:00',
                  'fileKey': 'k2',
                },
              ],
            },
            {
              'instance': '10.0.1.3:8080',
              'pod': 'npl-srv-2',
              'status': 'TIMEOUT',
              'message': '副本响应超时',
            },
          ],
        });
      }),
    );
    addTearDown(c.dispose);

    await tester.pumpWidget(wrap(LogFilesSheet(controller: c)));
    await waitLoaded(tester);

    // 异常副本带中心标签显示在告警横幅，表格共 3 项，且显示「中心 N / 中心 Y」。
    expect(find.textContaining('中心 Y · npl-srv-2'), findsOneWidget);
    expect(find.textContaining('副本响应超时'), findsOneWidget);
    expect(find.text('共 3 项'), findsOneWidget);
    expect(find.text('中心 N'), findsWidgets);
    expect(find.text('中心 Y'), findsWidgets);

    // 目录始终排在文件之前；默认按修改时间降序，huge.log (12:00) 在 small.log (10:00) 前。
    final dirY = tester.getTopLeft(find.text('archive')).dy;
    final hugeY = tester.getTopLeft(find.text('huge.log')).dy;
    final smallY = tester.getTopLeft(find.text('small.log')).dy;
    expect(dirY, lessThan(hugeY));
    expect(hugeY, lessThan(smallY));

    // 按名称点击排序后默认升序：huge.log 在 small.log 之前；再点一次降序：small.log 在前。
    await tester.tap(find.text('名称'));
    await tester.pumpAndSettle();
    expect(
      tester.getTopLeft(find.text('huge.log')).dy,
      lessThan(tester.getTopLeft(find.text('small.log')).dy),
    );
    await tester.tap(find.text('名称'));
    await tester.pumpAndSettle();
    expect(
      tester.getTopLeft(find.text('small.log')).dy,
      lessThan(tester.getTopLeft(find.text('huge.log')).dy),
    );

    // 搜索文件名过滤。
    await tester.enterText(
      find.byKey(const ValueKey('log-search-input')),
      'huge',
    );
    await tester.pumpAndSettle();
    expect(find.text('匹配 1 / 3 项'), findsOneWidget);
    expect(find.text('huge.log'), findsOneWidget);
    expect(find.text('small.log'), findsNothing);

    // 搜索无结果时可一键清除筛选。
    await tester.enterText(
      find.byKey(const ValueKey('log-search-input')),
      'not-exist',
    );
    await tester.pumpAndSettle();
    expect(find.text('没有匹配的文件'), findsOneWidget);
    await tester.tap(find.text('清除筛选'));
    await tester.pumpAndSettle();
    expect(find.text('共 3 项'), findsOneWidget);

    // 按「仅中心 Y」下拉筛选。
    await tester.tap(find.byKey(const ValueKey('log-instance-filter')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('仅中心 Y（1 个副本 · 1 项）').last);
    await tester.pumpAndSettle();
    expect(find.text('匹配 1 / 3 项'), findsOneWidget);
    expect(find.text('huge.log'), findsOneWidget);
    expect(find.text('small.log'), findsNothing);

    // 切回全部副本。
    await tester.tap(find.byKey(const ValueKey('log-instance-filter')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('全部副本（2 个正常 · 3 项）').last);
    await tester.pumpAndSettle();
    expect(find.text('共 3 项'), findsOneWidget);

    // 点击目录行进入子目录。
    await tester.tap(find.text('archive'));
    await waitLoaded(tester);
    expect(calls, containsAll(['N:archive', 'Y:archive']));
    expect(find.text('old.log.gz'), findsOneWidget);

    // 点击面包屑返回根目录。
    await tester.tap(find.text('logs'));
    await waitLoaded(tester);
    expect(calls.where((item) => item == 'N:').length, 2);
    expect(calls.where((item) => item == 'Y:').length, 2);
  });

  testWidgets('窄屏（移动端宽度）下表格横向可滚动且无布局溢出', (tester) async {
    tester.view.physicalSize = const Size(390, 760);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final c = buildController(
      MockClient(
        (request) async => jsonResponse({
          'resultCode': '0',
          'resultDesc': 'SUCCESS',
          'instances': request.url.queryParameters['centerflag'] == 'N'
              ? [
                  {
                    'instance': '10.0.0.1:8080',
                    'pod': 'npl-srv-0',
                    'status': 'OK',
                    'entries': [
                      {
                        'path': 'application.log',
                        'type': 'FILE',
                        'size': 4096,
                        'lastModified': '2026-10-15 10:00:00',
                        'fileKey': 'k1',
                      },
                    ],
                  },
                ]
              : [],
        }),
      ),
    );
    addTearDown(c.dispose);

    await tester.pumpWidget(
      wrap(LogFilesSheet(controller: c), size: const Size(390, 760)),
    );
    await waitLoaded(tester);

    expect(tester.takeException(), isNull);
    expect(find.text('application.log'), findsOneWidget);
  });

  testWidgets('支持复选框多选、表头三态全选并按双中心透传 centerflag 批量下载已选文件', (tester) async {
    tester.view.physicalSize = const Size(980, 720);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final saveRoot = Directory('${directory.path}/selected')..createSync();
    final downloadCenters = <String>[];
    final fileContents = <String, String>{
      'N|10.0.0.1:8080|a.log': 'alpha-from-N',
      'Y|10.0.0.1:8080|b.log': 'beta-from-Y',
    };
    final c = buildController(
      MockClient((request) async {
        final center = request.url.queryParameters['centerflag'] ?? '';
        if (request.url.path.endsWith('/log-file/list')) {
          return jsonResponse({
            'resultCode': '0',
            'resultDesc': 'SUCCESS',
            'instances': center == 'N'
                ? [
                    {
                      'instance': '10.0.0.1:8080',
                      'pod': 'npl-srv-0',
                      'status': 'OK',
                      'entries': [
                        {
                          'path': 'subdir',
                          'type': 'DIR',
                          'size': 0,
                          'lastModified': '2026-10-15 08:00:00',
                          'fileKey': '',
                        },
                        {
                          'path': 'a.log',
                          'type': 'FILE',
                          'size': 12,
                          'lastModified': '2026-10-15 10:00:00',
                          'fileKey': 'ka',
                        },
                      ],
                    },
                  ]
                : [
                    // 故意与中心 N 使用相同内网 IP 和 Pod 名，验证双中心完全隔离不冲突。
                    {
                      'instance': '10.0.0.1:8080',
                      'pod': 'npl-srv-0',
                      'status': 'OK',
                      'entries': [
                        {
                          'path': 'b.log',
                          'type': 'FILE',
                          'size': 11,
                          'lastModified': '2026-10-15 11:00:00',
                          'fileKey': 'kb',
                        },
                      ],
                    },
                  ],
          });
        }
        final inst = request.url.queryParameters['instance']!;
        final path = request.url.queryParameters['path']!;
        downloadCenters.add('$center:$path');
        final content = utf8.encode(fileContents['$center|$inst|$path']!);
        return http.Response.bytes(
          content,
          200,
          headers: {
            'content-type': 'application/octet-stream',
            'x-file-size': '${content.length}',
            'x-chunk-offset': '0',
            'x-file-key': 'k',
            'x-file-name': Uri.encodeQueryComponent(path),
          },
        );
      }),
    );
    addTearDown(c.dispose);

    await tester.pumpWidget(
      wrap(LogFilesSheet(controller: c, folderPicker: () async => saveRoot)),
    );
    await waitLoaded(tester);

    // 初始未选中：无选中操作条，表头全选为 false。
    expect(find.byKey(const ValueKey('log-selection-bar')), findsNothing);
    Checkbox selectAll() =>
        tester.widget<Checkbox>(find.byKey(const ValueKey('log-select-all')));
    expect(selectAll().value, isFalse);

    // 点击文件行选中单个文件 -> 表头进入半选态 (null)，出现选中操作条。
    await tester.tap(find.text('a.log'));
    await tester.pumpAndSettle();
    expect(selectAll().value, isNull);
    expect(find.byKey(const ValueKey('log-selection-bar')), findsOneWidget);
    expect(find.text('已选 1 个文件 · 合计 12 B'), findsOneWidget);

    // 点击表头全选 -> 全部 2 个文件选中（跳过目录 subdir），表头为 true。
    await tester.tap(find.byKey(const ValueKey('log-select-all')));
    await tester.pumpAndSettle();
    expect(selectAll().value, isTrue);
    expect(find.text('已选 2 个文件 · 合计 23 B'), findsOneWidget);

    // 点击「下载已选」执行批量下载并按「中心N_Pod / 中心Y_Pod」分目录落盘。
    await tester.tap(find.byKey(const ValueKey('log-download-selected')));
    for (var i = 0; i < 40; i++) {
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 20)),
      );
      await tester.pump();
      if (find.byKey(const ValueKey('log-selection-bar')).evaluate().isEmpty) {
        break;
      }
    }
    await tester.pumpAndSettle();

    expect(downloadCenters, ['N:a.log', 'Y:b.log']);
    expect(find.byKey(const ValueKey('log-selection-bar')), findsNothing);
    expect(c.message, contains('成功 2 个'));
    final dirs = saveRoot.listSync().whereType<Directory>().toList();
    expect(dirs.length, 1);
    final batchDir = dirs.single;
    expect(
      File('${batchDir.path}/中心N_npl-srv-0/a.log').readAsStringSync(),
      'alpha-from-N',
    );
    expect(
      File('${batchDir.path}/中心Y_npl-srv-0/b.log').readAsStringSync(),
      'beta-from-Y',
    );
  });

  test('parseLogFilterTime 正确解析日期、时分、时分秒并校验非法日期', () {
    expect(
      parseLogFilterTime('2026-10-15', isEnd: false),
      DateTime(2026, 10, 15, 0, 0, 0),
    );
    expect(
      parseLogFilterTime('2026-10-15', isEnd: true),
      DateTime(2026, 10, 15, 23, 59, 59, 999),
    );
    expect(
      parseLogFilterTime('2026/10/15 14:30', isEnd: true),
      DateTime(2026, 10, 15, 14, 30, 59, 999),
    );
    expect(
      parseLogFilterTime('2026-10-15 14:30:25', isEnd: false),
      DateTime(2026, 10, 15, 14, 30, 25),
    );
    expect(parseLogFilterTime('', isEnd: false), isNull);
    expect(
      () => parseLogFilterTime('2026-02-30', isEnd: false),
      throwsFormatException,
    );
    expect(
      () => parseLogFilterTime('not-a-date', isEnd: false),
      throwsFormatException,
    );
  });

  testWidgets('支持按修改时间区间过滤并校验起止顺序，可一键清除', (tester) async {
    tester.view.physicalSize = const Size(980, 720);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final c = buildController(
      MockClient((request) async {
        final center = request.url.queryParameters['centerflag'];
        return jsonResponse({
          'resultCode': '0',
          'resultDesc': 'SUCCESS',
          'instances': center == 'N'
              ? [
                  {
                    'instance': '10.0.0.1:8080',
                    'pod': 'npl-srv-0',
                    'status': 'OK',
                    'entries': [
                      {
                        'path': 'early.log',
                        'type': 'FILE',
                        'size': 100,
                        'lastModified': '2026-10-15 08:15:00',
                        'fileKey': 'k1',
                      },
                      {
                        'path': 'target.log',
                        'type': 'FILE',
                        'size': 200,
                        'lastModified': '2026-10-15 10:30:45',
                        'fileKey': 'k2',
                      },
                      {
                        'path': 'late.log',
                        'type': 'FILE',
                        'size': 300,
                        'lastModified': '2026-10-15 16:00:00',
                        'fileKey': 'k3',
                      },
                    ],
                  },
                ]
              : [],
        });
      }),
    );
    addTearDown(c.dispose);

    await tester.pumpWidget(wrap(LogFilesSheet(controller: c)));
    await waitLoaded(tester);
    expect(find.text('共 3 项'), findsOneWidget);

    // 打开修改时间弹窗，输入开始晚于结束应给出错误提示。
    await tester.tap(find.byKey(const ValueKey('log-time-filter')));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const ValueKey('log-time-start')),
      '2026-10-15 12:00',
    );
    await tester.enterText(
      find.byKey(const ValueKey('log-time-end')),
      '2026-10-15 10:00',
    );
    await tester.tap(find.byKey(const ValueKey('log-time-apply')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('log-time-error')), findsOneWidget);
    expect(find.text('开始时间不能晚于结束时间'), findsOneWidget);

    // 输入合法区间 09:00 ~ 10:30（结束到分钟应包含 10:30:45）。
    await tester.enterText(
      find.byKey(const ValueKey('log-time-start')),
      '2026-10-15 09:00',
    );
    await tester.enterText(
      find.byKey(const ValueKey('log-time-end')),
      '2026-10-15 10:30',
    );
    await tester.tap(find.byKey(const ValueKey('log-time-apply')));
    await tester.pumpAndSettle();

    expect(find.text('匹配 1 / 3 项'), findsOneWidget);
    expect(find.text('target.log'), findsOneWidget);
    expect(find.text('early.log'), findsNothing);
    expect(find.text('late.log'), findsNothing);
    expect(find.text('10-15 09:00 ~ 10:30'), findsOneWidget);

    // 点击清除按钮恢复全部 3 项。
    await tester.tap(find.byKey(const ValueKey('log-time-clear')));
    await tester.pumpAndSettle();
    expect(find.text('共 3 项'), findsOneWidget);
    expect(find.text('early.log'), findsOneWidget);
    expect(find.text('late.log'), findsOneWidget);
  });

  testWidgets('支持表格展示 Pod IP 并按 Pod IP 实时过滤与清除', (tester) async {
    tester.view.physicalSize = const Size(980, 720);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final c = buildController(
      MockClient((request) async {
        final center = request.url.queryParameters['centerflag'];
        return jsonResponse({
          'resultCode': '0',
          'resultDesc': 'SUCCESS',
          'instances': center == 'N'
              ? [
                  {
                    'instance': '10.128.1.10:8080',
                    'pod': 'npl-srv-n0',
                    'status': 'OK',
                    'entries': [
                      {
                        'path': 'node-a.log',
                        'type': 'FILE',
                        'size': 100,
                        'lastModified': '2026-10-15 10:00:00',
                        'fileKey': 'k1',
                      },
                    ],
                  },
                ]
              : [
                  {
                    'instance': '10.128.2.25:8080',
                    'pod': 'npl-srv-y0',
                    'status': 'OK',
                    'entries': [
                      {
                        'path': 'node-b.log',
                        'type': 'FILE',
                        'size': 200,
                        'lastModified': '2026-10-15 11:00:00',
                        'fileKey': 'k2',
                      },
                    ],
                  },
                ],
        });
      }),
    );
    addTearDown(c.dispose);

    await tester.pumpWidget(wrap(LogFilesSheet(controller: c)));
    await waitLoaded(tester);

    // 表格直接展示两个副本的 Pod IP。
    expect(find.text('Pod IP'), findsOneWidget);
    expect(find.text('10.128.1.10'), findsOneWidget);
    expect(find.text('10.128.2.25'), findsOneWidget);

    // 输入 Pod IP 片段实时过滤。
    await tester.enterText(
      find.byKey(const ValueKey('log-ip-input')),
      '10.128.2.25',
    );
    await tester.pumpAndSettle();
    expect(find.text('匹配 1 / 2 项'), findsOneWidget);
    expect(find.text('node-b.log'), findsOneWidget);
    expect(find.text('node-a.log'), findsNothing);

    // 点击 Pod IP 清空按钮恢复全部。
    await tester.tap(find.byKey(const ValueKey('log-ip-clear')));
    await tester.pumpAndSettle();
    expect(find.text('共 2 项'), findsOneWidget);
    expect(find.text('node-a.log'), findsOneWidget);
    expect(find.text('node-b.log'), findsOneWidget);
  });
}
