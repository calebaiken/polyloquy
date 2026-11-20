import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/credential_store.dart';
import 'package:polyloquy/main.dart';
import 'package:polyloquy/native_session.dart';
import 'package:polyloquy/offline_discussions.dart';

import 'auth_support.dart';

OfflineDiscussion _discussion() => OfflineDiscussion(
  roomId: '77777777-7777-4777-8777-777777777777',
  threadId: '88888888-8888-4888-8888-888888888888',
  roomName: 'Fixture workspace',
  threadTitle: 'Saved research thread',
  capturedAt: DateTime.now().toUtc(),
  draft: 'Local unsent draft',
  messages: const [
    OfflineMessage(
      origin: 'Human',
      kind: 'message',
      status: 'complete',
      content: 'Previously verified text',
    ),
  ],
);

class _CacheCredentials extends MemoryCredentials
    implements OfflineCacheKeyStore {
  _CacheCredentials(this.directory);

  final Directory directory;
  String? key;
  Future<void> Function()? beforeKeyWrite;
  bool refuseKeyRemoval = false;
  bool refuseKeyReplacement = false;
  bool refuseCacheDirectory = false;
  final removed = Completer<void>();

  void _check() {
    if (!opened) throw StateError('closed');
  }

  @override
  Future<Directory> cacheDirectory() async {
    _check();
    if (refuseCacheDirectory) throw StateError('synthetic file access refusal');
    return directory;
  }

  @override
  Future<String?> readCacheKey() async {
    _check();
    return key;
  }

  @override
  Future<void> replaceCacheKey(String value) async {
    _check();
    if (refuseKeyReplacement) throw StateError('synthetic key replace refusal');
    await beforeKeyWrite?.call();
    key = value;
  }

  @override
  Future<void> removeCacheKey() async {
    _check();
    if (refuseKeyRemoval) throw StateError('synthetic key delete refusal');
    if (key != null && !removed.isCompleted) removed.complete();
    key = null;
  }
}

NativeSession _session(_CacheCredentials store) => NativeSession(
  store,
  driverFactory: FakeAuthDriver.new,
  probe: (pairing, access, {revoke = false}) async =>
      revoke ? {'revoked': true} : sessionFixture(pairing),
);

class _OfflineViewerSession extends NativeSession {
  _OfflineViewerSession(void Function() onInvalidated)
    : super(
        MemoryCredentials(),
        onInvalidated: onInvalidated,
        driverFactory: (_) => throw StateError('offline view opened OIDC'),
        probe: (_, _, {revoke = false}) async =>
            throw StateError('offline view called the agency'),
      );

  int reads = 0;

  @override
  Future<List<OfflineDiscussion>> readSavedDiscussions() async {
    reads++;
    return [_discussion()];
  }
}

Future<_CacheCredentials> _fixture() async {
  final directory = await Directory.systemTemp.createTemp(
    'polyloquy-native-cache-test-',
  );
  addTearDown(() async {
    for (final entry in await directory.list().toList()) {
      await entry.delete();
    }
    await directory.delete();
  });
  return _CacheCredentials(directory);
}

Future<void> _seed(_CacheCredentials credentials) async {
  final session = _session(credentials);
  try {
    await session.login(pairingFixture());
    await session.authenticatedDiscussionCache()!.write([_discussion()]);
  } finally {
    await session.dispose();
  }
}

void main() {
  test(
    'cold read decrypts matching discussions without restoring authority',
    () async {
      final store = await _fixture();
      await _seed(store);
      var onlineCalls = 0;
      final before = store.value;
      final session = NativeSession(
        store,
        driverFactory: (_) {
          onlineCalls++;
          throw StateError('offline read opened OIDC');
        },
        probe: (_, _, {revoke = false}) async {
          onlineCalls++;
          throw StateError('offline read called the agency');
        },
      );
      try {
        final entries = await session.readSavedDiscussions();
        expect(
          entries.single.messages.single.content,
          'Previously verified text',
        );
        expect(entries.single.draft, 'Local unsent draft');
        expect(onlineCalls, 0);
        expect(store.value, before);
        expect(session.signedIn, false);
        await expectLater(session.authorize(), throwsA(isA<AuthFailure>()));
      } finally {
        await session.dispose();
      }
    },
  );

  test('valid restore preserves the cache until a proven rejection', () async {
    final store = await _fixture();
    await _seed(store);
    final session = _session(store);
    try {
      await session.restore();
      final cache = session.authenticatedDiscussionCache()!;
      expect((await cache.read()).single.threadTitle, 'Saved research thread');
      session.reject(401);
      expect(session.signedIn, false);
      await expectLater(cache.read(), throwsA(isA<AuthFailure>()));
      await store.removed.future;
    } finally {
      await session.dispose();
    }
    expect(store.key, isNull);
    expect(store.value, isNull);
    expect(await store.directory.list().toList(), isEmpty);
  });

  test(
    'account switch clears the old cache before interactive login',
    () async {
      final store = await _fixture();
      await _seed(store);
      final nextPairing = AgencyPairing.parse(
        jsonEncode({
          ...setupFields(),
          'accountId': '99999999-9999-4999-8999-999999999999',
        }),
      );
      final session = NativeSession(
        store,
        driverFactory: (pairing) =>
            FakeAuthDriver(pairing)
              ..onLogin = () async {
                expect(store.key, isNull);
                expect(await store.directory.list().toList(), isEmpty);
                expect(jsonDecode(store.value!)['phase'], 'signing_in');
                return tokenFixture(pairing);
              },
        probe: (pairing, _, {revoke = false}) async => sessionFixture(pairing),
      );
      try {
        await session.login(nextPairing);
        expect(await session.authenticatedDiscussionCache()!.read(), isEmpty);
      } finally {
        await session.dispose();
      }
    },
  );

  test('logout cannot leave a queued write from the old connection', () async {
    final store = await _fixture();
    final session = _session(store);
    final started = Completer<void>(), release = Completer<void>();
    try {
      await session.login(pairingFixture());
      store.beforeKeyWrite = () async {
        started.complete();
        await release.future;
      };
      final writing = expectLater(
        session.authenticatedDiscussionCache()!.write([_discussion()]),
        throwsA(isA<AuthFailure>()),
      );
      await started.future;
      final logout = session.logout(revoke: false);
      expect(session.signedIn, false);
      release.complete();
      await writing;
      await logout;
      expect(store.key, isNull);
      expect(await store.directory.list().toList(), isEmpty);
    } finally {
      if (!release.isCompleted) release.complete();
      await session.dispose();
    }
  });

  test(
    'failed cache cleanup still clears the session and stays visible',
    () async {
      final store = await _fixture();
      await _seed(store);
      final session = _session(store);
      await session.restore();
      store.refuseKeyRemoval = true;
      try {
        await expectLater(
          session.logout(revoke: false),
          throwsA(isA<AuthFailure>()),
        );
        expect(store.value, isNull);
        expect(session.cleanupWarning, contains('could not be fully cleared'));
        await expectLater(
          session.readSavedDiscussions(),
          throwsA(isA<AuthFailure>()),
        );
      } finally {
        await session.dispose();
      }
    },
  );

  test('failed scope purge closes the local cold-read authority', () async {
    final store = await _fixture();
    await _seed(store);
    final savedKey = store.key;
    final session = _session(store);
    await session.restore();
    store
      ..refuseKeyRemoval = true
      ..refuseKeyReplacement = true
      ..refuseCacheDirectory = true;
    try {
      await expectLater(
        session.authenticatedDiscussionCache()!.clear(),
        throwsA(isA<OfflineCacheFailure>()),
      );
      expect(session.signedIn, false);
      expect(store.value, isNull);
      expect(store.key, savedKey);
      expect(await store.directory.list().toList(), isNotEmpty);
    } finally {
      await session.dispose();
    }
    final reopened = _session(store);
    try {
      expect(await reopened.readSavedDiscussions(), isEmpty);
    } finally {
      await reopened.dispose();
    }
  });

  testWidgets('saved discussion view is explicitly opened and read only', (
    tester,
  ) async {
    late _OfflineViewerSession session;
    await tester.pumpWidget(
      PolyloquyApp(
        sessionFactory: (callback) => session = _OfflineViewerSession(callback),
      ),
    );
    final open = find.text('Open saved discussions');
    await tester.ensureVisible(open);
    await tester.tap(open);
    await tester.pumpAndSettle();
    expect(session.reads, 1);
    expect(
      find.text('Offline copy. Read only. Content may be stale.'),
      findsOneWidget,
    );
    expect(find.byType(TextField), findsNothing);
    await tester.tap(find.text('Saved research thread'));
    await tester.pumpAndSettle();
    expect(find.text('Previously verified text'), findsOneWidget);
    expect(find.text('Local unsent draft'), findsOneWidget);
    expect(session.signedIn, false);
    // Inactive still permits a frame to remove the private view. Flutter
    // stops producing frames after the process becomes hidden or paused.
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await tester.pump();
    expect(find.text('Previously verified text'), findsNothing);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    expect(find.text('Previously verified text'), findsNothing);
  });
}
