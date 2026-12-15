import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_model.dart';

void main() {
  test('development origin guard rejects remote, ambiguous and credential-bearing origins', () {
    for (final address in [
      'https://example.com',
      'http://example.com:4317',
      'http://127.0.0.1',
      'http://user:secret@127.0.0.1:4317',
      'http://127.0.0.1:4317/other',
      'http://127.0.0.1:4317/?token=secret',
    ]) {
      expect(() => AgencyApi(address), throwsA(isA<AgencyException>()));
    }
    final api = AgencyApi('http://127.0.0.1:4317');
    api.close();
  });

  test(
    'native view scopes run details and accepts an older full server',
    () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      final api = AgencyApi('http://127.0.0.1:${server.port}');
      final snapshot = <String, dynamic>{
        'protocolVersion': 1,
        'eventCursor': 42,
        for (final key in [
          'rooms',
          'threads',
          'agents',
          'messages',
          'models',
          'approvals',
          'artifacts',
          'usage',
          'jobs',
        ])
          key: [],
        'runs': [
          {'roomId': 'r', 'threadId': 't', 'id': 'active'},
          {'roomId': 'r', 'threadId': 'other', 'id': 'archive'},
        ],
      };
      final requests = <Uri>[];
      final listener = server.listen((request) async {
        requests.add(request.uri);
        request.response.headers.contentType = ContentType.json;
        request.response.write(jsonEncode(snapshot));
        await request.response.close();
      });
      Future<Json> read({String thread = 't'}) =>
          api.snapshot(roomId: 'r', threadId: thread, nativeView: true);
      try {
        final sibling = {'roomId': 'r', 'runId': 'archive', 'id': 'item'};
        snapshot['artifacts'] = [sibling];
        expect(await read(), snapshot);
        expect(requests.single.queryParameters['view'], 'native-v1');
        snapshot['artifacts'] = [];
        snapshot['view'] = 'native-v1';
        expect(await read(), snapshot);
        for (final key in ['artifacts', 'usage', 'approvals', 'jobs']) {
          for (final id in ['archive', 'unknown']) {
            snapshot[key] = [
              {...sibling, 'runId': id, 'state': 'pending'},
            ];
            await expectLater(read(), throwsA(isA<AgencyException>()));
          }
          snapshot[key] = [
            {...sibling, 'runId': 'active', 'state': 'pending'},
          ];
          expect(await read(), snapshot);
          await expectLater(read(thread: ''), throwsA(isA<AgencyException>()));
          snapshot[key] = [];
        }
        snapshot['approvals'] = [
          {...sibling, 'runId': 'active', 'state': 'executed'},
        ];
        await expectLater(read(), throwsA(isA<AgencyException>()));
        snapshot['approvals'] = [];
        final runs = snapshot['runs'] as List;
        runs.add(runs.first);
        await expectLater(read(), throwsA(isA<AgencyException>()));
        runs.removeLast();
        await expectLater(
          api.snapshot(roomId: 'r', threadId: 't'),
          throwsA(isA<AgencyException>()),
        );
        expect(requests.last.queryParameters.containsKey('view'), isFalse);
        snapshot['view'] = 'native-v2';
        await expectLater(
          read(),
          throwsA(
            isA<AgencyException>().having((e) => e.status, 'status', 406),
          ),
        );
      } finally {
        api.close();
        await server.close(force: true);
        await listener.cancel();
      }
    },
  );

  test('sync advertises v1 and accepts legacy or negotiated responses', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final requests = <({String method, Uri uri})>[];
    var declaresSnapshotVersion = false;
    Object? snapshotVersion;
    var streamVersions = <String>[];
    var streamStatus = HttpStatus.ok;
    var snapshotStatus = HttpStatus.ok;
    final snapshot = {
      'eventCursor': 9,
      for (final key in [
        'rooms',
        'threads',
        'agents',
        'messages',
        'runs',
        'models',
        'approvals',
        'artifacts',
      ])
        key: [],
    };
    final listener = server.listen((request) async {
      requests.add((method: request.method, uri: request.uri));
      final response = request.response;
      if (request.uri.path == '/api/events') {
        response.statusCode = streamStatus;
        response.headers.contentType = ContentType('text', 'event-stream');
        for (final version in streamVersions) {
          response.headers.add('X-Polyloquy-Sync-Version', version);
        }
        response.write(
          'id: 10\ndata: {"id":10,"roomId":"room","type":"run.updated"}\n\n',
        );
      } else if (snapshotStatus == HttpStatus.notAcceptable) {
        response.statusCode = snapshotStatus;
        response.headers.contentType = ContentType.html;
        response.write('<html>Unsupported response</html>');
      } else {
        response.headers.contentType = ContentType.json;
        response.write(
          jsonEncode({
            ...snapshot,
            if (declaresSnapshotVersion) 'protocolVersion': snapshotVersion,
          }),
        );
      }
      await response.close();
    });

    final api = AgencyApi('http://127.0.0.1:${server.port}');
    final unsupported = throwsA(
      isA<AgencyException>()
          .having((error) => error.status, 'status', HttpStatus.notAcceptable)
          .having(
            (error) => error.message,
            'message',
            'Unsupported synchronization protocol version',
          ),
    );
    try {
      Future<Json> readSnapshot() => api.snapshot(roomId: 'room', threadId: 't');
      expect(await readSnapshot(), snapshot);
      declaresSnapshotVersion = true;
      snapshotVersion = 1;
      expect(await readSnapshot(), {...snapshot, 'protocolVersion': 1});
      snapshotVersion = 1.0;
      expect(await readSnapshot(), {...snapshot, 'protocolVersion': 1.0});
      for (final version in [null, '1', 1.5, 2]) {
        snapshotVersion = version;
        await expectLater(readSnapshot(), unsupported);
      }
      snapshotStatus = HttpStatus.notAcceptable;
      await expectLater(readSnapshot(), unsupported);

      for (final versions in const <List<String>>[[], ['1']]) {
        streamVersions = versions;
        expect(await api.events('room', 9).toList(), [10]);
      }
      for (final versions in const [
        ['2'],
        ['01'],
        ['1', '1'],
      ]) {
        streamVersions = versions;
        final received = <int>[];
        await expectLater(
          api.events('room', 9).map((event) {
            received.add(event);
            return event;
          }).toList(),
          unsupported,
        );
        expect(received, isEmpty);
      }
      streamStatus = HttpStatus.notAcceptable;
      streamVersions = ['1'];
      await expectLater(api.events('room', 9).toList(), unsupported);

      expect(requests, hasLength(14));
      for (final request in requests) {
        expect(request.method, 'GET');
        expect(request.uri.queryParametersAll['protocolVersion'], ['1']);
        expect(request.uri.queryParameters['roomId'], 'room');
        if (request.uri.path == '/api/state') {
          expect(request.uri.queryParameters['threadId'], 't');
        } else {
          expect(request.uri.path, '/api/events');
          expect(request.uri.queryParameters['after'], '9');
        }
      }
    } finally {
      api.close();
      await server.close(force: true);
      await listener.cancel();
    }
  });

  test('snapshot and stream reject foreign scope and malformed frames without mutation', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final listener = server.listen((request) async {
      if (request.uri.path == '/api/events') {
        request.response.headers.contentType = ContentType(
          'text',
          'event-stream',
        );
        request.response.write(
          'id: 2\ndata: ${jsonEncode({'id': 2, 'roomId': 'foreign', 'type': 'run.updated'})}\n\n',
        );
      } else {
        request.response.headers.contentType = ContentType.json;
        request.response.write(
          jsonEncode({
            'eventCursor': 1,
            'rooms': [],
            'models': [],
            'threads': [],
            'agents': [],
            'messages': [
              {'id': 'x', 'roomId': 'foreign', 'threadId': 't'},
            ],
            'runs': [],
            'approvals': [],
            'artifacts': [],
          }),
        );
      }
      await request.response.close();
    });
    final api = AgencyApi('http://127.0.0.1:${server.port}');
    try {
      await expectLater(
        api.snapshot(roomId: 'room', threadId: 't'),
        throwsA(isA<AgencyException>()),
      );
      await expectLater(
        api.events('room', 0).toList(),
        throwsA(isA<AgencyException>()),
      );
      await expectLater(
        api.request('http://elsewhere/api/state'),
        throwsA(isA<AgencyException>()),
      );
    } finally {
      api.close();
      await listener.cancel();
      await server.close(force: true);
    }
  });

  test('a quiet event stream cancels promptly while ordinary API access stays usable', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final connected = Completer<void>();
    final listener = server.listen((request) async {
      if (request.uri.path == '/api/events') {
        request.response.headers.contentType = ContentType(
          'text',
          'event-stream',
        );
        request.response.done.catchError((Object _) {});
        request.response.write(': quiet connection\n\n');
        await request.response.flush();
        connected.complete();
      } else {
        request.response.headers.contentType = ContentType.json;
        request.response.write(jsonEncode({'ok': true}));
        await request.response.close();
      }
    });
    final api = AgencyApi('http://127.0.0.1:${server.port}');
    final stream = api.events('room', 0).listen((_) {}, onError: (Object _) {});
    try {
      await connected.future.timeout(const Duration(seconds: 5));
      await stream.cancel().timeout(const Duration(seconds: 2));
      expect(await api.request('/api/health'), {'ok': true});
    } finally {
      api.close();
      await server.close(force: true);
      await listener.cancel();
    }
  });

  test(
    'event heartbeats keep a connection live until its response goes silent',
    () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      final connected = Completer<HttpResponse>();
      final listener = server.listen((request) async {
        final response = request.response;
        if (request.uri.path == '/api/events') {
          response.bufferOutput = false;
          response.headers.contentType = ContentType('text', 'event-stream');
          response.done.catchError((Object _) {});
          response.write(
            'id: 1\ndata: {"id":1,"roomId":"room","type":"ready"}\n\n',
          );
          await response.flush();
          connected.complete(response);
        } else {
          response.headers.contentType = ContentType.json;
          response.write(jsonEncode({'ok': true}));
          await response.close();
        }
      });
      final api = AgencyApi('http://127.0.0.1:${server.port}');
      final events = StreamIterator(
        api.events('room', 0, idleTimeout: const Duration(seconds: 1)),
      );
      try {
        expect(
          await events.moveNext().timeout(const Duration(seconds: 5)),
          isTrue,
        );
        expect(events.current, 1);
        final response = await connected.future;
        final next = expectLater(
          events.moveNext().timeout(const Duration(seconds: 5)),
          completion(isTrue),
        );
        // Heartbeats span more than one idle period without making a new event.
        for (var count = 0; count < 6; count++) {
          await Future<void>.delayed(const Duration(milliseconds: 200));
          response.write(': heartbeat\n\n');
          await response.flush();
        }
        response.write(
          'id: 2\ndata: {"id":2,"roomId":"room","type":"next"}\n\n',
        );
        await response.flush();
        await next;
        expect(events.current, 2);

        await expectLater(
          events.moveNext().timeout(const Duration(seconds: 5)),
          throwsA(
            isA<AgencyException>().having(
              (error) => error.message,
              'message',
              'Live event stream is idle',
            ),
          ),
        );
        expect(await api.request('/api/health'), {'ok': true});
      } finally {
        await events.cancel();
        api.close();
        await server.close(force: true);
        await listener.cancel();
      }
    },
  );

  test('event byte limits reject an unterminated line before line decoding can grow without bound', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final listener = server.listen((request) async {
      request.response.headers.contentType = ContentType(
        'text',
        'event-stream',
      );
      request.response.done.catchError((Object _) {});
      final chunk = List<int>.filled(64 * 1024, 120);
      try {
        for (var i = 0; i < 65; i++) {
          request.response.add(chunk);
          await request.response.flush();
        }
      } catch (_) {
        /* The client intentionally aborts the oversized stream. */
      }
    });
    final api = AgencyApi('http://127.0.0.1:${server.port}');
    try {
      await expectLater(
        api.events('room', 0).first.timeout(const Duration(seconds: 5)),
        throwsA(isA<AgencyException>()),
      );
    } finally {
      api.close();
      await server.close(force: true);
      await listener.cancel();
    }
  });

  test('immediate stream cancellation finishes before connection or response headers arrive', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final listener = server.listen((request) {
      request.response.done.catchError((Object _) {});
    });
    final api = AgencyApi('http://127.0.0.1:${server.port}');
    try {
      for (var i = 0; i < 30; i++) {
        final subscription = api
            .events('room', 0)
            .listen((_) {}, onError: (Object _) {});
        if (i.isOdd) await Future<void>.delayed(Duration.zero);
        await subscription.cancel().timeout(const Duration(seconds: 2));
      }
    } finally {
      api.close();
      await server.close(force: true);
      await listener.cancel();
    }
  });

  test('whole agency close terminates streams while opening without waiting for headers', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final listener = server.listen((request) {
      request.response.done.catchError((Object _) {});
    });
    try {
      for (final waitTurn in [false, true]) {
        final api = AgencyApi('http://127.0.0.1:${server.port}');
        final done = Completer<void>();
        final errors = <Object>[];
        final subscription = api
            .events('room', 0)
            .listen((_) {}, onError: errors.add, onDone: done.complete);
        if (waitTurn) await Future<void>.delayed(Duration.zero);
        api.close();
        await done.future.timeout(const Duration(seconds: 2));
        await subscription.cancel();
        expect(errors, isEmpty);
      }
    } finally {
      await server.close(force: true);
      await listener.cancel();
    }
  });

  test('closing an active or paused event connection is safe and cancellation finishes', () async {
    for (final paused in [false, true]) {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      final first = Completer<void>();
      final listener = server.listen((request) async {
        request.response.bufferOutput = false;
        request.response.headers.contentType = ContentType(
          'text',
          'event-stream',
        );
        request.response.done.catchError((Object _) {});
        request.response.write(
          'id: 1\ndata: {"id":1,"roomId":"room","type":"ready"}\n\n',
        );
        await request.response.flush();
      });
      final api = AgencyApi('http://127.0.0.1:${server.port}');
      final subscription = api.events('room', 0).listen((_) {
        if (!first.isCompleted) first.complete();
      }, onError: (Object _) {});
      try {
        await first.future.timeout(const Duration(seconds: 5));
        if (paused) subscription.pause();
        expect(api.close, returnsNormally);
        await subscription.cancel().timeout(const Duration(seconds: 2));
      } finally {
        api.close();
        await server.close(force: true);
        await listener.cancel();
      }
    }
  });

  test('Dart clients interoperate with the actual independent Node/SQLite runtime, converge after both close and retry one execution', () async {
    final appRoot = Directory.current.parent.parent.absolute;
    final entry = File('${appRoot.path}/dist/server/main.js');
    expect(
      entry.existsSync(),
      isTrue,
      reason: 'Build the existing TypeScript server first',
    );
    final temp = await Directory.systemTemp.createTemp('polyloquy-dart-');
    final portProbe = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
    final port = portProbe.port;
    await portProbe.close();
    final env = <String, String>{
      'FORUM_DATA_DIR': temp.path,
      'FORUM_PORT': '$port',
      'NODE_OPTIONS': '',
    };
    for (final name in [
      'SystemRoot',
      'WINDIR',
      'TEMP',
      'TMP',
      'PATH',
      'PATHEXT',
      'ComSpec',
    ]) {
      if (Platform.environment[name] != null) {
        env[name] = Platform.environment[name]!;
      }
    }
    final process = await Process.start(
      'node',
      ['--max-old-space-size=96', entry.path],
      workingDirectory: appRoot.path,
      environment: env,
      includeParentEnvironment: false,
    );
    var diagnostic = '';
    final output = process.stdout.transform(utf8.decoder).listen((text) {
      diagnostic = (diagnostic + text).substring(
        0,
        (diagnostic + text).length.clamp(0, 2000),
      );
    });
    final errors = process.stderr.transform(utf8.decoder).listen((_) {});
    var desktop = AgencyApi('http://127.0.0.1:$port');
    var mobile = AgencyApi('http://127.0.0.1:$port');
    AgencyModel? desktopModel;
    try {
      final deadline = DateTime.now().add(const Duration(seconds: 15));
      while (true) {
        try {
          await desktop.snapshot();
          break;
        } catch (_) {
          if (DateTime.now().isAfter(deadline)) {
            fail('Owned server did not start: $diagnostic');
          }
          await Future<void>.delayed(const Duration(milliseconds: 50));
        }
      }
      final room = await desktop.request(
        '/api/rooms',
        method: 'POST',
        body: {'name': 'Dart client interoperability'},
      ) as Json;
      final roomId = room['id'] as String;
      final thread = await desktop.request(
        '/api/rooms/$roomId/threads',
        method: 'POST',
        body: {'title': 'Shared installed-client contract'},
      ) as Json;
      final threadId = thread['id'] as String;
      final agent = await desktop.request(
        '/api/rooms/$roomId/agents',
        method: 'POST',
        body: {'modelId': 'mock-alpha', 'label': 'Dart agency researcher'},
      ) as Json;
      final models = await desktop.request('/api/models') as List;
      final model = Map<String, dynamic>.from(
        models.firstWhere((item) => item['id'] == 'mock-alpha') as Map,
      );
      model.remove(
        'credentialConfigured',
      ); // Read-only credential status is not writable metadata.
      model['latencyMs'] = 1800;
      await desktop.request(
        '/api/models/mock-alpha',
        method: 'PUT',
        body: model,
      );
      desktop.close();
      final workspace = AgencyModel();
      desktopModel = workspace;
      await workspace.connect('http://127.0.0.1:$port');
      desktop = workspace.agencyApi!;
      await workspace.selectRoom(roomId);
      await workspace.selectThread(threadId);
      final before = workspace.snapshot;
      final streamEvent = mobile
          .events(roomId, before['eventCursor'] as int)
          .first;
      const prompt =
          'Verify shared native transport without live model billing';
      workspace.selectAgent(agent['id'] as String);
      workspace.setDraft(prompt);
      expect(workspace.canSubmit, isTrue);
      await workspace.submit();
      expect(workspace.error, isEmpty);
      expect(workspace.notice, startsWith('Run admitted.'));
      expect(workspace.hasPendingSubmission, isFalse);
      expect(workspace.draft, isEmpty);
      final admitted = await desktop.snapshot(
        roomId: roomId,
        threadId: threadId,
      );
      final run = rows(admitted, 'runs').single;
      expect(run['requestKey'], matches(RegExp(r'^[0-9a-f]{40}$')));
      expect(run['state'], anyOf('queued', 'running'));
      // Recover the command key from the independent server snapshot. The
      // server fingerprints this entire command when checking a replay.
      final command = <String, dynamic>{
        'requestKey': run['requestKey'],
        'prompt': prompt,
        'mode': 'manual',
        'participants': [
          {'agentId': agent['id'], 'expectedMockVersion': agent['version']},
        ],
        'limits': {'maxInvocations': 1, 'maxRetries': 0},
      };
      expect(
        await streamEvent.timeout(const Duration(seconds: 5)),
        greaterThan(before['eventCursor'] as int),
      );
      workspace.dispose();
      desktopModel = null;
      mobile.close();
      await expectLater(desktop.snapshot(), throwsA(isA<AgencyException>()));
      await expectLater(mobile.snapshot(), throwsA(isA<AgencyException>()));
      await Future<void>.delayed(const Duration(seconds: 3));
      desktop = AgencyApi('http://127.0.0.1:$port');
      mobile = AgencyApi('http://127.0.0.1:$port');
      final first = await desktop.snapshot(roomId: roomId, threadId: threadId);
      final second = await mobile.snapshot(roomId: roomId, threadId: threadId);
      expect(first, equals(second));
      expect(rows(first, 'runs').single['state'], 'completed');
      expect(rows(first, 'runs').single['invocations'], 1);
      final retried = await desktop.request(
        '/api/threads/$threadId/runs',
        method: 'POST',
        body: command,
      ) as Json;
      expect(retried['id'], run['id']);
      expect(
        rows(
          await desktop.snapshot(roomId: roomId, threadId: threadId),
          'runs',
        ).length,
        1,
      );
      expect(
        rows(
          first,
          'messages',
        ).where((message) => message['origin'] == 'agent').single['agentId'],
        agent['id'],
      );
    } finally {
      desktopModel?.dispose();
      desktop.close();
      mobile.close();
      process.kill();
      await process.exitCode.timeout(
        const Duration(seconds: 5),
        onTimeout: () {
          process.kill(ProcessSignal.sigkill);
          return -1;
        },
      );
      await output.cancel();
      await errors.cancel();
      expect(
        temp.uri.pathSegments.where((part) => part.isNotEmpty).last,
        startsWith('polyloquy-dart-'),
      );
      expect(
        temp.absolute.path.startsWith(
          Directory.systemTemp.absolute.path + Platform.pathSeparator,
        ),
        isTrue,
      );
      await temp.delete(recursive: true);
    }
  }, timeout: const Timeout(Duration(seconds: 60)));
}
