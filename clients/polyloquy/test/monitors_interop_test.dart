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
      'clients/polyloquy/test/support/monitors_agency.mjs',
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
        'Path',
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
        RegExp(r'^Native monitor test fixture failed at line (\d+|unknown)\.$')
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
            : 'Native monitor fixture closed before phase "$command".',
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
    'creates bounded monitor, stays quiet on unchanged repo, proposes on commit, delivers passively, and enforces OIDC concurrency',
    () => _withAgencyFixture((phase) async {
      final setup = await phase('prepare');
      final repoPath = setup['repoPath'] as String;
      final headSha = setup['headSha'] as String;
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

        final roomId = await create('/api/rooms', {'name': 'Monitor Lab'});
        final threadId = await create('/api/rooms/$roomId/threads', {
          'title': 'Alerts thread',
        });
        final agentId = await create('/api/rooms/$roomId/agents', {
          'modelId': 'mock-alpha',
          'label': 'Researcher',
          'role': 'analyst',
        });

        for (final (model, session) in [
          (ownerModel, owner.session),
          (peerModel, peer.session),
        ]) {
          await model.connectSecure(session);
          await model.selectRoom(roomId);
          await model.selectThread(threadId);
          await _poll(model, () => model.connected && model.roomId == roomId);
        }

        final bindingSave = await ownerModel.createProjectBinding(
          binding: ownerModel.agencyApi!,
          room: roomId,
          requestKey: 'd1111111-1111-4111-8111-111111111111',
          kind: 'local_git',
          target: repoPath,
          label: 'Monitor Repo',
          allowedRefs: const ['main'],
        );
        expect(bindingSave, ProjectSave.saved);
        await _poll(
          ownerModel,
          () => ownerModel.list('projectBindings').length == 1,
        );
        final bindingId =
            ownerModel.list('projectBindings').single['id'] as String;

        final synced = await ownerModel.syncProjectBinding(
          binding: ownerModel.agencyApi!,
          room: roomId,
          bindingId: bindingId,
        );
        expect(synced?['revision'], headSha);

        final monitorSave = await ownerModel.createProjectMonitor(
          binding: ownerModel.agencyApi!,
          room: roomId,
          requestKey: 'd2222222-2222-4222-8222-222222222221',
          bindingId: bindingId,
          threadId: threadId,
          targetAgentId: agentId,
          label: 'Detector Watch',
          ref: 'main',
          intervalSeconds: 30,
          cooldownSeconds: 0,
          timezone: 'America/New_York',
          maxProposalsPerDay: 5,
          maxBudgetUsdPerDay: 1.0,
        );
        expect(monitorSave, MonitorSave.saved);
        await _poll(
          ownerModel,
          () => ownerModel.list('projectMonitors').length == 1,
        );
        final monitorId =
            ownerModel.list('projectMonitors').single['id'] as String;

        // Check #1 produces untrusted initial_snapshot proposal.
        final check1 = await ownerModel.checkProjectMonitor(
          binding: ownerModel.agencyApi!,
          room: roomId,
          monitorId: monitorId,
        );
        expect(check1, isNotNull);
        expect(check1!['outcome'], 'proposed');
        expect((check1['proposal'] as Json)['reason'], 'initial_snapshot');
        expect((check1['proposal'] as Json)['untrustedData'], isTrue);

        // Check #2 on unchanged repo stays quiet (consecutiveQuietChecks == 1).
        final check2 = await ownerModel.checkProjectMonitor(
          binding: ownerModel.agencyApi!,
          room: roomId,
          monitorId: monitorId,
        );
        expect(check2!['outcome'], 'quiet');
        expect((check2['monitor'] as Json)['consecutiveQuietChecks'], 1);

        // Commit a new finding, check again -> revision_changed proposal.
        final commitRes = await phase('commit');
        final nextSha = commitRes['nextSha'] as String;
        final check3 = await ownerModel.checkProjectMonitor(
          binding: ownerModel.agencyApi!,
          room: roomId,
          monitorId: monitorId,
        );
        expect(check3!['outcome'], 'proposed');
        final prop2 = check3['proposal'] as Json;
        expect(prop2['reason'], 'revision_changed');
        expect(prop2['revision'], nextSha);

        await _poll(
          ownerModel,
          () => ownerModel.list('monitorProposals').length == 2,
        );

        // Operator explicitly delivers revision_changed proposal passively to Inbox.
        final decideOutcome = await ownerModel.decideMonitorProposal(
          binding: ownerModel.agencyApi!,
          room: roomId,
          proposalId: prop2['id'] as String,
          expectedVersion: prop2['version'] as int,
          decision: 'deliver',
        );
        expect(decideOutcome, MonitorSave.saved);
        await _poll(
          ownerModel,
          () =>
              ownerModel
                  .list('monitorProposals')
                  .firstWhere((p) => p['id'] == prop2['id'])['state'] ==
              'delivered',
        );

        // Peer pauses v1 -> v2; stale owner update at v1 returns MonitorSave.stale.
        await _poll(
          peerModel,
          () => peerModel.list('projectMonitors').length == 1,
        );
        final peerPause = await peerModel.updateProjectMonitor(
          binding: peerModel.agencyApi!,
          room: roomId,
          monitorId: monitorId,
          expectedVersion: 1,
          state: 'paused',
        );
        expect(peerPause, MonitorSave.saved);

        final staleOwner = await ownerModel.updateProjectMonitor(
          binding: ownerModel.agencyApi!,
          room: roomId,
          monitorId: monitorId,
          expectedVersion: 1,
          state: 'disabled',
        );
        expect(staleOwner, MonitorSave.stale);

        // Link a monitor proposal into an A2 objective and query monitor_proposals search.
        final objSave = await ownerModel.createObjective(
          binding: ownerModel.agencyApi!,
          room: roomId,
          requestKey: 'd3333333-3333-4333-8333-333333333331',
          title: 'Review detector alert',
          description: 'Passive proposal inspection.',
          status: 'open',
          threadId: threadId,
          links: [
            {
              'kind': 'monitor_proposal',
              'id': prop2['id'],
              'label': 'Monitor revision',
            },
          ],
        );
        expect(objSave, ObjectiveSave.saved);
        await _poll(
          ownerModel,
          () => ownerModel.list('objectives').length == 1,
        );
        final objId = ownerModel.list('objectives').single['id'] as String;
        final detail = await ownerModel.loadObjectiveDetail(
          binding: ownerModel.agencyApi!,
          room: roomId,
          objectiveId: objId,
        );
        expect(detail, isNotNull);
        final evidenceDetail = detail!['evidence'] as List;
        expect(evidenceDetail.single['kind'], 'monitor_proposal');
        expect(evidenceDetail.single['missing'], isFalse);
        expect('${evidenceDetail.single['title']}', contains('[untrusted]'));

        final search = await ownerModel.searchRoomHistory(
          binding: ownerModel.agencyApi!,
          room: roomId,
          scope: 'monitor_proposals',
          query: 'Detector Watch',
        );
        expect(search, isNotNull);
        final hits = search!['hits'] as List;
        expect(hits.length, greaterThanOrEqualTo(1));
        expect(hits.first['kind'], 'monitor_proposal');
        expect('${hits.first['title']}', startsWith('[untrusted]'));

        expect(await phase('verify'), {
          'monitors': 1,
          'proposals': 2,
          'communications': 1,
          'objectives': 1,
          'runs': 0,
          'jobs': 0,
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
