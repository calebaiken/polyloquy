import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_model.dart';
import 'package:polyloquy/agency_monitors.dart';

const _roomOne = '00000000-0000-4000-8000-000000000111';
const _roomTwo = '00000000-0000-4000-8000-000000000112';
const _threadOne = '00000000-0000-4000-8000-000000000211';
const _threadTwo = '00000000-0000-4000-8000-000000000212';
const _agentOne = '00000000-0000-4000-8000-000000000311';
const _bindingOne = '00000000-0000-4000-8000-000000000711';
const _monitorOne = '00000000-0000-4000-8000-000000000911';
const _revOne = 'aaaa1111bbbb2222cccc3333dddd4444eeee5555';
const _revTwo = 'bbbb2222cccc3333dddd4444eeee5555ffff6666';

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
    if (key == 'content-type') _contentType = ContentType.parse('$value');
  }

  @override
  void set(String name, Object value, {bool preserveHeaderCase = false}) {
    final key = name.toLowerCase();
    _values[key] = ['$value'];
    if (key == 'content-type') _contentType = ContentType.parse('$value');
  }

  @override
  void remove(String name, Object value) =>
      _values[name.toLowerCase()]?.remove('$value');

  @override
  void removeAll(String name) => _values.remove(name.toLowerCase());

  @override
  void clear() {
    _values.clear();
    _contentType = null;
  }

  @override
  void forEach(void Function(String name, List<String> values) action) =>
      _values.forEach(action);

  @override
  String? value(String name) {
    final list = _values[name.toLowerCase()];
    if (list == null || list.isEmpty) return null;
    if (list.length > 1) throw HttpException('More than one $name');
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
  final List<Json> projectMonitors = [];
  final List<Json> monitorProposals = [];
  int _checkCount = 0;
  bool forceStaleMonitorPatch = false;

  void closeStreams() {
    for (final controller in _sseControllers) {
      if (!controller.isClosed) unawaited(controller.close());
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

    final createMatch = RegExp(r'^/api/rooms/([^/]+)/monitors$').firstMatch(path);
    if (createMatch != null && request.method == 'POST') {
      final room = createMatch.group(1)!;
      final created = <String, dynamic>{
        'id': _monitorOne,
        'roomId': room,
        'bindingId': body?['bindingId'] ?? _bindingOne,
        'threadId': body?['threadId'] ?? _threadOne,
        'targetAgentId': body?['targetAgentId'] ?? _agentOne,
        'label': body?['label'] ?? 'Detector Watch',
        if (body?['ref'] != null) 'ref': body?['ref'],
        'intervalSeconds': body?['intervalSeconds'] ?? 300,
        'cooldownSeconds': body?['cooldownSeconds'] ?? 300,
        'timezone': body?['timezone'] ?? 'UTC',
        'maxProposalsPerDay': body?['maxProposalsPerDay'] ?? 5,
        'maxBudgetUsdPerDay': body?['maxBudgetUsdPerDay'] ?? 0.5,
        'approvalPolicy': 'human_approval',
        'state': 'active',
        'version': 1,
        'consecutiveQuietChecks': 0,
        'nextCheckAt': '2026-11-23T12:05:00.000Z',
        'createdAt': '2026-11-23T12:00:00.000Z',
        'updatedAt': '2026-11-23T12:00:00.000Z',
      };
      projectMonitors
        ..removeWhere((m) => m['id'] == _monitorOne)
        ..add(created);
      _sendJson(request, 201, created);
      return;
    }

    final checkMatch = RegExp(
      r'^/api/rooms/([^/]+)/monitors/([^/]+)/check$',
    ).firstMatch(path);
    if (checkMatch != null && request.method == 'POST') {
      final room = checkMatch.group(1)!;
      final id = checkMatch.group(2)!;
      final idx = projectMonitors.indexWhere(
        (m) => m['id'] == id && m['roomId'] == room,
      );
      if (idx < 0) {
        _sendJson(request, 404, {'error': 'Not found'});
        return;
      }
      _checkCount++;
      final rev = _checkCount == 1 ? _revOne : _revTwo;
      final reason = _checkCount == 1 ? 'initial_snapshot' : 'revision_changed';
      final propId = '00000000-0000-4000-8000-000000000a0$_checkCount';
      final proposal = <String, dynamic>{
        'id': propId,
        'roomId': room,
        'monitorId': id,
        'bindingId': _bindingOne,
        'threadId': _threadOne,
        'targetAgentId': _agentOne,
        'dedupeKey': '$id:$rev',
        'reason': reason,
        'title': 'Proposal #$_checkCount: ${rev.substring(0, 8)} [untrusted]',
        'summary': '1 new evidence record observed in Detector Repo',
        'revision': rev,
        'ref': 'main',
        'evidenceIds': const ['00000000-0000-4000-8000-000000000811'],
        'state': 'proposed',
        'version': 1,
        'untrustedData': true,
        'createdAt': '2026-11-23T12:01:00.000Z',
        'updatedAt': '2026-11-23T12:01:00.000Z',
      };
      monitorProposals.insert(0, proposal);
      final updated = <String, dynamic>{
        ...projectMonitors[idx],
        'lastRevision': rev,
        'lastOutcome': 'proposed',
        'lastCheckedAt': '2026-11-23T12:01:00.000Z',
        'lastProposalAt': '2026-11-23T12:01:00.000Z',
        'consecutiveQuietChecks': 0,
      };
      projectMonitors[idx] = updated;
      _sendJson(request, 200, {
        'monitor': updated,
        'outcome': 'proposed',
        'catchUpBounded': false,
        'proposal': proposal,
      });
      return;
    }

    final patchMatch = RegExp(
      r'^/api/rooms/([^/]+)/monitors/([^/]+)$',
    ).firstMatch(path);
    if (patchMatch != null && request.method == 'PATCH') {
      final room = patchMatch.group(1)!;
      final id = patchMatch.group(2)!;
      final idx = projectMonitors.indexWhere(
        (m) => m['id'] == id && m['roomId'] == room,
      );
      if (idx < 0) {
        _sendJson(request, 404, {'error': 'Not found'});
        return;
      }
      final current = projectMonitors[idx];
      if (forceStaleMonitorPatch ||
          body?['expectedVersion'] != current['version']) {
        forceStaleMonitorPatch = false;
        projectMonitors[idx] = {
          ...current,
          'version': (current['version'] as int) + 1,
        };
        _sendJson(request, 409, {'error': 'Conflict'});
        return;
      }
      final next = <String, dynamic>{
        ...current,
        'state': body?['state'] ?? current['state'],
        'version': (current['version'] as int) + 1,
        'updatedAt': '2026-11-23T12:05:00.000Z',
      };
      projectMonitors[idx] = next;
      _sendJson(request, 200, next);
      return;
    }

    final decideMatch = RegExp(
      r'^/api/rooms/([^/]+)/monitor-proposals/([^/]+)/decide$',
    ).firstMatch(path);
    if (decideMatch != null && request.method == 'POST') {
      final room = decideMatch.group(1)!;
      final id = decideMatch.group(2)!;
      final idx = monitorProposals.indexWhere(
        (p) => p['id'] == id && p['roomId'] == room,
      );
      if (idx < 0) {
        _sendJson(request, 404, {'error': 'Not found'});
        return;
      }
      final current = monitorProposals[idx];
      if (body?['expectedVersion'] != current['version'] ||
          current['state'] != 'proposed') {
        _sendJson(request, 409, {'error': 'Conflict'});
        return;
      }
      final decision = body?['decision'];
      final next = <String, dynamic>{
        ...current,
        'state': decision == 'deliver' ? 'delivered' : 'dismissed',
        if (decision == 'deliver')
          'communicationId': '00000000-0000-4000-8000-000000000c01',
        'version': (current['version'] as int) + 1,
        'updatedAt': '2026-11-23T12:06:00.000Z',
      };
      monitorProposals[idx] = next;
      _sendJson(request, 200, next);
      return;
    }

    _sendJson(request, 404, {'error': 'Unhandled route $path'});
  }

  Json _snapshotFor(String room) => {
    'protocolVersion': 1,
    'eventCursor': 42,
    'rooms': [
      {
        'id': _roomOne,
        'name': 'Detector Lab',
        'context': '',
        'createdAt': '2026-11-23T12:00:00.000Z',
      },
      {
        'id': _roomTwo,
        'name': 'Second Room',
        'context': '',
        'createdAt': '2026-11-23T12:00:00.000Z',
      },
    ],
    'threads': room == _roomOne
        ? [
            {
              'id': _threadOne,
              'roomId': _roomOne,
              'title': 'Observations',
              'status': 'active',
              'createdAt': '2026-11-23T12:00:00.000Z',
              'updatedAt': '2026-11-23T12:00:00.000Z',
            },
          ]
        : [
            {
              'id': _threadTwo,
              'roomId': _roomTwo,
              'title': 'Other thread',
              'status': 'active',
              'createdAt': '2026-11-23T12:00:00.000Z',
              'updatedAt': '2026-11-23T12:00:00.000Z',
            },
          ],
    'models': [
      {'id': 'mock-alpha', 'provider': 'mock', 'label': 'Mock Alpha'},
    ],
    'agents': room == _roomOne
        ? [
            {
              'id': _agentOne,
              'roomId': _roomOne,
              'modelId': 'mock-alpha',
              'label': 'Researcher',
              'role': 'analyst',
              'responsibilities': '',
              'context': '',
              'enabled': true,
              'version': 1,
              'permissions': {'tools': 'human_approval'},
              'createdAt': '2026-11-23T12:00:00.000Z',
              'updatedAt': '2026-11-23T12:00:00.000Z',
            },
          ]
        : const [],
    'messages': const [],
    'runs': const [],
    'approvals': const [],
    'artifacts': const [],
    'projectBindings': room == _roomOne
        ? [
            {
              'id': _bindingOne,
              'roomId': _roomOne,
              'kind': 'local_git',
              'label': 'Detector Repo',
              'canonicalTarget': '/approved/detector-repo',
              'allowedRefs': ['main'],
              'state': 'active',
              'version': 1,
              'createdAt': '2026-11-23T12:00:00.000Z',
              'updatedAt': '2026-11-23T12:00:00.000Z',
            },
          ]
        : const [],
    'projectEvidence': const [],
    'projectMonitors': projectMonitors.where((m) => m['roomId'] == room).toList(),
    'monitorProposals':
        monitorProposals.where((p) => p['roomId'] == room).toList(),
  };
}

Future<void> _withAgency(
  WidgetTester tester,
  Future<void> Function(_ScriptedTransport transport, AgencyModel model) body, {
  Size size = const Size(420, 900),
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
              child: AgencyMonitorsSection(model: model),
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

void main() {
  testWidgets(
    'AgencyMonitorsSection creates monitor, triggers checks, decides proposals, handles stale pause/resume/disable, and retires dialog on scope change',
    (tester) => _withAgency(tester, (transport, model) async {
      // Expand collapsible card and open creation dialog.
      await _press(tester, find.text('Proactive monitors (0)'));
      await _press(tester, find.text('Add proactive monitor'));
      expect(find.byType(AlertDialog), findsOneWidget);

      await _enter(tester, _field('Monitor label'), 'Detector Watch');
      await _enter(tester, _field('Check interval (seconds)'), '120');
      await _enter(tester, _field('Cooldown (seconds)'), '180');
      await _enter(tester, _field('Timezone (IANA)'), 'America/New_York');
      await _enter(tester, _field('Max proposals / 24h'), '4');
      await _enter(tester, _field('Max room budget USD / 24h'), '1.25');

      await _press(tester, find.text('Create proactive monitor'));
      await _flushAsync(
        tester,
        () =>
            transport.projectMonitors.isNotEmpty &&
            find.byType(AlertDialog).evaluate().isEmpty &&
            find.text('Check Detector Watch').evaluate().isNotEmpty,
        reason: 'Created monitor did not appear after dialog closed',
      );

      final createCall = transport.calls.firstWhere(
        (c) => c.method == 'POST' && c.path == '/api/rooms/$_roomOne/monitors',
      );
      expect(createCall.body?['requestKey'], isA<String>());
      expect(createCall.body?['bindingId'], _bindingOne);
      expect(createCall.body?['threadId'], _threadOne);
      expect(createCall.body?['targetAgentId'], _agentOne);
      expect(createCall.body?['label'], 'Detector Watch');
      expect(createCall.body?['intervalSeconds'], 120);
      expect(createCall.body?['cooldownSeconds'], 180);
      expect(createCall.body?['timezone'], 'America/New_York');
      expect(createCall.body?['maxProposalsPerDay'], 4);
      expect(createCall.body?['maxBudgetUsdPerDay'], 1.25);

      // Run manual check #1 -> displays status notice and untrusted initial_snapshot proposal.
      await _press(tester, find.text('Check Detector Watch'));
      await _flushAsync(
        tester,
        () =>
            find
                .text('Monitor Detector Watch: proposed @ aaaa1111 · initial_snapshot')
                .evaluate()
                .isNotEmpty,
        reason: 'Check outcome notice did not appear',
      );
      expect(find.textContaining('Proposal #1'), findsOneWidget);

      // Operator explicitly delivers proposal #1 to Inbox.
      await _press(tester, find.text('Send proposal to Inbox'));
      await _flushAsync(
        tester,
        () =>
            transport.monitorProposals.first['state'] == 'delivered' &&
            find
                .text('Proposal sent passively to target agent Inbox.')
                .evaluate()
                .isNotEmpty,
        reason: 'Proposal delivery did not settle',
      );

      // Run check #2 -> proposal #2, then dismiss it.
      await _press(tester, find.text('Check Detector Watch'));
      await _flushAsync(
        tester,
        () => find.textContaining('Proposal #2').evaluate().isNotEmpty,
        reason: 'Second proposal did not render',
      );
      await _press(tester, find.text('Dismiss proposal'));
      await _flushAsync(
        tester,
        () =>
            transport.monitorProposals.first['state'] == 'dismissed' &&
            find.text('Proposal dismissed.').evaluate().isNotEmpty,
        reason: 'Proposal dismissal did not settle',
      );

      // Pause -> Resume -> Stale 409 handling -> Disable.
      await _press(tester, find.text('Pause Detector Watch'));
      await _flushAsync(
        tester,
        () => find.text('Resume Detector Watch').evaluate().isNotEmpty,
        reason: 'Monitor did not transition to paused',
      );

      await _press(tester, find.text('Resume Detector Watch'));
      await _flushAsync(
        tester,
        () => find.text('Pause Detector Watch').evaluate().isNotEmpty,
        reason: 'Monitor did not transition back to active',
      );

      transport.forceStaleMonitorPatch = true;
      await _press(tester, find.text('Pause Detector Watch'));
      await _flushAsync(
        tester,
        () => find
            .text('Project monitor changed elsewhere. Refresh and retry.')
            .evaluate()
            .isNotEmpty,
        reason: 'Stale conflict notice did not render',
      );

      await _press(tester, find.text('Disable Detector Watch'));
      await _flushAsync(
        tester,
        () =>
            !model.busy &&
            transport.projectMonitors.single['state'] == 'disabled' &&
            find.text('Disable Detector Watch').evaluate().isEmpty,
        reason: 'Monitor did not transition to disabled',
      );

      // Open create dialog and switch room -> dialog automatically retires.
      await _press(tester, find.text('Add proactive monitor'));
      expect(find.byType(AlertDialog), findsOneWidget);
      await tester.runAsync(() => model.selectRoom(_roomTwo));
      await _flushAsync(
        tester,
        () => find.byType(AlertDialog).evaluate().isEmpty,
        reason: 'Dialog did not retire on room change',
      );
    }),
  );
}
