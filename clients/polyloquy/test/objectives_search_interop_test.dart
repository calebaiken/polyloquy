import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_model.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/native_session.dart';

import 'auth_support.dart';

class _Installation {
  final NativeSession session;
  final AgencyApi api;

  _Installation(this.session) : api = AgencyApi.secure(session);

  static Future<_Installation> connect(Json device) async {
    final pairing = AgencyPairing.parse(
      jsonEncode(device['setup']),
      testLoopback: true,
    );
    final driver = FakeAuthDriver(pairing)
      ..onLogin = () async =>
          tokenFixture(pairing, access: device['access'] as String);
    final session = NativeSession(
      MemoryCredentials(),
      testLoopback: true,
      driverFactory: (_) => driver,
    );
    try {
      await session.login(pairing);
      return _Installation(session);
    } catch (_) {
      await session.dispose();
      rethrow;
    }
  }

  Future<void> close() async {
    api.close();
    await session.dispose();
  }
}

typedef _Phase = Future<Json> Function(String);

Future<void> _withAgencyFixture(Future<void> Function(_Phase) exercise) async {
  final child = await Process.start(
    'node',
    [
      '--max-old-space-size=128',
      '--import',
      'tsx',
      'clients/polyloquy/test/support/objectives_agency.mjs',
    ],
    workingDirectory: Directory.current.parent.parent.path,
    includeParentEnvironment: false,
    environment: {
      for (final key in [
        'SystemRoot',
        'WINDIR',
        'TEMP',
        'TMP',
        'PATH',
        'PATHEXT',
      ])
        if (Platform.environment[key] != null) key: Platform.environment[key]!,
    },
  );
  final output = StreamIterator(
    child.stdout.transform(utf8.decoder).transform(const LineSplitter()),
  );
  final errors = child.stderr
      .transform(utf8.decoder)
      .transform(const LineSplitter())
      .where(
        RegExp(r'^Native agency test fixture failed at line (\d+|unknown)\.$')
            .hasMatch,
      )
      .join(' ');
  Future<Json> phase(String command) async {
    child.stdin.writeln(command);
    await child.stdin.flush();
    if (!await output.moveNext().timeout(const Duration(seconds: 25)) ||
        output.current.length > 32768) {
      final diagnostic = await errors.timeout(
        const Duration(seconds: 2),
        onTimeout: () => '',
      );
      throw StateError(
        diagnostic.isNotEmpty
            ? diagnostic
            : 'Native agency fixture closed before phase "$command".',
      );
    }
    return jsonDecode(output.current) as Json;
  }

  try {
    await exercise(phase);
    await child.stdin.close();
    final exitCode = await child.exitCode.timeout(
      const Duration(seconds: 15),
      onTimeout: () {
        child.kill();
        return -1;
      },
    );
    expect(exitCode, 0, reason: await errors);
  } finally {
    await output.cancel();
    child.kill();
  }
}

Future<void> _poll(AgencyModel model, bool Function() ready) async {
  final stop = DateTime.now().add(const Duration(seconds: 12));
  while (!ready() && DateTime.now().isBefore(stop)) {
    await Future<void>.delayed(const Duration(milliseconds: 400));
    await model.refresh();
  }
  expect(ready(), isTrue, reason: model.error);
}

void main() {
  test(
    'enforces room-scoped search, idempotent objective create, evidence links, optimistic concurrency, and OIDC audit over paired sessions',
    () => _withAgencyFixture((phase) async {
      final setup = await phase('prepare');
      final owner = await _Installation.connect(setup['owner'] as Json);
      _Installation? peer;
      final ownerModel = AgencyModel(), peerModel = AgencyModel();

      try {
        peer = await _Installation.connect(setup['peer'] as Json);
        Future<String> create(String path, Json payload) async {
          final created =
              await owner.api.request(path, method: 'POST', body: payload)
                  as Json;
          return created['id'] as String;
        }

        final roomA = await create('/api/rooms', {'name': 'Primary Detector'});
        final threadA = await create('/api/rooms/$roomA/threads', {
          'title': 'Coincidence timing checks',
        });
        final agentA = await create('/api/rooms/$roomA/agents', {
          'label': 'Muon analyst',
          'modelId': 'mock-alpha',
        });

        final roomB = await create('/api/rooms', {'name': 'Isolated Archive'});
        final threadB = await create('/api/rooms/$roomB/threads', {
          'title': 'CANARY-A2-ALPHA foreign discussion',
        });

        await create('/api/threads/$threadA/runs', {
          'prompt': 'Verify CANARY-A2-ALPHA cooldown observation.',
          'mode': 'manual',
          'participants': [
            {'agentId': agentA},
          ],
          'limits': {'maxInvocations': 1, 'maxRetries': 0},
          'requestKey': 'd41b35f0-8028-4f2d-b98d-4900e7e5e001',
        });

        final seeded = await phase('wait-run');
        expect(seeded['roomId'], roomA);
        final runId = seeded['runId'] as String;
        final messageId = seeded['messageId'] as String;
        final foreignMessageId = seeded['foreignMessageId'] as String;

        for (final (model, session) in [
          (ownerModel, owner.session),
          (peerModel, peer.session),
        ]) {
          await model.connectSecure(session);
          await model.selectRoom(roomA);
          await model.selectThread(threadA);
          await _poll(
            model,
            () =>
                model.list('runs').any((r) => r['id'] == runId && r['state'] == 'completed') &&
                model.list('messages').any((m) => m['id'] == messageId),
          );
        }

        const createKey = 'a2222222-2222-4222-8222-222222222221';
        final links = <Json>[
          {'kind': 'run', 'id': runId, 'label': 'Primary run'},
          {'kind': 'message', 'id': messageId, 'label': 'Agent report'},
        ];
        final firstCreate = await ownerModel.createObjective(
          binding: ownerModel.agencyApi!,
          room: roomA,
          requestKey: createKey,
          title: 'CANARY-A2-ALPHA stabilization',
          description: 'Track cooldown coincidence checks.',
          status: 'open',
          threadId: threadA,
          ownerAgentId: agentA,
          links: links,
        );
        expect(firstCreate, ObjectiveSave.saved);
        expect(ownerModel.list('objectives'), hasLength(1));

        // Idempotent replay with the same requestKey creates no duplicate objective.
        final replayCreate = await ownerModel.createObjective(
          binding: ownerModel.agencyApi!,
          room: roomA,
          requestKey: createKey,
          title: 'CANARY-A2-ALPHA stabilization',
          description: 'Track cooldown coincidence checks.',
          status: 'open',
          threadId: threadA,
          ownerAgentId: agentA,
          links: links,
        );
        expect(replayCreate, ObjectiveSave.saved);
        expect(ownerModel.list('objectives'), hasLength(1));
        final objective = ownerModel.list('objectives').single;
        final objectiveId = objective['id'] as String;
        expect(objective['version'], 1);

        // Room-scoped paginated search returns roomA matches and never leaks roomB.
        final allHits = <Json>[];
        String? cursor;
        for (var page = 0; page < 5; page++) {
          final result = await ownerModel.searchRoomHistory(
            binding: ownerModel.agencyApi!,
            room: roomA,
            query: 'CANARY-A2-ALPHA',
            cursor: cursor,
            limit: 1,
          );
          expect(result, isNotNull);
          expect(result!['roomId'], roomA);
          if (page == 0) {
            expect(result['hasMore'], isTrue);
            expect(result['nextCursor'], isA<String>());
          }
          final pageHits = (result['hits'] as List)
              .map((item) => Map<String, dynamic>.from(item as Map))
              .toList(growable: false);
          allHits.addAll(pageHits);
          if (result['hasMore'] != true) break;
          cursor = result['nextCursor'] as String?;
          expect(cursor, isNotNull);
        }
        final hitIds = allHits.map((h) => h['id']).toSet();
        expect(allHits.length, greaterThanOrEqualTo(2));
        expect(hitIds, contains(objectiveId));
        expect(hitIds, isNot(contains(threadB)));
        expect(hitIds, isNot(contains(foreignMessageId)));

        // Peer updates v1 -> v2; stale owner edit v1 fails cleanly before reload + save v2 -> v3.
        await _poll(
          peerModel,
          () => peerModel.list('objectives').length == 1,
        );
        expect(peerModel.list('objectives').single['version'], 1);
        final peerSave = await peerModel.saveObjective(
          binding: peerModel.agencyApi!,
          room: roomA,
          objectiveId: objectiveId,
          expectedVersion: 1,
          title: 'CANARY-A2-ALPHA peer update',
          description: 'Updated on second enrolled device.',
          status: 'in_progress',
          threadId: threadA,
          ownerAgentId: agentA,
        );
        expect(peerSave, ObjectiveSave.saved);

        final staleOwnerSave = await ownerModel.saveObjective(
          binding: ownerModel.agencyApi!,
          room: roomA,
          objectiveId: objectiveId,
          expectedVersion: 1,
          title: 'Stale overwrite attempt',
          description: 'Must fail conflict.',
          status: 'blocked',
          blocker: 'Stale',
          threadId: threadA,
          ownerAgentId: agentA,
        );
        expect(staleOwnerSave, ObjectiveSave.stale);

        await _poll(
          ownerModel,
          () => ownerModel.list('objectives').firstOrNull?['version'] == 2,
        );
        expect(ownerModel.list('objectives').single['version'], 2);
        final finalOwnerSave = await ownerModel.saveObjective(
          binding: ownerModel.agencyApi!,
          room: roomA,
          objectiveId: objectiveId,
          expectedVersion: 2,
          title: 'CANARY-A2-ALPHA final verified',
          description: 'Verified after reloading peer update.',
          status: 'completed',
          threadId: threadA,
          ownerAgentId: agentA,
        );
        expect(finalOwnerSave, ObjectiveSave.saved);
        expect(ownerModel.list('objectives').single['version'], 3);

        final detail = await ownerModel.loadObjectiveDetail(
          binding: ownerModel.agencyApi!,
          room: roomA,
          objectiveId: objectiveId,
        );
        expect(detail, isNotNull);
        final evidence = (detail!['evidence'] as List)
            .map((e) => Map<String, dynamic>.from(e as Map))
            .toList(growable: false);
        expect(evidence, hasLength(2));
        expect(evidence.every((item) => item['missing'] == false), isTrue);
        expect(evidence.map((item) => item['id']).toSet(), {runId, messageId});

        expect(await phase('verify'), {
          'objectives': 1,
          'version': 3,
          'runs': 1,
          'jobs': 1,
          'audited': true,
        });
      } finally {
        ownerModel.dispose();
        peerModel.dispose();
        await owner.close();
        await peer?.close();
      }
    }),
    timeout: const Timeout(Duration(seconds: 80)),
  );
}
