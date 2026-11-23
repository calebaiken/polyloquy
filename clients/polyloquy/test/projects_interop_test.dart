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
      'clients/polyloquy/test/support/projects_agency.mjs',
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
    'binds approved local git repo, syncs idempotently, inspects untrusted file, links objective/search, and enforces OIDC concurrency',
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

        final roomA = await create('/api/rooms', {'name': 'Repo Detector'});
        final threadA = await create('/api/rooms/$roomA/threads', {
          'title': 'Check evidence',
        });

        for (final (model, session) in [
          (ownerModel, owner.session),
          (peerModel, peer.session),
        ]) {
          await model.connectSecure(session);
          await model.selectRoom(roomA);
          await model.selectThread(threadA);
          await _poll(model, () => model.connected && model.roomId == roomA);
        }

        const createKey = 'c3333333-3333-4333-8333-333333333331';
        final created = await ownerModel.createProjectBinding(
          binding: ownerModel.agencyApi!,
          room: roomA,
          requestKey: createKey,
          kind: 'local_git',
          target: repoPath,
          label: 'Demo Repo',
          allowedRefs: const ['main'],
        );
        expect(created, ProjectSave.saved);
        await _poll(
          ownerModel,
          () => ownerModel.list('projectBindings').length == 1,
        );
        expect(ownerModel.list('projectBindings'), hasLength(1));

        // Idempotent replay creates zero duplicate bindings.
        final replay = await ownerModel.createProjectBinding(
          binding: ownerModel.agencyApi!,
          room: roomA,
          requestKey: createKey,
          kind: 'local_git',
          target: repoPath,
          label: 'Demo Repo',
          allowedRefs: const ['main'],
        );
        expect(replay, ProjectSave.saved);
        await _poll(
          ownerModel,
          () => ownerModel.list('projectBindings').length == 1,
        );

        final binding = ownerModel.list('projectBindings').single;
        final bindingId = binding['id'] as String;
        expect(binding['version'], 1);

        // First sync imports revision evidence matching headSha; second sync is unchanged.
        final firstSync = await ownerModel.syncProjectBinding(
          binding: ownerModel.agencyApi!,
          room: roomA,
          bindingId: bindingId,
        );
        expect(firstSync, isNotNull);
        expect(firstSync!['revision'], headSha);
        expect(firstSync['created'], 1);
        expect(firstSync['updated'], 0);
        expect(firstSync['unchanged'], 0);
        await _poll(
          ownerModel,
          () => ownerModel.list('projectEvidence').length == 1,
        );

        final secondSync = await ownerModel.syncProjectBinding(
          binding: ownerModel.agencyApi!,
          room: roomA,
          bindingId: bindingId,
        );
        expect(secondSync!['created'], 0);
        expect(secondSync['updated'], 0);
        expect(secondSync['unchanged'], 1);

        // Bounded file inspection returns untrustedData: true and saves excerpt evidence.
        final inspection = await ownerModel.readProjectFile(
          binding: ownerModel.agencyApi!,
          room: roomA,
          bindingId: bindingId,
          path: 'README.md',
          saveEvidence: true,
        );
        expect(inspection, isNotNull);
        expect(inspection!['untrustedData'], isTrue);
        expect('${inspection['content']}', contains('CANARY-C-PROJECT'));
        await _poll(
          ownerModel,
          () => ownerModel.list('projectEvidence').length == 2,
        );

        // Link project_evidence into an A2 objective and query A2 scoped search.
        final revEvidence = ownerModel.list('projectEvidence').firstWhere(
          (e) => e['kind'] == 'revision',
        );
        final revEvidenceId = revEvidence['id'] as String;
        final objSave = await ownerModel.createObjective(
          binding: ownerModel.agencyApi!,
          room: roomA,
          requestKey: 'c4444444-4444-4444-8444-444444444441',
          title: 'Track repo evidence',
          description: 'Passive inspection only.',
          status: 'open',
          threadId: threadA,
          links: [
            {
              'kind': 'project_evidence',
              'id': revEvidenceId,
              'label': 'Head revision',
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
          room: roomA,
          objectiveId: objId,
        );
        expect(detail, isNotNull);
        final evidenceDetail = detail!['evidence'] as List;
        expect(evidenceDetail.single['missing'], isFalse);
        expect('${evidenceDetail.single['title']}', contains('[untrusted]'));

        final search = await ownerModel.searchRoomHistory(
          binding: ownerModel.agencyApi!,
          room: roomA,
          scope: 'project_evidence',
          query: 'CANARY-C-PROJECT',
        );
        expect(search, isNotNull);
        final hits = search!['hits'] as List;
        expect(hits.length, greaterThanOrEqualTo(1));
        expect(hits.first['kind'], 'project_evidence');
        expect('${hits.first['title']}', startsWith('[untrusted]'));

        // Peer updates v1 -> v2 (disabled); stale owner save returns ProjectSave.stale; reload + v2 -> v3.
        await _poll(
          peerModel,
          () => peerModel.list('projectBindings').length == 1,
        );
        final peerSave = await peerModel.saveProjectBinding(
          binding: peerModel.agencyApi!,
          room: roomA,
          bindingId: bindingId,
          expectedVersion: 1,
          state: 'disabled',
        );
        expect(peerSave, ProjectSave.saved);

        final staleOwner = await ownerModel.saveProjectBinding(
          binding: ownerModel.agencyApi!,
          room: roomA,
          bindingId: bindingId,
          expectedVersion: 1,
          state: 'disabled',
        );
        expect(staleOwner, ProjectSave.stale);

        await _poll(
          ownerModel,
          () => ownerModel.list('projectBindings').firstOrNull?['version'] == 2,
        );
        final finalOwner = await ownerModel.saveProjectBinding(
          binding: ownerModel.agencyApi!,
          room: roomA,
          bindingId: bindingId,
          expectedVersion: 2,
          state: 'active',
        );
        expect(finalOwner, ProjectSave.saved);

        expect(await phase('verify'), {
          'bindings': 1,
          'version': 3,
          'evidence': 2,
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
