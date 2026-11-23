import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_model.dart';
import 'package:polyloquy/agency_objectives.dart';
import 'package:polyloquy/agency_search.dart';

const _roomOne = '00000000-0000-4000-8000-000000000101';
const _roomTwo = '00000000-0000-4000-8000-000000000102';
const _threadOne = '00000000-0000-4000-8000-000000000201';
const _threadTwo = '00000000-0000-4000-8000-000000000202';
const _agentOne = '00000000-0000-4000-8000-000000000301';
const _runOne = '00000000-0000-4000-8000-000000000401';
const _messageOne = '00000000-0000-4000-8000-000000000501';
const _objectiveOne = '00000000-0000-4000-8000-000000000601';
const _objectiveTwo = '00000000-0000-4000-8000-000000000602';

class _Headers implements HttpHeaders {
  final Map<String, List<String>> _values = {};
  ContentType? _contentType;

  @override
  ContentType? get contentType => _contentType;

  @override
  set contentType(ContentType? value) {
    _contentType = value;
    if (value == null) {
      _values.remove('content-type');
    } else {
      _values['content-type'] = [value.toString()];
    }
  }

  @override
  List<String>? operator [](String name) => _values[name.toLowerCase()];

  @override
  void add(String name, Object value, {bool preserveHeaderCase = false}) {
    final key = name.toLowerCase();
    _values.putIfAbsent(key, () => []).add('$value');
    if (key == 'content-type') {
      _contentType = ContentType.parse('$value');
    }
  }

  @override
  void set(String name, Object value, {bool preserveHeaderCase = false}) {
    final key = name.toLowerCase();
    _values[key] = ['$value'];
    if (key == 'content-type') {
      _contentType = ContentType.parse('$value');
    }
  }

  @override
  void remove(String name, Object value) {
    final list = _values[name.toLowerCase()];
    list?.remove('$value');
  }

  @override
  void removeAll(String name) => _values.remove(name.toLowerCase());

  @override
  void clear() {
    _values.clear();
    _contentType = null;
  }

  @override
  void forEach(void Function(String name, List<String> values) action) {
    _values.forEach(action);
  }

  @override
  String? value(String name) {
    final list = _values[name.toLowerCase()];
    if (list == null || list.isEmpty) return null;
    if (list.length > 1) {
      throw HttpException('More than one value for header $name');
    }
    return list.first;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Response extends Stream<List<int>> implements HttpClientResponse {
  @override
  final int statusCode;
  @override
  String get reasonPhrase => 'OK';
  @override
  final HttpHeaders headers;
  final Stream<List<int>> _stream;

  _Response(
    this.statusCode,
    this.headers,
    this._stream,
  );

  @override
  int get contentLength => -1;

  @override
  HttpClientResponseCompressionState get compressionState =>
      HttpClientResponseCompressionState.notCompressed;

  @override
  bool get isRedirect => false;

  @override
  bool get persistentConnection => true;

  @override
  List<RedirectInfo> get redirects => const [];

  @override
  List<Cookie> get cookies => const [];

  @override
  X509Certificate? get certificate => null;

  @override
  HttpConnectionInfo? get connectionInfo => null;

  @override
  StreamSubscription<List<int>> listen(
    void Function(List<int> event)? onData, {
    Function? onError,
    void Function()? onDone,
    bool? cancelOnError,
  }) => _stream.listen(
    onData,
    onError: onError,
    onDone: onDone,
    cancelOnError: cancelOnError,
  );

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Request implements HttpClientRequest {
  @override
  final String method;
  @override
  final Uri uri;
  @override
  final HttpHeaders headers = _Headers();
  final _ScriptedTransport _transport;
  final BytesBuilder _body = BytesBuilder();
  final Completer<HttpClientResponse> _done = Completer<HttpClientResponse>();
  bool _closed = false;
  bool _aborted = false;
  void Function()? onAbort;

  @override
  int contentLength = -1;
  @override
  bool followRedirects = true;
  @override
  int maxRedirects = 5;
  @override
  bool persistentConnection = true;
  @override
  bool bufferOutput = true;
  @override
  Encoding encoding = utf8;

  _Request(this.method, this.uri, this._transport);

  @override
  void add(List<int> data) => _body.add(data);

  @override
  void write(Object? object) {
    if (object != null) add(encoding.encode('$object'));
  }

  @override
  Future<HttpClientResponse> close() {
    if (!_closed) {
      _closed = true;
      _transport._dispatch(this);
    }
    return _done.future;
  }

  @override
  Future<HttpClientResponse> get done => _done.future;

  @override
  void abort([Object? exception, StackTrace? stackTrace]) {
    _aborted = true;
    onAbort?.call();
    if (!_done.isCompleted) {
      _done.completeError(
        exception ?? const HttpException('Request aborted'),
        stackTrace,
      );
    }
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Client implements HttpClient {
  final _ScriptedTransport _transport;
  @override
  Duration? connectionTimeout;
  @override
  Duration idleTimeout = const Duration(seconds: 15);
  @override
  bool autoUncompress = true;

  _Client(this._transport);

  @override
  Future<HttpClientRequest> openUrl(String method, Uri url) async {
    return _Request(method.toUpperCase(), url, _transport);
  }

  @override
  Future<HttpClientRequest> getUrl(Uri url) => openUrl('GET', url);

  @override
  Future<HttpClientRequest> postUrl(Uri url) => openUrl('POST', url);

  @override
  Future<HttpClientRequest> patchUrl(Uri url) => openUrl('PATCH', url);

  @override
  Future<HttpClientRequest> deleteUrl(Uri url) => openUrl('DELETE', url);

  @override
  void close({bool force = false}) {
    if (force) _transport.closeStreams();
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _TestHttpOverrides extends HttpOverrides {
  final _ScriptedTransport transport;

  _TestHttpOverrides(this.transport);

  @override
  HttpClient createHttpClient(SecurityContext? context) => _Client(transport);
}

class _ScriptedTransport {
  final List<({String method, String path, Uri uri, Map<String, dynamic>? body})>
  calls = [];
  final List<StreamController<List<int>>> _sseControllers = [];
  final List<Json> objectives = [];
  Future<Json> Function(Uri uri)? onSearch;
  Future<Json> Function(String roomId, String objectiveId)? onObjectiveDetail;

  void closeStreams() {
    for (final controller in _sseControllers) {
      if (!controller.isClosed) {
        unawaited(controller.close());
      }
    }
    _sseControllers.clear();
  }

  void _sendJson(_Request request, int statusCode, Object payload) {
    if (request._aborted || request._done.isCompleted) return;
    final headers = _Headers()..contentType = ContentType.json;
    final bytes = utf8.encode(jsonEncode(payload));
    request._done.complete(
      _Response(statusCode, headers, Stream<List<int>>.value(bytes)),
    );
  }

  Future<void> _dispatch(_Request request) async {
    final uri = request.uri;
    final path = uri.path;
    final raw = utf8.decode(request._body.toBytes());
    final body = raw.isEmpty ? null : jsonDecode(raw) as Map<String, dynamic>;
    calls.add((method: request.method, path: path, uri: uri, body: body));

    if (path == '/api/events') {
      final headers = _Headers()
        ..contentType = ContentType('text', 'event-stream');
      final controller = StreamController<List<int>>();
      _sseControllers.add(controller);
      request.onAbort = () {
        if (!controller.isClosed) unawaited(controller.close());
      };
      controller.add(utf8.encode(': quiet connection\n\n'));
      if (!request._done.isCompleted) {
        request._done.complete(_Response(200, headers, controller.stream));
      }
      return;
    }

    if (path == '/api/state') {
      final room = uri.queryParameters['roomId'] ?? _roomOne;
      _sendJson(request, 200, _snapshotFor(room));
      return;
    }

    final searchMatch = RegExp(
      r'^/api/rooms/([^/]+)/search$',
    ).firstMatch(path);
    if (searchMatch != null && request.method == 'GET') {
      final room = searchMatch.group(1)!;
      if (onSearch != null) {
        final result = await onSearch!(uri);
        _sendJson(request, 200, result);
        return;
      }
      _sendJson(request, 200, {
        'roomId': room,
        'query': uri.queryParameters['q'] ?? '',
        'scope': uri.queryParameters['scope'] ?? 'all',
        'hits': const [],
        'hasMore': false,
        'nextCursor': null,
      });
      return;
    }

    final detailMatch = RegExp(
      r'^/api/rooms/([^/]+)/objectives/([^/]+)$',
    ).firstMatch(path);
    if (detailMatch != null && request.method == 'GET') {
      final room = detailMatch.group(1)!;
      final id = detailMatch.group(2)!;
      if (onObjectiveDetail != null) {
        _sendJson(request, 200, await onObjectiveDetail!(room, id));
        return;
      }
      final existing = objectives.where((o) => o['id'] == id).firstOrNull;
      if (existing == null || existing['roomId'] != room) {
        _sendJson(request, 404, {'error': 'Objective not found.'});
        return;
      }
      final links = (existing['links'] as List? ?? const []);
      _sendJson(request, 200, {
        'objective': existing,
        'evidence': [
          for (final rawLink in links)
            {
              'kind': (rawLink as Map)['kind'],
              'id': rawLink['id'],
              'label': rawLink['label'] ?? '${rawLink['kind']} ${rawLink['id']}',
              'title': 'Run · turn',
              'state': 'completed',
              'threadId': _threadOne,
              'snippet': 'Synthetic verification passed cleanly.',
              'missing': false,
            },
        ],
      });
      return;
    }

    if (detailMatch != null && request.method == 'PATCH') {
      final room = detailMatch.group(1)!;
      final id = detailMatch.group(2)!;
      final idx = objectives.indexWhere(
        (o) => o['id'] == id && o['roomId'] == room,
      );
      if (idx < 0) {
        _sendJson(request, 404, {'error': 'Objective not found.'});
        return;
      }
      final current = objectives[idx];
      if (body == null || body['expectedVersion'] != current['version']) {
        _sendJson(request, 409, {
          'error': 'Objective was updated elsewhere. Refresh and try again.',
        });
        return;
      }
      final currentLinks = List<Map<String, dynamic>>.from(
        (current['links'] as List? ?? const []).map(
          (e) => Map<String, dynamic>.from(e as Map),
        ),
      );
      for (final rem in (body['removeLinks'] as List? ?? const [])) {
        final m = rem as Map;
        currentLinks.removeWhere(
          (l) => l['kind'] == m['kind'] && l['id'] == m['id'],
        );
      }
      for (final add in (body['addLinks'] as List? ?? const [])) {
        final m = Map<String, dynamic>.from(add as Map);
        if (!currentLinks.any(
          (l) => l['kind'] == m['kind'] && l['id'] == m['id'],
        )) {
          currentLinks.add(m);
        }
      }
      final updated = <String, dynamic>{
        ...current,
        'title': body['title'] ?? current['title'],
        'description': body['description'] ?? current['description'],
        'status': body['status'] ?? current['status'],
        'blocker': body.containsKey('blocker')
            ? body['blocker']
            : current['blocker'],
        'threadId': body.containsKey('threadId')
            ? body['threadId']
            : current['threadId'],
        'ownerAgentId': body.containsKey('ownerAgentId')
            ? body['ownerAgentId']
            : current['ownerAgentId'],
        'links': currentLinks,
        'version': (current['version'] as int) + 1,
        'updatedAt': '2026-11-23T12:05:00.000Z',
      };
      objectives[idx] = updated;
      _sendJson(request, 200, updated);
      return;
    }

    final createMatch = RegExp(
      r'^/api/rooms/([^/]+)/objectives$',
    ).firstMatch(path);
    if (createMatch != null && request.method == 'POST') {
      final room = createMatch.group(1)!;
      final created = <String, dynamic>{
        'id': _objectiveOne,
        'roomId': room,
        'threadId': body?['threadId'],
        'ownerAgentId': body?['ownerAgentId'],
        'title': body?['title'] ?? 'Untitled',
        'description': body?['description'] ?? '',
        'status': body?['status'] ?? 'open',
        'blocker': body?['blocker'],
        'links': List<Map<String, dynamic>>.from(
          (body?['links'] as List? ?? const []).map(
            (e) => Map<String, dynamic>.from(e as Map),
          ),
        ),
        'version': 1,
        'createdAt': '2026-11-23T12:01:00.000Z',
        'updatedAt': '2026-11-23T12:01:00.000Z',
      };
      objectives
        ..removeWhere((o) => o['id'] == _objectiveOne)
        ..add(created);
      _sendJson(request, 201, created);
      return;
    }

    _sendJson(request, 404, {'error': 'Not found: $methodNotAllowedPath(path)'});
  }

  String methodNotAllowedPath(String path) => path;

  Json _snapshotFor(String room) {
    final inOne = room == _roomOne;
    return {
      'eventCursor': 1,
      'rooms': [
        {'id': _roomOne, 'name': 'Detector Lab'},
        {'id': _roomTwo, 'name': 'Archive Vault'},
      ],
      'threads': inOne
          ? [
              {
                'id': _threadOne,
                'roomId': _roomOne,
                'title': 'Cooldown thread',
                'status': 'active',
                'createdAt': '2026-11-23T12:00:00.000Z',
                'updatedAt': '2026-11-23T12:00:00.000Z',
              },
            ]
          : [
              {
                'id': _threadTwo,
                'roomId': _roomTwo,
                'title': 'Vault thread',
                'status': 'active',
                'createdAt': '2026-11-23T12:00:00.000Z',
                'updatedAt': '2026-11-23T12:00:00.000Z',
              },
            ],
      'models': [
        {'id': 'mock', 'provider': 'mock', 'label': 'Mock'},
      ],
      'agents': inOne
          ? [
              {
                'id': _agentOne,
                'roomId': _roomOne,
                'modelId': 'mock',
                'label': 'Analyst',
                'enabled': true,
              },
            ]
          : [],
      'messages': inOne
          ? [
              {
                'id': _messageOne,
                'roomId': _roomOne,
                'threadId': _threadOne,
                'origin': 'assistant',
                'authorAgentId': _agentOne,
                'status': 'complete',
                'content': 'Coincidence gate verified.',
                'createdAt': '2026-11-23T12:00:03.000Z',
              },
            ]
          : [],
      'runs': inOne
          ? [
              {
                'id': _runOne,
                'roomId': _roomOne,
                'threadId': _threadOne,
                'mode': 'turn',
                'state': 'completed',
                'createdAt': '2026-11-23T12:00:01.000Z',
              },
            ]
          : [],
      'approvals': const [],
      'artifacts': const [],
      'objectives': objectives.where((o) => o['roomId'] == room).toList(),
    };
  }
}

class _ActivityHost extends StatefulWidget {
  final AgencyModel model;
  final ValueChanged<String> onOpenDiscussion;

  const _ActivityHost({required this.model, required this.onOpenDiscussion});

  @override
  State<_ActivityHost> createState() => _ActivityHostState();
}

class _ActivityHostState extends State<_ActivityHost> {
  String? _focusedObjectiveId;
  int _focusRequest = 0;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      home: Scaffold(
        body: ListenableBuilder(
          listenable: widget.model,
          builder: (_, _) => SingleChildScrollView(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                AgencySearchSection(
                  model: widget.model,
                  onOpenDiscussion: widget.onOpenDiscussion,
                  onInspectObjective: (objectiveId) {
                    setState(() {
                      _focusedObjectiveId = objectiveId;
                      _focusRequest++;
                    });
                  },
                ),
                AgencyObjectivesSection(
                  model: widget.model,
                  focusedObjectiveId: _focusedObjectiveId,
                  focusRequest: _focusRequest,
                  onOpenDiscussion: widget.onOpenDiscussion,
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

Future<void> _withAgency(
  WidgetTester tester,
  Future<void> Function(
    _ScriptedTransport transport,
    AgencyModel model,
    List<String> openedThreads,
  )
  body, {
  Size size = const Size(390, 844),
}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final transport = _ScriptedTransport();
  final model = AgencyModel();
  final openedThreads = <String>[];
  final previous = HttpOverrides.current;
  HttpOverrides.global = _TestHttpOverrides(transport);
  try {
    await tester.runAsync(() async {
      await model.connect('http://127.0.0.1:4199');
      await model.selectRoom(_roomOne);
      await model.selectThread(_threadOne);
    });
    expect(model.connected, isTrue, reason: model.error);
    await tester.pumpWidget(
      _ActivityHost(model: model, onOpenDiscussion: openedThreads.add),
    );
    await tester.pumpAndSettle();
    await body(transport, model, openedThreads);
  } finally {
    await tester.pumpWidget(const SizedBox());
    transport.closeStreams();
    model.dispose();
    await tester.pump();
    HttpOverrides.global = previous;
  }
}

Finder _field(String label) => find.byWidgetPredicate(
  (widget) => widget is TextField && widget.decoration?.labelText == label,
);

Future<void> _flushAsync(
  WidgetTester tester,
  bool Function() ready, {
  String? reason,
}) async {
  const tick = Duration(milliseconds: 5);
  for (var attempt = 0; attempt < 100 && !ready(); attempt++) {
    await tester.runAsync(() => Future<void>.delayed(tick));
    await tester.pump(tick);
  }
  expect(ready(), isTrue, reason: reason);
  await tester.pumpAndSettle();
}

Future<void> _press(WidgetTester tester, Finder finder) async {
  await tester.ensureVisible(finder);
  await tester.tap(finder);
  await tester.pumpAndSettle();
}

Future<void> _enter(WidgetTester tester, Finder finder, String text) async {
  await tester.ensureVisible(finder);
  await tester.enterText(finder, text);
  await tester.pumpAndSettle();
}

Future<void> _pickDropdown(
  WidgetTester tester,
  String label,
  String optionText,
) async {
  final dropdown = find.widgetWithText(DropdownButtonFormField<String>, label);
  await tester.ensureVisible(dropdown);
  await tester.tap(dropdown);
  await tester.pumpAndSettle();
  final item = find.text(optionText).last;
  await tester.ensureVisible(item);
  await tester.tap(item);
  await tester.pumpAndSettle();
}

String _fieldValue(WidgetTester tester, String label) =>
    tester.widget<TextField>(_field(label)).controller!.text;

void main() {
  testWidgets(
    'creates durable objective with evidence, preserves draft on remote v2 update, reloads and saves, and inspects evidence',
    (tester) async {
      await _withAgency(tester, (transport, model, openedThreads) async {
        await _press(tester, find.text('Objectives (0)'));
        await _press(tester, find.text('New durable objective'));

        await _enter(
          tester,
          _field('Objective title'),
          'Stabilize cooldown timing',
        );
        await _enter(
          tester,
          _field('Objective description'),
          'Verify muon gate baseline before runs.',
        );
        await _pickDropdown(tester, 'Link evidence', 'Run · turn (completed)');
        await _press(tester, find.text('Add evidence link'));
        expect(find.text('Run · turn (completed)'), findsWidgets);

        await _press(tester, find.text('Create objective'));
        await _flushAsync(
          tester,
          () => !model.busy && find.byType(AlertDialog).evaluate().isEmpty,
          reason: 'Create objective dialog did not settle.',
        );

        final creates = transport.calls
            .where((c) => c.method == 'POST' && c.path == '/api/rooms/$_roomOne/objectives')
            .toList();
        expect(creates, hasLength(1));
        final createBody = creates.single.body!;
        expect(createBody['requestKey'], isA<String>());
        expect((createBody['requestKey'] as String).isNotEmpty, isTrue);
        expect(createBody['links'], [
          {
            'kind': 'run',
            'id': _runOne,
            'label': 'Run · turn (completed)',
          },
        ]);
        expect(find.text('Objectives (1)'), findsOneWidget);
        expect(find.text('Stabilize cooldown timing'), findsOneWidget);

        await _press(tester, find.text('Edit objective'));
        await _enter(
          tester,
          _field('Objective title'),
          'Draft local edit',
        );

        final patchCountBeforeConflict = transport.calls
            .where((c) => c.method == 'PATCH')
            .length;
        transport.objectives[0] = {
          ...transport.objectives[0],
          'title': 'Remote v2 title',
          'status': 'in_progress',
          'version': 2,
          'updatedAt': '2026-11-23T12:02:00.000Z',
        };
        await tester.runAsync(() => model.refresh());
        await tester.pumpAndSettle();

        expect(_fieldValue(tester, 'Objective title'), 'Draft local edit');
        expect(
          find.textContaining('The saved objective changed. Your draft is still here.'),
          findsOneWidget,
        );
        final saveButton = tester.widget<FilledButton>(
          find.widgetWithText(FilledButton, 'Save changes'),
        );
        expect(saveButton.onPressed, isNull);
        expect(
          transport.calls.where((c) => c.method == 'PATCH').length,
          patchCountBeforeConflict,
        );

        await _press(tester, find.text('Reload saved objective'));
        expect(_fieldValue(tester, 'Objective title'), 'Remote v2 title');
        expect(
          tester
              .widget<FilledButton>(
                find.widgetWithText(FilledButton, 'Save changes'),
              )
              .onPressed,
          isNotNull,
        );

        await _enter(
          tester,
          _field('Objective title'),
          'Verified cooldown target',
        );
        await _press(tester, find.text('Save changes'));
        await _flushAsync(
          tester,
          () => !model.busy && find.byType(AlertDialog).evaluate().isEmpty,
          reason: 'Save changes dialog did not settle.',
        );

        final patches = transport.calls
            .where(
              (c) =>
                  c.method == 'PATCH' &&
                  c.path == '/api/rooms/$_roomOne/objectives/$_objectiveOne',
            )
            .toList();
        expect(patches, hasLength(1));
        expect(patches.single.body?['expectedVersion'], 2);
        expect(patches.single.body?['title'], 'Verified cooldown target');
        expect(find.text('Verified cooldown target'), findsOneWidget);

        await _press(tester, find.text('Inspect evidence'));
        await _flushAsync(
          tester,
          () =>
              find.text('Synthetic verification passed cleanly.').evaluate().isNotEmpty,
          reason: 'Objective evidence failed to load.',
        );
        expect(find.text('Evidence · Verified cooldown target'), findsOneWidget);
        expect(
          find.text('Synthetic verification passed cleanly.'),
          findsOneWidget,
        );

        await _press(tester, find.text('Open discussion').last);
        expect(openedThreads, [_threadOne]);
      });
    },
  );

  testWidgets(
    'closes objective edit dialog automatically when scope changes or disconnects with zero writes',
    (tester) async {
      await _withAgency(tester, (transport, model, _) async {
        transport.objectives.add({
          'id': _objectiveOne,
          'roomId': _roomOne,
          'threadId': _threadOne,
          'ownerAgentId': _agentOne,
          'title': 'Existing target',
          'description': 'Original description',
          'status': 'open',
          'blocker': null,
          'links': const [],
          'version': 1,
          'createdAt': '2026-11-23T12:00:00.000Z',
          'updatedAt': '2026-11-23T12:00:00.000Z',
        });
        await tester.runAsync(() => model.refresh());
        await tester.pumpAndSettle();

        await _press(tester, find.text('Objectives (1)'));
        await _press(tester, find.text('Edit objective'));
        await _enter(
          tester,
          _field('Objective title'),
          'Edited before disconnect',
        );

        await tester.runAsync(() => model.selectRoom(_roomTwo));
        await tester.pumpAndSettle();
        expect(find.text('Edit objective'), findsNothing);
        expect(transport.calls.where((c) => c.method == 'PATCH'), isEmpty);

        await tester.runAsync(() => model.selectRoom(_roomOne));
        await tester.pumpAndSettle();
        await _press(tester, find.text('Edit objective'));
        expect(_field('Objective title'), findsOneWidget);

        model.clearConnection();
        await tester.pumpAndSettle();
        expect(find.text('Edit objective'), findsNothing);
        expect(transport.calls.where((c) => c.method == 'PATCH'), isEmpty);
        expect(transport.calls.where((c) => c.method == 'POST'), isEmpty);
      });
    },
  );

  testWidgets(
    'ignores superseded search responses, paginates cleanly with deduplication, and opens thread or objective',
    (tester) async {
      await _withAgency(tester, (transport, model, openedThreads) async {
        transport.objectives.add({
          'id': _objectiveTwo,
          'roomId': _roomOne,
          'threadId': _threadOne,
          'ownerAgentId': _agentOne,
          'title': 'Muon veto calibration',
          'description': 'Target from search hit.',
          'status': 'in_progress',
          'blocker': null,
          'links': [
            {'kind': 'run', 'id': _runOne, 'label': 'Calibration run'},
          ],
          'version': 1,
          'createdAt': '2026-11-23T12:00:00.000Z',
          'updatedAt': '2026-11-23T12:00:00.000Z',
        });
        await tester.runAsync(() => model.refresh());
        await tester.pumpAndSettle();

        final queryOneCompleter = Completer<Json>();
        final queryTwoCompleter = Completer<Json>();
        final cursorsSeen = <String?>[];
        transport.onSearch = (uri) async {
          final q = uri.queryParameters['q'];
          final cursor = uri.queryParameters['cursor'];
          cursorsSeen.add(cursor);
          if (q == 'first stale') return queryOneCompleter.future;
          if (q == 'muon veto' && cursor == null) {
            return queryTwoCompleter.future;
          }
          return {
            'roomId': _roomOne,
            'query': q,
            'scope': 'all',
            'hits': [
              {
                'kind': 'objective',
                'id': _objectiveTwo,
                'title': 'Muon veto calibration',
                'status': 'in_progress',
                'snippet': 'Page 2 duplicate of objective hit',
                'threadId': _threadOne,
              },
              {
                'kind': 'message',
                'id': _messageOne,
                'title': 'Cooldown thread',
                'snippet': 'Coincidence gate verified on page 2',
                'threadId': _threadOne,
              },
            ],
            'hasMore': false,
            'nextCursor': null,
          };
        };

        await _press(tester, find.text('Search room history'));
        final queryField = _field('Search query');
        await _enter(tester, queryField, 'first stale');

        await tester.ensureVisible(
          find.widgetWithText(FilledButton, 'Search history'),
        );
        await tester.tap(find.widgetWithText(FilledButton, 'Search history'));
        await _flushAsync(
          tester,
          () => find.widgetWithText(FilledButton, 'Searching…').evaluate().isNotEmpty,
          reason: 'Search query 1 did not enter searching state.',
        );

        await tester.enterText(queryField, 'muon veto');
        await tester.pump();
        await tester.tap(find.widgetWithText(FilledButton, 'Searching…'));
        await _flushAsync(
          tester,
          () => cursorsSeen.length >= 2,
          reason: 'Search query 2 was not dispatched while query 1 was in flight.',
        );

        queryTwoCompleter.complete({
          'roomId': _roomOne,
          'query': 'muon veto',
          'scope': 'all',
          'hits': [
            {
              'kind': 'objective',
              'id': _objectiveTwo,
              'title': 'Muon veto calibration',
              'status': 'in_progress',
              'snippet': 'Page 1 objective hit',
              'threadId': _threadOne,
            },
          ],
          'hasMore': true,
          'nextCursor': 'cursor-page-2',
        });
        await _flushAsync(
          tester,
          () => find.text('Page 1 objective hit').evaluate().isNotEmpty,
          reason: 'Page 1 search result did not render.',
        );

        expect(find.text('Page 1 objective hit'), findsOneWidget);
        expect(find.text('1 result for “muon veto” · more available'), findsOneWidget);

        queryOneCompleter.complete({
          'roomId': _roomOne,
          'query': 'first stale',
          'scope': 'all',
          'hits': [
            {
              'kind': 'message',
              'id': '00000000-0000-4000-8000-000000000999',
              'title': 'Stale thread',
              'snippet': 'Should never render stale hit',
              'threadId': _threadOne,
            },
          ],
          'hasMore': false,
          'nextCursor': null,
        });
        await _flushAsync(tester, () => true);
        expect(find.text('Should never render stale hit'), findsNothing);
        expect(find.text('Page 1 objective hit'), findsOneWidget);

        await _press(tester, find.text('Load more results'));
        await _flushAsync(
          tester,
          () => find.text('2 results for “muon veto”').evaluate().isNotEmpty,
          reason: 'Page 2 paginated results did not render.',
        );
        expect(cursorsSeen.last, 'cursor-page-2');
        expect(find.text('2 results for “muon veto”'), findsOneWidget);
        expect(find.text('Page 1 objective hit'), findsOneWidget);
        expect(find.text('Page 2 duplicate of objective hit'), findsNothing);
        expect(find.text('Coincidence gate verified on page 2'), findsOneWidget);

        await _press(tester, find.text('Open discussion').first);
        expect(openedThreads, [_threadOne]);

        await _press(tester, find.text('Inspect objective'));
        await _flushAsync(
          tester,
          () =>
              find.text('Synthetic verification passed cleanly.').evaluate().isNotEmpty,
          reason: 'Inspect objective did not expand evidence panel.',
        );
        expect(find.text('Evidence · Muon veto calibration'), findsOneWidget);
        expect(
          find.text('Synthetic verification passed cleanly.'),
          findsOneWidget,
        );
      });
    },
  );
}
