import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_model.dart';

class _ReadingAgency {
  final HttpServer server;
  final model = AgencyModel();
  final threads = {
    'alpha': ['shared', 'second', 'unread'],
    'beta': ['shared'],
  };
  bool offline = false;
  int revision = 1, writes = 0, deniedStatus = 0;
  String padding = '';
  Future<void> Function(String? room, String? thread)? beforeRead;

  _ReadingAgency(this.server);
  String get origin => 'http://127.0.0.1:${server.port}';
  List<String> get messages =>
      model.list('messages').map((row) => row['content'] as String).toList();

  Future<void> handle(HttpRequest request) async {
    final response = request.response;
    if (request.uri.path == '/api/events') {
      response.bufferOutput = false;
      response.headers.contentType = ContentType('text', 'event-stream');
      response.done.catchError((Object _) {});
      response.write(': listening\n\n');
      try {
        await response.flush();
      } catch (_) {}
      return;
    }
    final room = request.uri.queryParameters['roomId'];
    final thread = request.uri.queryParameters['threadId'];
    response.headers.contentType = ContentType.json;
    if (request.method != 'GET') {
      writes++;
      response.write('{}');
    } else {
      await beforeRead?.call(room, thread);
      if (deniedStatus != 0 && room != null) {
        response.statusCode = deniedStatus;
        response.headers.contentType = ContentType.html;
        response.write('<p>Unavailable</p>');
      } else if (offline) {
        response.statusCode = 503;
        response.write('{"error":"temporarily offline"}');
      } else {
        response.write(
          jsonEncode({
            'eventCursor': revision,
            'mockRunPreconditions': true,
            'rooms': [
              for (final id in threads.keys) {'id': id},
            ],
            'threads': [
              for (final id in threads[room] ?? <String>[])
                {'id': id, 'roomId': room},
            ],
            'agents': [
              if (room != null)
                {
                  'id': 'agent',
                  'roomId': room,
                  'enabled': true,
                  'version': 1,
                  'modelId': 'mock',
                },
            ],
            'models': [
              {'id': 'mock', 'provider': 'mock', 'enabled': true},
            ],
            'messages': [
              if (thread != null)
                {
                  'id': 'message',
                  'roomId': room,
                  'threadId': thread,
                  'content': '$room/$thread/$revision$padding',
                },
            ],
            'runs': [],
            'approvals': [],
            'artifacts': [],
          }),
        );
      }
    }
    await response.close();
  }
}

void main() {
  late _ReadingAgency agency;
  late AgencyModel model;
  setUp(() async {
    agency = _ReadingAgency(
      await HttpServer.bind(InternetAddress.loopbackIPv4, 0),
    );
    model = agency.model;
    agency.server.listen(agency.handle);
    await model.connect(agency.origin);
    await model.selectRoom('alpha');
  });
  tearDown(() async {
    model.dispose();
    await agency.server.close(force: true);
  });

  test('offline navigation restores only the selected reading and draft; reconnect sends nothing', () async {
    await model.selectThread('shared');
    model.selectAgent('agent');
    model.setDraft('alpha draft');
    await model.selectThread('second');
    model.setDraft('second draft');
    await model.selectRoom('beta');
    await model.selectThread('shared');
    model.setDraft('beta draft');
    agency.offline = true;
    await model.refresh();
    expect(model.connected, isFalse);
    await model.selectRoom('beta');
    await model.selectThread('shared');
    expect(agency.messages, ['beta/shared/1']);
    expect(model.draft, 'beta draft');
    await model.selectRoom('alpha');
    expect(agency.messages, isEmpty);
    await model.selectThread('shared');
    expect(agency.messages, ['alpha/shared/1']);
    expect(model.draft, 'alpha draft');
    expect(model.canSubmit, isFalse);
    await model.submit();
    await model.selectThread('unread');
    expect(model.hasDiscussionReading, isFalse);
    expect(agency.messages, isEmpty);
    await model.selectThread('second');
    expect(agency.messages, ['alpha/second/1']);
    expect(model.draft, 'second draft');

    agency.offline = false;
    agency.revision++;
    final started = Completer<void>(), release = Completer<void>();
    agency.beforeRead = (room, thread) async {
      if (room == 'alpha' && thread == 'shared') {
        if (!started.isCompleted) started.complete();
        await release.future;
      }
    };
    final selecting = model.selectThread('shared');
    await started.future.timeout(const Duration(seconds: 5));
    expect(model.connected, isFalse);
    expect(model.canSubmit, isFalse);
    expect(agency.messages, ['alpha/shared/1']);
    await model.createThread('stale write');
    release.complete();
    await selecting;
    expect(model.connected, isTrue);
    expect(model.canSubmit, isTrue);
    expect(agency.messages, ['alpha/shared/2']);
    expect(model.draft, 'alpha draft');
    expect(agency.writes, 0);
  });

  test('fresh directories retire missing rooms and discussions before later offline navigation', () async {
    await model.selectThread('shared');
    await model.selectRoom('beta');
    await model.selectThread('shared');
    await model.selectRoom('alpha');
    await model.selectThread('second');
    agency.threads.remove('beta');
    agency.threads['alpha']!.remove('shared');
    await model.refresh();
    agency.threads['beta'] = ['shared'];
    agency.threads['alpha']!.add('shared');
    await model.refresh();
    agency.offline = true;
    await model.selectThread('shared');
    expect(model.hasDiscussionReading, isFalse);
    await model.selectRoom('beta');
    expect(model.list('threads'), isEmpty);
    await model.selectThread('shared');
    expect(model.threadId, isEmpty);
    expect(agency.messages, isEmpty);
  });

  for (final status in [403, 404, 409]) {
    test(
      'an opaque HTTP $status discards cached scopes before another directory is read',
      () async {
        await model.selectThread('shared');
        await model.selectThread('second');
        agency.deniedStatus = status;
        final started = Completer<void>(), release = Completer<void>();
        final scoped = Completer<void>(), releaseDenial = Completer<void>();
        agency.beforeRead = (room, _) async {
          if (room == null) {
            if (!started.isCompleted) started.complete();
            await release.future;
          } else if (status == 404 && !scoped.isCompleted) {
            scoped.complete();
            await releaseDenial.future;
          }
        };
        final directoryLoaded = Completer<void>();
        void observeDirectory() {
          if (!directoryLoaded.isCompleted &&
              model.roomId.isEmpty &&
              model.connected) {
            directoryLoaded.complete();
          }
        }

        model.addListener(observeDirectory);
        try {
          final reading = model.refresh();
          Future<void>? selection;
          if (status == 404) {
            await scoped.future.timeout(const Duration(seconds: 5));
            // Navigate while the previous discussion's denial is in flight.
            selection = model.selectThread('shared');
            // Cached reading is immediate. The selection itself now waits for
            // the follow-up read, which cannot start until we release the 404.
            expect(agency.messages, ['alpha/shared/1']);
            expect(model.canSubmit, isFalse);
            releaseDenial.complete();
          }
          await reading;
          await started.future.timeout(const Duration(seconds: 5));
          expect(model.roomId, isEmpty);
          expect(model.list('rooms'), isEmpty);
          expect(agency.messages, isEmpty);
          expect(model.connected, isFalse);
          agency.deniedStatus = 0;
          release.complete();
          await directoryLoaded.future.timeout(const Duration(seconds: 5));
          await selection?.timeout(const Duration(seconds: 5));
          expect(agency.messages, isEmpty);
          await model.selectRoom('alpha');
          agency.offline = true;
          await model.selectThread('shared');
          expect(model.hasDiscussionReading, isFalse);
        } finally {
          if (!release.isCompleted) release.complete();
          if (!releaseDenial.isCompleted) releaseDenial.complete();
          model.removeListener(observeDirectory);
        }
      },
    );
  }

  test('clearing a connection removes readings and drafts even on the same endpoint', () async {
    await model.selectThread('shared');
    model.setDraft('before sign-out');
    await model.selectThread('second');
    model.clearConnection();
    await model.connect(agency.origin);
    await model.selectRoom('alpha');
    agency.offline = true;
    await model.selectThread('shared');
    expect(agency.messages, isEmpty);
    expect(model.hasDiscussionReading, isFalse);
    expect(model.draft, isEmpty);
    expect(agency.writes, 0);
  });

  test(
    'the history entry limit evicts old readings while retaining a recent one',
    () async {
      agency.threads['alpha'] = List.generate(26, (i) => 'thread-$i');
      await model.refresh();
      for (final id in agency.threads['alpha']!) {
        await model.selectThread(id);
      }
      agency.offline = true;
      await model.selectThread('thread-0');
      expect(model.hasDiscussionReading, isFalse);
      await model.selectThread('thread-24');
      expect(agency.messages, ['alpha/thread-24/1']);
    },
  );

  test(
    'the byte limit evicts an older large history before the entry limit',
    () async {
      agency.padding = 'x' * (1500 * 1024);
      await model.selectThread('shared');
      await model.selectThread('second');
      await model.selectThread('unread');
      agency.offline = true;
      await model.selectThread('shared');
      expect(model.hasDiscussionReading, isFalse);
      await model.selectThread('second');
      expect(
        agency.messages.single.length,
        'alpha/second/1'.length + agency.padding.length,
      );
    },
  );
}
