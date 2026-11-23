import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_model.dart';
import 'package:polyloquy/agency_projects.dart';

const _roomOne = '00000000-0000-4000-8000-000000000111';
const _roomTwo = '00000000-0000-4000-8000-000000000112';
const _threadOne = '00000000-0000-4000-8000-000000000211';
const _threadTwo = '00000000-0000-4000-8000-000000000212';
const _bindingOne = '00000000-0000-4000-8000-000000000711';
const _evidenceOne = '00000000-0000-4000-8000-000000000811';
const _sha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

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
    _values[name.toLowerCase()]?.remove('$value');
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

  _Response(this.statusCode, this.headers, this._stream);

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
  Future<HttpClientRequest> openUrl(String method, Uri url) async =>
      _Request(method.toUpperCase(), url, _transport);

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
  final List<Json> projectBindings = [];
  final List<Json> projectEvidence = [];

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

    final createMatch = RegExp(r'^/api/rooms/([^/]+)/projects$').firstMatch(path);
    if (createMatch != null && request.method == 'POST') {
      final room = createMatch.group(1)!;
      final created = <String, dynamic>{
        'id': _bindingOne,
        'roomId': room,
        'kind': body?['kind'] ?? 'github',
        'label': body?['label'] ?? body?['target'] ?? 'Repo',
        'canonicalTarget': body?['target'] ?? '',
        if (body?['apiOrigin'] != null) 'apiOrigin': body?['apiOrigin'],
        if (body?['credentialEnv'] != null) ...{
          'credentialEnv': body?['credentialEnv'],
          'credentialConfigured': true,
        },
        'allowedRefs': List<String>.from(body?['allowedRefs'] as List? ?? const []),
        'state': 'active',
        'version': 1,
        'createdAt': '2026-11-23T12:00:00.000Z',
        'updatedAt': '2026-11-23T12:00:00.000Z',
      };
      projectBindings
        ..removeWhere((b) => b['id'] == _bindingOne)
        ..add(created);
      _sendJson(request, 201, created);
      return;
    }

    final patchMatch = RegExp(
      r'^/api/rooms/([^/]+)/projects/([^/]+)$',
    ).firstMatch(path);
    if (patchMatch != null && request.method == 'PATCH') {
      final room = patchMatch.group(1)!;
      final id = patchMatch.group(2)!;
      final idx = projectBindings.indexWhere(
        (b) => b['id'] == id && b['roomId'] == room,
      );
      if (idx < 0) {
        _sendJson(request, 404, {'error': 'Not found'});
        return;
      }
      final current = projectBindings[idx];
      if (body?['expectedVersion'] != current['version']) {
        _sendJson(request, 409, {'error': 'Conflict'});
        return;
      }
      final next = <String, dynamic>{
        ...current,
        'label': body?['label'] ?? current['label'],
        'state': body?['state'] ?? current['state'],
        'version': (current['version'] as int) + 1,
        'updatedAt': '2026-11-23T12:05:00.000Z',
      };
      projectBindings[idx] = next;
      _sendJson(request, 200, next);
      return;
    }

    final syncMatch = RegExp(
      r'^/api/rooms/([^/]+)/projects/([^/]+)/sync$',
    ).firstMatch(path);
    if (syncMatch != null && request.method == 'POST') {
      final room = syncMatch.group(1)!;
      final id = syncMatch.group(2)!;
      final idx = projectBindings.indexWhere(
        (b) => b['id'] == id && b['roomId'] == room,
      );
      if (idx < 0) {
        _sendJson(request, 404, {'error': 'Not found'});
        return;
      }
      final revItem = <String, dynamic>{
        'id': _evidenceOne,
        'roomId': room,
        'bindingId': id,
        'kind': 'revision',
        'externalKey': 'revision:$_sha',
        'title': 'Commit ${ _sha.substring(0, 8) }: Verify CI',
        'summary': 'main @ $_sha',
        'revision': _sha,
        'ref': 'main',
        'state': 'resolved',
        'contentHash': 'hash1',
        'untrustedData': true,
        'metadata': const <String, dynamic>{},
        'createdAt': '2026-11-23T12:01:00.000Z',
        'updatedAt': '2026-11-23T12:01:00.000Z',
      };
      projectEvidence
        ..removeWhere((e) => e['id'] == _evidenceOne)
        ..add(revItem);
      final updated = <String, dynamic>{
        ...projectBindings[idx],
        'lastRevision': _sha,
        'lastRef': 'main',
        'lastSyncedAt': '2026-11-23T12:01:00.000Z',
      };
      projectBindings[idx] = updated;
      _sendJson(request, 200, {
        'binding': updated,
        'revision': _sha,
        'ref': 'main',
        'created': 1,
        'updated': 0,
        'unchanged': 0,
        'syncedAt': '2026-11-23T12:01:00.000Z',
        'items': [revItem],
      });
      return;
    }

    final fileMatch = RegExp(
      r'^/api/rooms/([^/]+)/projects/([^/]+)/file$',
    ).firstMatch(path);
    if (fileMatch != null && request.method == 'POST') {
      final id = fileMatch.group(2)!;
      _sendJson(request, 200, {
        'bindingId': id,
        'path': body?['path'] ?? 'README.md',
        'revision': _sha,
        'ref': 'main',
        'content': '# Untrusted README excerpt',
        'byteLength': 26,
        'truncated': false,
        'untrustedData': true,
      });
      return;
    }

    _sendJson(request, 404, {'error': 'Not found: $path'});
  }

  Json _snapshotFor(String room) {
    final inOne = room == _roomOne;
    return {
      'eventCursor': 1,
      'rooms': [
        {'id': _roomOne, 'name': 'Project Lab'},
        {'id': _roomTwo, 'name': 'Archive Vault'},
      ],
      'threads': inOne
          ? [
              {
                'id': _threadOne,
                'roomId': _roomOne,
                'title': 'Repo inspection',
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
      'agents': const [],
      'messages': const [],
      'runs': const [],
      'approvals': const [],
      'artifacts': const [],
      'projectBindings': projectBindings.where((b) => b['roomId'] == room).toList(),
      'projectEvidence': projectEvidence.where((e) => e['roomId'] == room).toList(),
    };
  }
}

Future<void> _withAgency(
  WidgetTester tester,
  Future<void> Function(_ScriptedTransport transport, AgencyModel model) body, {
  Size size = const Size(390, 844),
}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final transport = _ScriptedTransport();
  final model = AgencyModel();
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
      MaterialApp(
        home: Scaffold(
          body: ListenableBuilder(
            listenable: model,
            builder: (_, _) => SingleChildScrollView(
              padding: const EdgeInsets.all(16),
              child: AgencyProjectsSection(model: model),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await body(transport, model);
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

void main() {
  testWidgets(
    'creates github project binding, syncs evidence, inspects untrusted file, and toggles disabled state',
    (tester) async {
      await _withAgency(tester, (transport, model) async {
        await _press(tester, find.text('Project bindings (0)'));
        await _press(tester, find.text('New project binding'));

        await _pickDropdown(tester, 'Binding source', 'GitHub repository');
        await _enter(tester, _field('Repository target'), 'calebaiken/demo');
        await _enter(tester, _field('Binding label (optional)'), 'Demo Repo');
        await _enter(
          tester,
          _field('Token environment variable (optional)'),
          'GITHUB_TOKEN',
        );

        await _press(tester, find.text('Bind read-only project'));
        await _flushAsync(
          tester,
          () => !model.busy && find.byType(AlertDialog).evaluate().isEmpty,
          reason: 'Create project binding dialog did not close.',
        );

        final creates = transport.calls
            .where((c) => c.method == 'POST' && c.path == '/api/rooms/$_roomOne/projects')
            .toList();
        expect(creates, hasLength(1));
        expect(creates.single.body?['kind'], 'github');
        expect(creates.single.body?['target'], 'calebaiken/demo');
        expect(creates.single.body?['credentialEnv'], 'GITHUB_TOKEN');
        expect((creates.single.body?['requestKey'] as String?)?.isNotEmpty, isTrue);

        expect(find.text('Project bindings (1)'), findsOneWidget);
        expect(find.text('Demo Repo'), findsOneWidget);

        await _press(tester, find.text('Sync Demo Repo'));
        await _flushAsync(
          tester,
          () => find
              .textContaining('Synced Demo Repo: 1 created, 0 updated, 0 unchanged @ ')
              .evaluate()
              .isNotEmpty,
          reason: 'Sync notice did not appear.',
        );
        expect(
          find.textContaining('revision · untrusted · Commit bbbbbbbb: Verify CI'),
          findsOneWidget,
        );

        await _press(tester, find.text('Inspect file · Demo Repo'));
        await _enter(tester, _field('Relative file path'), 'README.md');
        await _press(tester, find.text('Read file excerpt'));
        await _flushAsync(
          tester,
          () => find.text('# Untrusted README excerpt').evaluate().isNotEmpty,
          reason: 'Untrusted file excerpt did not render.',
        );
        expect(
          find.textContaining('Untrusted repository data — read-only'),
          findsOneWidget,
        );
        expect(find.text('# Untrusted README excerpt'), findsOneWidget);
        await _press(tester, find.text('Close'));

        await _press(tester, find.text('Disable Demo Repo'));
        await _flushAsync(
          tester,
          () => !model.busy && find.text('Enable Demo Repo').evaluate().isNotEmpty,
          reason: 'Disable toggle did not refresh to Enable.',
        );
        final patches = transport.calls
            .where(
              (c) =>
                  c.method == 'PATCH' &&
                  c.path == '/api/rooms/$_roomOne/projects/$_bindingOne',
            )
            .toList();
        expect(patches, hasLength(1));
        expect(patches.single.body?['expectedVersion'], 1);
        expect(patches.single.body?['state'], 'disabled');
      });
    },
  );

  testWidgets(
    'closes project binding dialog automatically on room switch or disconnect with zero writes',
    (tester) async {
      await _withAgency(tester, (transport, model) async {
        await _press(tester, find.text('Project bindings (0)'));
        await _press(tester, find.text('New project binding'));
        await _enter(tester, _field('Repository target'), 'calebaiken/demo');

        await tester.runAsync(() => model.selectRoom(_roomTwo));
        await tester.pumpAndSettle();
        expect(find.text('Bind read-only project'), findsNothing);
        expect(
          transport.calls.where((c) => c.method == 'POST' || c.method == 'PATCH'),
          isEmpty,
        );

        await tester.runAsync(() => model.selectRoom(_roomOne));
        await tester.pumpAndSettle();
        await _press(tester, find.text('New project binding'));
        expect(_field('Repository target'), findsOneWidget);

        model.clearConnection();
        await tester.pumpAndSettle();
        expect(find.text('Bind read-only project'), findsNothing);
        expect(
          transport.calls.where((c) => c.method == 'POST' || c.method == 'PATCH'),
          isEmpty,
        );
      });
    },
  );
}
