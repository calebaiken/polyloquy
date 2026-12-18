// Two independent Flutter engines in the isolated HTTPS control rehearsal.
// Synthetic grants arrive through stdin. No installed vault is opened.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_model.dart';
import 'package:polyloquy/agency_pairing.dart' show isAgencyUuid;

import '../../../scripts/support/https-client.dart' show LoopbackGrant;
import 'windows_queue.dart' show check, signal, until;

Future<void> exercise() async {
  final input = StreamIterator(
    stdin.transform(utf8.decoder).transform(const LineSplitter()),
  );
  Future<Json> read() async {
    check(await input.moveNext() && input.current.length < 16384);
    return jsonDecode(input.current) as Json;
  }

  final config = await read();
  final grant = LoopbackGrant(config);
  final room = config['room'] as String;
  final thread = config['thread'] as String;
  final runId = config['run'] as String;
  check(Platform.isWindows && [room, thread, runId].every(isAgencyUuid));
  check(
    grant.pairing.platform == 'windows' &&
        grant.pairing.origin.scheme == 'https' &&
        grant.pairing.issuer.scheme == 'https' &&
        !grant.pairing.testLoopback,
  );
  SecurityContext.defaultContext.setTrustedCertificatesBytes(
    utf8.encode(config['cert'] as String),
  );
  final model = AgencyModel();
  try {
    await model.connectSecure(grant);
    grant.pairing.verifySession(await model.agencyApi!.request('/api/session'));
    await model.selectRoom(room);
    await model.selectThread(thread);
    final box = model.inbox;
    await box.open(direction: 'outbox');
    Json run() => model.list('runs').single;
    Future<void> observe() async {
      await until(
        () =>
            model.connected &&
            !model.refreshing &&
            !box.busy &&
            box.items.isNotEmpty,
      );
      final task = box.items.single.deliveries.single.task!;
      final revision = run()['controlRevision'];
      check(
        run()['id'] == runId &&
            task.runId == runId &&
            isAgencyUuid(revision) &&
            task.controlRevision == revision &&
            task.state == run()['state'] &&
            grant.rejected == null,
      );
      await signal({'state': task.state, 'revision': revision});
    }

    await observe();
    while (true) {
      final action = (await read())['action'];
      if (action == 'end') return;
      if (action == 'read') {
        await model.refresh();
        await observe();
      } else if (action == 'staleTask') {
        final task = box.items.single.deliveries.single.task!;
        check(box.canControl(task, 'resume'));
        await box.control(task, 'resume');
        await signal({'refused': box.error.contains('Task changed')});
      } else if (action == 'staleRun') {
        await model.control(runId, 'cancel');
        await signal({'refused': model.error.contains('Run changed')});
      } else {
        check(action == 'cycle' || action == 'cancel');
        if (action == 'cycle') {
          await model.control(runId, 'resume');
          check(model.error.isEmpty && run()['state'] == 'waiting_approval');
          await model.control(runId, 'pause');
        } else {
          await model.control(runId, 'cancel');
        }
        check(model.error.isEmpty);
        await observe();
      }
    }
  } finally {
    model.dispose();
  }
}

Future<void> main() async {
  try {
    await exercise().timeout(const Duration(seconds: 65));
    await signal({'done': true});
    exit(0);
  } catch (_, trace) {
    final lines = RegExp(r'windows_(?:controls|queue)\.dart:(\d+)')
        .allMatches('$trace')
        .take(4)
        .map((m) => m[1])
        .toList();
    await signal({'failed': lines});
    exit(1);
  }
}
