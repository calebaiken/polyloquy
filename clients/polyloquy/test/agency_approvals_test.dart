import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_api.dart';
import 'package:polyloquy/agency_model.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/session_authorization.dart';

import 'auth_support.dart';

const _room = '10000000-0000-4000-8000-000000000000';
const _thread = '20000000-0000-4000-8000-000000000000';
const _otherThread = '20000000-0000-4000-8000-000000000001';
const _run = '30000000-0000-4000-8000-000000000000';
const _otherRun = '30000000-0000-4000-8000-000000000001';
const _approval = '40000000-0000-4000-8000-000000000000';
const _otherApproval = '40000000-0000-4000-8000-000000000001';
const _invalidApproval = '40000000-0000-4000-8000-000000000002';
const _artifact = '50000000-0000-4000-8000-000000000000';
const _otherArtifact = '50000000-0000-4000-8000-000000000001';
const _created = '2026-11-19T05:00:00.000Z';
const _tool = 'workspace.write_file';
const _text = '  line one\t🙂\nline "two"\\\r\n';

Json _toolRequest({
  String id = _approval,
  String run = _run,
  String content = _text,
}) {
  final args = {'path': 'notes/answer.txt', 'content': content};
  return {
    'id': id,
    'roomId': _room,
    'runId': run,
    'tool': _tool,
    'args': args,
    'digest': sha256
        .convert(utf8.encode(jsonEncode({'tool': _tool, 'args': args})))
        .toString(),
    'state': 'pending',
    'createdAt': _created,
  };
}

Json _artifactRow(String id, String run, String content) => {
  'id': id,
  'roomId': _room,
  'runId': run,
  'name': 'Run notes',
  'content': content,
  'createdAt': _created,
};

void main() {
  test(
    'shows only the exact reviewed action and selected-run artifacts',
    () async {
      final fixture = await _ApprovalAgency.start();
      addTearDown(fixture.close);
      final model = fixture.model;
      final foreign = _toolRequest(id: _otherApproval, run: _otherRun);
      final forged = _toolRequest(id: _invalidApproval);
      forged['args'] = {'path': 'notes/altered.txt', 'content': _text};
      fixture.approvals.addAll([foreign, forged]);
      final artifactName = '${'x' * 120} - response 1';
      final artifactContent = 't' * 256000;
      fixture.artifacts.addAll([
        _artifactRow(_artifact, _run, artifactContent)..['name'] = artifactName,
        _artifactRow(_otherArtifact, _otherRun, 'Other discussion'),
      ]);
      await model.refresh();

      final reviewed = model.pendingApprovals.single;
      expect(reviewed['id'], _approval);
      expect(reviewed['args'], {'path': 'notes/answer.txt', 'content': _text});
      final artifact = model.runArtifacts.single;
      expect(artifact['name'], artifactName);
      expect(artifact['content'] == artifactContent, isTrue);
      expect(model.list('approvals'), isEmpty);
      expect(model.list('artifacts'), isEmpty);
      expect(() => reviewed['digest'] = 'edited', throwsUnsupportedError);
      expect(
        () => (reviewed['args'] as Json)['content'] = 'edited',
        throwsUnsupportedError,
      );

      model.selectRun(_otherRun);
      expect(model.selectedRunId, _run);
      await model.refresh();
      expect(model.pendingApprovals.single, same(reviewed));
      expect(model.runArtifacts.single, same(artifact));
      expect(await model.decideApproval(Map.of(reviewed), 'approve'), isFalse);
      expect(fixture.decisions, isEmpty);

      expect(await model.decideApproval(reviewed, 'approve'), isTrue);
      expect(fixture.decisions.single, {
        'decision': 'approve',
        'digest': reviewed['digest'],
      });
      expect(model.pendingApprovals, isEmpty);
      expect(model.runArtifacts.single['id'], _artifact);

      model.suspendRunReview();
      expect(model.runArtifacts, isEmpty);
      await model.foreground();
      expect(model.runArtifacts.single['id'], _artifact);
    },
  );

  test(
    'peer decisions and lost replies require another explicit review',
    () async {
      final fixture = await _ApprovalAgency.start();
      addTearDown(fixture.close);
      final model = fixture.model;
      final reviewed = model.pendingApprovals.single;
      fixture.decisionResponse = (response, row) async {
        row['state'] = 'denied';
        response.statusCode = 409;
        response.write(jsonEncode({'error': 'Approval was already decided'}));
        await response.close();
      };
      expect(await model.decideApproval(reviewed, 'approve'), isFalse);
      expect(model.error, contains('already decided'));
      expect(model.pendingApprovals, isEmpty);
      expect(fixture.decisions, hasLength(1));

      fixture.approvals.add(_toolRequest(id: _otherApproval));
      await model.refresh();
      final uncertain = model.pendingApprovals.single;
      fixture.decisionResponse = (response, _) async {
        (await response.detachSocket(writeHeaders: false)).destroy();
      };
      expect(await model.decideApproval(uncertain, 'deny'), isFalse);
      expect(model.error, contains('could not be confirmed'));
      expect(model.pendingApprovals.single, isNot(same(uncertain)));
      expect(await model.decideApproval(uncertain, 'deny'), isFalse);
      await model.foreground();
      expect(fixture.decisions, hasLength(2));
    },
  );

  test(
    'suspending review while authorization is pending prevents the POST',
    () async {
      final fixture = await _ApprovalAgency.start();
      addTearDown(fixture.close);
      final model = fixture.model;
      final reviewed = model.pendingApprovals.single;
      final entered = Completer<void>();
      final release = Completer<AuthorizationStamp>();
      fixture.authorization.nextAuthorization = () {
        entered.complete();
        return release.future;
      };

      final decision = model.decideApproval(reviewed, 'deny');
      await entered.future;
      model.suspendRunReview();
      expect(model.canReviewApprovals, isFalse);
      expect(model.pendingApprovals, isEmpty);
      release.complete(fixture.authorization.stamp());
      expect(await decision, isFalse);
      expect(fixture.decisions, isEmpty);

      await model.foreground();
      expect(model.canReviewApprovals, isTrue);
      expect(model.pendingApprovals.single, isNot(same(reviewed)));
      expect(await model.decideApproval(reviewed, 'deny'), isFalse);
      expect(fixture.decisions, isEmpty);
    },
  );
}

class _Authorization implements AgencyAuthorization {
  @override
  final AgencyPairing pairing;
  @override
  final Object authorizationContext = Object();
  Future<AuthorizationStamp> Function()? nextAuthorization;
  _Authorization(this.pairing);

  AuthorizationStamp stamp() => AuthorizationStamp({
    ...pairing.bindingHeaders,
    'authorization': 'Bearer synthetic-access',
  }, () {});

  @override
  Future<AuthorizationStamp> authorize() async {
    final next = nextAuthorization;
    nextAuthorization = null;
    return next == null ? stamp() : await next();
  }

  @override
  void reject(int status) {}
}

class _ApprovalAgency {
  final HttpServer server;
  final _Authorization authorization;
  final model = AgencyModel();
  final approvals = [_toolRequest()];
  final artifacts = <Json>[];
  final decisions = <Json>[];
  Completer<void> eventOpened = Completer<void>();
  late final StreamSubscription<HttpRequest> requests;
  Future<void> Function(HttpResponse, Json)? decisionResponse;

  _ApprovalAgency(this.server, this.authorization);

  static Future<_ApprovalAgency> start() async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final pairing = AgencyPairing.parse(
      jsonEncode(setupFields(origin: 'http://127.0.0.1:${server.port}')),
      testLoopback: true,
    );
    final agency = _ApprovalAgency(server, _Authorization(pairing));
    agency.requests = server.listen(agency.handle);
    try {
      await agency.model.connectSecure(agency.authorization);
      await agency.model.selectRoom(_room);
      await agency.eventOpened.future.timeout(const Duration(seconds: 5));
      agency.eventOpened = Completer<void>();
      await agency.model.selectThread(_thread);
      await agency.eventOpened.future.timeout(const Duration(seconds: 5));
      agency.model.selectRun(_run);
      return agency;
    } catch (_) {
      await agency.close();
      rethrow;
    }
  }

  Future<void> handle(HttpRequest request) async {
    final response = request.response;
    if (request.headers.value('authorization') != 'Bearer synthetic-access') {
      response.statusCode = 401;
      await response.close();
      return;
    }
    if (request.uri.path == '/api/events') {
      response.bufferOutput = false;
      response.headers.contentType = ContentType('text', 'event-stream');
      response.done.catchError((Object _) {});
      try {
        response.write(': quiet connection\n\n');
        await response.flush();
        if (!eventOpened.isCompleted) eventOpened.complete();
      } catch (_) {}
      return;
    }
    response.headers.contentType = ContentType.json;
    if (request.method == 'POST') {
      final body = jsonDecode(await utf8.decoder.bind(request).join()) as Json;
      decisions.add(body);
      final row = approvals.singleWhere(
        (item) => item['id'] == request.uri.pathSegments.last,
      );
      final handler = decisionResponse;
      if (handler != null) return handler(response, row);
      row['state'] = body['decision'] == 'approve' ? 'executed' : 'denied';
      response.write(jsonEncode(row));
    } else {
      final scoped = request.uri.queryParameters['roomId'] == _room;
      response.write(
        jsonEncode({
          'eventCursor': 0,
          'rooms': [
            {'id': _room, 'name': 'Workspace'},
          ],
          'threads': [
            if (scoped)
              for (final id in [_thread, _otherThread])
                {'id': id, 'roomId': _room},
          ],
          'runs': [
            if (scoped) ...[
              {
                'id': _run,
                'roomId': _room,
                'threadId': _thread,
                'state': 'waiting_approval',
              },
              {
                'id': _otherRun,
                'roomId': _room,
                'threadId': _otherThread,
                'state': 'waiting_approval',
              },
            ],
          ],
          'approvals': scoped ? approvals : [],
          'artifacts': scoped ? artifacts : [],
          'agents': [],
          'messages': [],
          'models': [],
        }),
      );
    }
    await response.close();
  }

  Future<void> close() async {
    model.dispose();
    await server.close(force: true);
    await requests.cancel();
  }
}
