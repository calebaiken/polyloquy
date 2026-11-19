import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_inbox.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/native_session.dart';

import 'auth_support.dart';

class _Installation {
  final NativeSession session;
  final AgencyApi api;
  final inbox = AgencyInbox();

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

  Future<void> bind(String room, String thread) async {
    final snapshot = await api.snapshot(roomId: room, threadId: thread);
    inbox.bind(
      api,
      roomId: room,
      threadId: thread,
      agents: rows(snapshot, 'agents'),
      models: rows(snapshot, 'models'),
      connected: true,
    );
  }

  Future<void> close() async {
    inbox.dispose();
    api.close();
    await session.dispose();
  }
}

void main() {
  test('Two authorized native inboxes recover one durable result after both disconnect', () async {
    final child = await Process.start(
      'node',
      [
        '--max-old-space-size=128',
        '--import',
        'tsx',
        'clients/polyloquy/test/support/inbox_agency.mjs',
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
          if (Platform.environment[key] != null)
            key: Platform.environment[key]!,
      },
    );
    final output = StreamIterator(
      child.stdout.transform(utf8.decoder).transform(const LineSplitter()),
    );
    final errors = child.stderr.drain<void>();
    Future<Json> phase(String command) async {
      child.stdin.writeln(command);
      await child.stdin.flush();
      if (!await output.moveNext().timeout(const Duration(seconds: 25)) ||
          output.current.length > 32768) {
        throw StateError('Inbox fixture stopped at $command.');
      }
      return jsonDecode(output.current) as Json;
    }

    _Installation? author, recipient;
    try {
      final setup = await phase('prepare');
      author = await _Installation.connect(setup['owner'] as Json);
      recipient = await _Installation.connect(setup['peer'] as Json);
      final room =
          (await author.api.request(
                '/api/rooms',
                method: 'POST',
                body: {'name': 'Inbox lab'},
              ) as Json)['id']
              as String;
      final thread =
          (await author.api.request(
                '/api/rooms/$room/threads',
                method: 'POST',
                body: {'title': 'Research requests'},
              ) as Json)['id']
              as String;
      final agent =
          (await author.api.request(
                '/api/rooms/$room/agents',
                method: 'POST',
                body: {'label': 'Researcher', 'modelId': 'mock-alpha'},
              ) as Json)['id']
              as String;
      await author.bind(room, thread);
      await recipient.bind(room, thread);
      await author.inbox.open(direction: 'outbox');
      expect(
        await author.inbox.send(
          body: 'Summarize the observation.',
          kind: 'work_request',
          agentIds: [agent],
        ),
        isTrue,
      );
      expect(await phase('delivered'), {'passive': true});
      await recipient.inbox.open(agentId: agent);
      final request = recipient.inbox.items.single;
      expect(request.kind, 'work_request');
      expect(request.body, 'Summarize the observation.');
      final delivery = request.deliveries.single;
      expect(delivery.agentId, agent);
      expect(recipient.inbox.canActivate(delivery), isTrue);
      await recipient.inbox.activate(delivery);
      expect(recipient.inbox.error, isEmpty);
      await author.close();
      author = null;
      await recipient.close();
      recipient = null;
      final receipt = await phase('both-closed');
      expect(receipt['whileDisconnected'], isTrue);

      author = await _Installation.connect(setup['owner'] as Json);
      recipient = await _Installation.connect(setup['peer'] as Json);
      await author.bind(room, thread);
      await recipient.bind(room, thread);
      await author.inbox.open();
      final result = author.inbox.items.single;
      expect(result.id, receipt['resultId']);
      expect(result.kind, 'result');
      expect(result.parentId, request.id);
      expect(result.taskId, receipt['taskId']);
      expect(result.senderAgentId, agent);
      await recipient.inbox.open(agentId: agent);
      final confirmed = recipient.inbox.items.single.deliveries.single;
      expect(confirmed.task?.id, receipt['taskId']);
      expect(confirmed.task?.responseCommunicationId, result.id);
      expect(
        confirmed.task?.resultMessageIds,
        contains(result.sourceMessageId),
      );
      expect(confirmed.task?.state, 'completed');
      expect(recipient.inbox.canActivate(confirmed), isFalse);
      await author.inbox.markRead(result.deliveries.single);
      expect(author.inbox.error, isEmpty);
      await recipient.inbox.open();
      expect(recipient.inbox.items.single.deliveries.single.status, 'read');
      expect(await phase('verify'), {
        'tasks': 1,
        'runs': 1,
        'jobs': 1,
        'usages': 1,
        'resultCount': 1,
        'invocations': 1,
        'ownerRead': true,
      });
      expect(await child.exitCode.timeout(const Duration(seconds: 8)), 0);
    } finally {
      await author?.close();
      await recipient?.close();
      await child.stdin.close();
      try {
        await child.exitCode.timeout(const Duration(seconds: 8));
      } on TimeoutException {
        child.kill();
        await child.exitCode.timeout(const Duration(seconds: 5));
      }
      await output.cancel();
      await errors;
    }
  }, timeout: const Timeout(Duration(seconds: 80)));
}
