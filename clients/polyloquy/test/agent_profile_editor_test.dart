import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_agent_profile.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_model.dart';

const _origin = 'http://127.0.0.1:4317';
const _room = '11111111-1111-4111-8111-111111111111';
const _otherRoom = '22222222-2222-4222-8222-222222222222';
const _agent = '33333333-3333-4333-8333-333333333333';
const _profilePath = '/api/rooms/$_room/agents/$_agent';

final _save = find.widgetWithText(FilledButton, 'Save changes');

Finder _field(String label) => find.byWidgetPredicate(
  (widget) => widget is TextField && widget.decoration?.labelText == label,
);

String _value(WidgetTester tester, String label) =>
    tester.widget<TextField>(_field(label)).controller!.text;

Future<void> _press(WidgetTester tester, Finder target) async {
  await tester.ensureVisible(target);
  await tester.tap(target);
  await tester.pumpAndSettle();
}

Future<void> _saveProfile(WidgetTester tester, AgencyModel model) async {
  await _press(tester, _save);
  const tick = Duration(milliseconds: 5);
  for (var attempt = 0; attempt < 80 && model.busy; attempt++) {
    // The scripted client was opened outside the widget clock. Let its
    // response and the model's authoritative readback complete before checking.
    await tester.runAsync(() => Future<void>.delayed(tick));
    await tester.pump(tick);
  }
  expect(model.busy, isFalse, reason: 'Agent profile readback did not finish.');
  await tester.pumpAndSettle();
}

Future<void> _enter(WidgetTester tester, String label, String text) async {
  final field = _field(label);
  await tester.ensureVisible(field);
  await tester.enterText(field, text);
  await tester.pump();
}

Future<void> _open(WidgetTester tester) async {
  await _press(
    tester,
    find.widgetWithText(OutlinedButton, 'Edit agent profile'),
  );
  expect(find.byType(AlertDialog), findsOneWidget);
}

Future<void> _withAgency(
  WidgetTester tester,
  Future<void> Function(AgencyModel, _Agency) exercise,
) async {
  final model = AgencyModel();
  final agency = _Agency();
  final previous = HttpOverrides.current;
  HttpOverrides.global = _ScriptedTransport(agency);
  try {
    await tester.runAsync(() async {
      await model.connect(_origin);
      await model.selectRoom(_room);
    });
    expect(model.connected, isTrue, reason: model.error);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: ListenableBuilder(
            listenable: model,
            builder: (_, _) => Column(
              children: [
                for (final agent in model.list('agents'))
                  AgencyAgentProfileButton(model: model, agent: agent),
              ],
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await exercise(model, agency);
  } finally {
    await tester.pumpWidget(const SizedBox());
    model.dispose();
    await tester.pump();
    HttpOverrides.global = previous;
  }
}

void main() {
  testWidgets(
    'the editor writes one versioned patch for a saved mock profile',
    (tester) async {
      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await _withAgency(tester, (model, agency) async {
        await _open(tester);
        expect(_value(tester, 'Agent name'), 'Analyst');
        expect(_value(tester, 'Role'), 'Researcher');
        await _enter(tester, 'Agent name', '  Evidence analyst  ');
        await _enter(tester, 'Role', '  Reviewer  ');
        await _enter(tester, 'Responsibilities', 'Check references.');
        await _enter(tester, 'Working context', 'Use the current discussion.');
        await _press(tester, find.byType(CheckboxListTile));
        await _saveProfile(tester, model);

        expect(agency.writes, hasLength(1));
        final patch = agency.writes.single;
        expect((patch.method, patch.path), ('PATCH', _profilePath));
        expect(patch.body, {
          'expectedVersion': 1,
          'label': 'Evidence analyst',
          'role': 'Reviewer',
          'responsibilities': 'Check references.',
          'context': 'Use the current discussion.',
          'enabled': false,
        });
        expect(model.list('agents').single['version'], 2);
        expect(model.list('agents').single['enabled'], isFalse);
        expect(find.byType(AlertDialog), findsNothing);
      });
    },
  );

  testWidgets('a stale patch retains the draft until explicit reload', (
    tester,
  ) async {
    await _withAgency(tester, (model, agency) async {
      await _open(tester);
      await _enter(tester, 'Agent name', 'Unsaved local draft');
      agency.changeSavedProfile();
      await _saveProfile(tester, model);

      expect(agency.writes.length, 1);
      expect(agency.writes.single.body['expectedVersion'], 1);
      expect(_value(tester, 'Agent name'), 'Unsaved local draft');
      expect(_save, findsOneWidget);
      expect(tester.widget<FilledButton>(_save).onPressed, isNull);
      await _press(tester, find.text('Reload saved profile'));
      expect(_value(tester, 'Agent name'), 'Saved on another client');
      expect(_value(tester, 'Role'), 'Updated role');
      expect(agency.writes.length, 1);

      await _enter(tester, 'Agent name', 'Reviewed replacement');
      await _saveProfile(tester, model);
      expect(agency.writes.map((call) => call.body['expectedVersion']), [1, 2]);
      expect(agency.writes.last.body['label'], 'Reviewed replacement');
      expect(find.byType(AlertDialog), findsNothing);
    });
  });

  for (final disconnect in [false, true]) {
    testWidgets(
      disconnect
          ? 'detaching the session retires the draft even at the same origin'
          : 'changing the workspace retires the old profile draft',
      (tester) async {
        await _withAgency(tester, (model, agency) async {
          await _open(tester);
          await _enter(tester, 'Working context', 'Private old-scope draft');
          final oldSave = tester.widget<FilledButton>(_save).onPressed!;

          if (disconnect) {
            model.clearConnection();
            oldSave();
            await tester.runAsync(() => model.connect(_origin));
          } else {
            await tester.runAsync(() async {
              final changing = model.selectRoom(_otherRoom);
              oldSave();
              await changing;
            });
          }
          await tester.pumpAndSettle();
          expect(agency.writes, isEmpty);
          expect(find.byType(AlertDialog), findsNothing);
          expect(find.text('Private old-scope draft'), findsNothing);
          await tester.runAsync(() => model.selectRoom(_room));
          await tester.pumpAndSettle();
          await _open(tester);
          expect(_value(tester, 'Working context'), 'Saved context');
        });
      },
    );
  }
}

class _Agency {
  final writes = <({String method, String path, Json body})>[];
  int _cursor = 0;
  Json _profile = {
    'id': _agent,
    'roomId': _room,
    'modelId': 'mock-alpha',
    'label': 'Analyst',
    'role': 'Researcher',
    'responsibilities': 'Read the record.',
    'context': 'Saved context',
    'enabled': true,
    'version': 1,
    'permissions': {'tools': 'human_approval'},
  };

  void changeSavedProfile() {
    _profile = {
      ..._profile,
      'label': 'Saved on another client',
      'role': 'Updated role',
      'version': 2,
    };
    _cursor++;
  }

  _Response respond(String method, Uri uri, List<int> bytes) {
    if (method == 'GET' && uri.path == '/api/state') {
      return _Response.json(200, {
        'protocolVersion': 1,
        'eventCursor': _cursor,
        'rooms': [
          {'id': _room, 'name': 'First workspace'},
          {'id': _otherRoom, 'name': 'Second workspace'},
        ],
        'models': [
          {'id': 'mock-alpha', 'provider': 'mock', 'enabled': true},
        ],
        'agents': [if (uri.queryParameters['roomId'] == _room) _profile],
        for (final key in [
          'threads',
          'messages',
          'runs',
          'approvals',
          'artifacts',
        ])
          key: [],
      });
    }
    final body = jsonDecode(utf8.decode(bytes)) as Json;
    writes.add((method: method, path: uri.path, body: body));
    if (method != 'PATCH' || uri.path != _profilePath) {
      return _Response.json(404, {'error': 'Unexpected test request'});
    }
    if (body['expectedVersion'] != _profile['version']) {
      return _Response.json(409, {
        'error': 'Agent profile changed. Refresh before saving again.',
      });
    }
    final changes = Map.of(body)..remove('expectedVersion');
    _profile = {
      ..._profile,
      ...changes,
      'version': (_profile['version'] as int) + 1,
    };
    _cursor++;
    return _Response.json(200, _profile);
  }
}

class _ScriptedTransport extends HttpOverrides {
  _ScriptedTransport(this.agency);
  final _Agency agency;

  @override
  HttpClient createHttpClient(SecurityContext? context) => _Client(agency);
}

class _Client extends Fake implements HttpClient {
  _Client(this.agency);
  final _Agency agency;
  StreamController<List<int>>? _live;

  _Response respond(String method, Uri uri, List<int> bytes) {
    if (method == 'GET' && uri.path == '/api/events') {
      final connection = StreamController<List<int>>();
      _live = connection;
      return _Response.events(connection.stream);
    }
    return agency.respond(method, uri, bytes);
  }

  @override
  Duration? connectionTimeout;
  @override
  Duration idleTimeout = const Duration(seconds: 10);
  @override
  Future<HttpClientRequest> openUrl(String method, Uri url) async =>
      _Request(this, method, url);
  @override
  Future<HttpClientRequest> getUrl(Uri url) => openUrl('GET', url);
  @override
  void close({bool force = false}) {
    final connection = _live;
    _live = null;
    if (connection != null) unawaited(connection.close());
  }
}

class _Headers extends Fake implements HttpHeaders {
  _Headers(this.contentType, {this.syncVersion});

  final String? syncVersion;
  final _values = <String, String>{};
  @override
  void set(String name, Object value, {bool preserveHeaderCase = false}) {
    _values[name] = value.toString();
  }

  @override
  String? value(String name) => this[name]?.single;

  @override
  ContentType? contentType;
  @override
  List<String>? operator [](String name) {
    if (name == HttpHeaders.contentTypeHeader && contentType != null) {
      return [contentType.toString()];
    }
    if (name == 'x-polyloquy-sync-version' && syncVersion != null) {
      return [syncVersion!];
    }
    final value = _values[name];
    return value == null ? null : [value];
  }
}

class _Request extends Fake implements HttpClientRequest {
  _Request(this.client, this.method, this.uri);
  final _Client client;
  @override
  final String method;
  @override
  final Uri uri;
  final _bytes = <int>[];

  @override
  final HttpHeaders headers = _Headers(null);
  @override
  bool followRedirects = false;
  @override
  void add(List<int> data) => _bytes.addAll(data);
  @override
  Future<HttpClientResponse> close() async {
    if (uri.queryParameters['view'] == 'native-v1') {
      expect(headers.value(HttpHeaders.rangeHeader), 'bytes=0-4194303');
      expect(headers.value(HttpHeaders.acceptEncodingHeader), 'identity');
    }
    return client.respond(method, uri, _bytes);
  }

  @override
  void abort([Object? exception, StackTrace? stackTrace]) {}
}

class _Response extends Stream<List<int>> implements HttpClientResponse {
  _Response(this.statusCode, this.headers, this._body);

  factory _Response.json(int status, Json body) => _Response(
    status,
    _Headers(ContentType.json),
    Stream.value(utf8.encode(jsonEncode(body))),
  );

  factory _Response.events(Stream<List<int>> body) => _Response(
    200,
    _Headers(ContentType('text', 'event-stream'), syncVersion: '1'),
    body,
  );

  @override
  final int statusCode;
  @override
  final HttpHeaders headers;
  final Stream<List<int>> _body;
  @override
  int get contentLength => -1;

  @override
  StreamSubscription<List<int>> listen(
    void Function(List<int>)? onData, {
    Function? onError,
    void Function()? onDone,
    bool? cancelOnError,
  }) => _body.listen(
    onData,
    onError: onError,
    onDone: onDone,
    cancelOnError: cancelOnError,
  );

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}
