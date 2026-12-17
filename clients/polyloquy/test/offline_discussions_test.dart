import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:ffi/ffi.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_inbox.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/credential_store.dart';
import 'package:polyloquy/agency_run_plan.dart';
import 'package:polyloquy/offline_discussions.dart';

import 'package:win32/win32.dart' as win;

import 'auth_support.dart';

class _KeySlot implements OfflineCacheKeyStore {
  final Directory directory;
  String? value;
  bool refuseRemoval = false;
  _KeySlot(this.directory);

  @override
  Future<Directory> cacheDirectory() async => directory;

  @override
  Future<String?> readCacheKey() async => value;

  @override
  Future<void> replaceCacheKey(String value) async => this.value = value;

  @override
  Future<void> removeCacheKey() async {
    if (refuseRemoval) throw StateError('Synthetic protected storage failure');
    value = null;
  }
}

String _thread(int id) =>
    'bbbbbbbb-1111-4111-8111-${id.toString().padLeft(12, '0')}';

void main() {
  final now = DateTime.utc(2026, 11, 20, 2);
  late _KeySlot storage;
  late EncryptedDiscussionCache cache;

  OfflineDiscussion discussion({
    int number = 1,
    List<OfflineMessage>? messages,
    DateTime? at,
  }) => OfflineDiscussion(
    roomId: 'aaaaaaaa-1111-4111-8111-111111111111',
    threadId: _thread(number),
    roomName: 'Sensitive room name',
    threadTitle: 'Sensitive thread title',
    capturedAt: at ?? now,
    messages:
        messages ??
        const [
          OfflineMessage(
            origin: 'human',
            kind: 'message',
            status: 'complete',
            content: 'A private discussion body',
          ),
        ],
    draft: 'A private unsent draft',
  );

  File sealed() => File('${storage.directory.path}/discussions.v1.gcm');

  setUp(() async {
    storage = _KeySlot(
      await Directory.systemTemp.createTemp('polyloquy-cache-'),
    );
    cache = EncryptedDiscussionCache.forTest(
      storage,
      pairingFixture(),
      () => now,
    );
  });

  tearDown(() async {
    await for (final entry in storage.directory.list(followLinks: false)) {
      await entry.delete();
    }
    await storage.directory.delete();
  });

  PendingSubmission request({
    int thread = 1,
    String? namespace,
    String? key,
    int version = 2,
  }) => PendingSubmission(
    origin: namespace ?? pairingFixture().namespace,
    roomId: discussion().roomId,
    threadId: _thread(thread),
    prompt: 'Submitted prompt with no receipt',
    requestKey: key ?? 'a1' * 20,
    plan: MockRunPlan(DiscussionMode.debate, [
      (
        id: _thread(83),
        modelId: 'mock-alpha',
        label: 'Reviewer',
        version: version,
      ),
      (id: _thread(51), modelId: 'mock-alpha', label: 'Lead', version: 7),
    ]),
  );

  InboxLocalState mail({int thread = 1, String? key, bool forward = false}) =>
      InboxLocalState.decode(discussion().roomId, _thread(thread), [
        1,
        [
          'Private memo',
          'note',
          [_thread(42)],
        ],
        [
          key ?? 'e9' * 20,
          'Earlier work',
          'work_request',
          [_thread(43), _thread(41)],
          false,
          if (forward)
            [
              _thread(60),
              _thread(42),
              'Sender',
              _thread(61),
              'a1',
              'a2' * 32,
              false,
            ]
          else
            null,
        ],
      ]);

  test('sealed Inbox preserves ordered addresses, exact key and forwarding provenance', () async {
    final inbox = mail(forward: true);
    await cache.write([discussion().withInbox(inbox).withDraft('Other draft')]);
    final data = latin1.decode(await sealed().readAsBytes());
    for (final value in [
      'Private memo',
      'Earlier work',
      'Sender',
      _thread(43),
      inbox.requestKey!,
    ]) {
      expect(data, isNot(contains(value)));
    }
    final copy = (await cache.read()).single;
    expect(copy.inbox!.encode(), inbox.encode());
    expect(copy.pending, isNull);
    expect(copy.forOfflineReading().inbox, isNull);
    expect(copy.forOfflineReading().draft, 'Other draft');
    final withRun = copy.withLocalState('Second draft', request());
    await cache.write([withRun]);
    final restored = (await cache.read()).single;
    expect(restored.pending!.body, request().body);
    expect(restored.inbox!.encode(), inbox.encode());
  });

  test(
    'unconfirmed mail cannot be moved, aliased or silently dropped',
    () async {
      final original = discussion().withInbox(mail());
      await cache.write([original]);
      final bytes = await sealed().readAsBytes();
      for (final attempt in [
        [discussion(number: 2).withInbox(mail())],
        [original, discussion(number: 2).withInbox(mail(thread: 2))],
        [original.withLocalState('New', request(key: mail().requestKey))],
        [
          discussion(at: now.subtract(const Duration(days: 8)))
              .withInbox(mail()),
        ],
        [for (var i = 2; i <= 9; i++) discussion(number: i), original],
      ]) {
        await expectLater(
          cache.write(attempt),
          throwsA(isA<OfflineCacheFailure>()),
        );
        expect(await sealed().readAsBytes(), bytes);
      }
    },
  );

  test('local mail rejects duplicate addresses, malformed keys and authority fields', () {
    for (final record in [
      [
        1,
        [
          'hello',
          'note',
          [_thread(4), _thread(4)],
        ],
        null,
      ],
      [
        1,
        null,
        [
          'short',
          'hello',
          'note',
          [_thread(3)],
          false,
          null,
        ],
      ],
      [
        1,
        null,
        [
          'f1' * 20,
          'hello',
          'activate',
          [_thread(3)],
          false,
          null,
        ],
      ],
      [
        1,
        null,
        [
          'f1' * 20,
          'hello',
          'note',
          [_thread(3)],
          true,
          null,
        ],
      ],
      [
        1,
        null,
        [
          'f1' * 20,
          'hello',
          'note',
          [_thread(3)],
          false,
          [_thread(2), _thread(3), 'x', _thread(1), 'x', 'bad', false],
        ],
      ],
      [
        1,
        [
          'hello',
          'work_request',
          [_thread(3)],
        ],
        null,
        {'approved': true},
      ],
      [2, null, null],
    ]) {
      expect(
        () => InboxLocalState.decode(discussion().roomId, _thread(1), record),
        throwsFormatException,
      );
    }
  });

  test('sealed retry retains exact roster, limits, prompt and key beside a different draft', () async {
    final pending = request();
    final entry = discussion().withLocalState('Independent draft', pending);
    await cache.write([entry, discussion(number: 2)]);
    final bytes = await sealed().readAsBytes();
    for (final value in [
      pending.prompt,
      pending.requestKey,
      'Independent draft',
      'Reviewer',
      pending.origin,
    ]) {
      expect(latin1.decode(bytes), isNot(contains(value)));
    }
    final reopened = EncryptedDiscussionCache.forTest(
      storage,
      pairingFixture(),
      () => now,
    );
    final saved = await reopened.read();
    expect(saved.first.draft, 'Independent draft');
    expect(saved.first.pending!.origin, pending.origin);
    expect(saved.first.pending!.plan.agents, pending.plan.agents);
    expect(saved.first.pending!.body, pending.body);
    expect(saved.first.pending!.plan.invocationLimit, 5);
    expect(saved.last.pending, isNull);
    final changed = AgencyPairing.parse(
      jsonEncode({
        ...setupFields(),
        'clientId': 'polyloquy-device-1123456789abcdef0123456789abcdef',
      }),
    );
    await expectLater(
      EncryptedDiscussionCache.forTest(storage, changed, () => now).read(),
      throwsA(isA<OfflineCacheFailure>()),
    );
    final expired = EncryptedDiscussionCache.forTest(
      storage,
      pairingFixture(),
      () => now.add(const Duration(days: 8)),
    );
    expect(await expired.read(), isEmpty);
  });

  test('bad, duplicated or silently evicted retries cannot replace the last valid cache', () async {
    final valid = discussion().withLocalState('Later draft', request());
    await cache.write([valid]);
    final bytes = await sealed().readAsBytes();
    for (final entries in [
      [valid.withDraft(request().prompt)],
      [discussion().withLocalState('', request(key: 'invalid'))],
      [discussion().withLocalState('', request(namespace: 'other'))],
      [discussion().withLocalState('', request(thread: 9))],
      [discussion().withLocalState('', request(version: 0))],
      [valid, discussion(number: 2).withLocalState('', request(thread: 2))],
      [for (var i = 2; i <= 9; i++) discussion(number: i), valid],
      [
        discussion(at: now.subtract(const Duration(days: 8)))
            .withLocalState('', request()),
      ],
    ]) {
      await expectLater(
        cache.write(entries),
        throwsA(isA<OfflineCacheFailure>()),
      );
      expect(await sealed().readAsBytes(), orderedEquals(bytes));
    }
    expect((await cache.read()).single.pending!.body, request().body);
  });

  test(
    'persists display data and unsent drafts without plaintext projection',
    () async {
      expect(await cache.read(), isEmpty);
      expect(storage.value, isNull);
      await cache.write([discussion()]);
      final first = await sealed().readAsBytes();
      final opaque = utf8.decode(first, allowMalformed: true);
      for (final text in [
        'Sensitive room name',
        'A private discussion body',
        'A private unsent draft',
        pairingFixture().ownerSubject,
        storage.value!,
      ]) {
        expect(opaque, isNot(contains(text)));
      }
      final reopened = EncryptedDiscussionCache.forTest(
        storage,
        pairingFixture(),
        () => now,
      );
      final saved = (await reopened.read()).single;
      expect(saved.threadId, _thread(1));
      expect(saved.messages.single.content, 'A private discussion body');
      expect(saved.draft, 'A private unsent draft');

      await reopened.write([discussion()]);
      final second = await sealed().readAsBytes();
      expect(second, isNot(orderedEquals(first)));
      expect(second.take(12), isNot(orderedEquals(first.take(12))));
      expect((await reopened.read()).single.draft, saved.draft);
    },
  );

  test(
    'rejects different pairing, a modified tag, short and oversized files',
    () async {
      await cache.write([discussion()]);
      final original = await sealed().readAsBytes();
      final fields = setupFields();
      for (final change in <String, String>{
        'origin': 'https://second.example',
        'ownerSubject': 'another-owner',
        'epoch': '77777777-7777-4777-8777-777777777777',
        'workspaceId': '88888888-8888-4888-8888-888888888888',
      }.entries) {
        final wrong = AgencyPairing.parse(
          jsonEncode({...fields, change.key: change.value}),
        );
        final other = EncryptedDiscussionCache.forTest(
          storage,
          wrong,
          () => now,
        );
        await expectLater(other.read(), throwsA(isA<OfflineCacheFailure>()));
      }
      final tampered = original.toList();
      tampered[tampered.length - 1] ^= 1;
      await sealed().writeAsBytes(tampered);
      await expectLater(cache.read(), throwsA(isA<OfflineCacheFailure>()));
      await sealed().writeAsBytes([1, 2, 3]);
      await expectLater(cache.read(), throwsA(isA<OfflineCacheFailure>()));
      await sealed().writeAsBytes(
        List.filled(EncryptedDiscussionCache.maxPlaintextBytes + 29, 0),
      );
      await expectLater(cache.read(), throwsA(isA<OfflineCacheFailure>()));
    },
  );

  test(
    'caps bytes and discussion count and retains the newest messages',
    () async {
      final messages = List.generate(
        210,
        (index) => OfflineMessage(
          origin: 'agent',
          kind: 'message',
          status: 'complete',
          content: '$index${'α' * 3950}',
        ),
      );
      await cache.write([
        discussion(messages: messages),
        for (var n = 2; n <= 10; n++) discussion(number: n),
      ]);
      final view = await cache.read();
      expect(view, hasLength(8));
      expect(view.first.messages.length, lessThan(200));
      expect(view.first.messages.last.content, startsWith('209'));
      expect(
        await sealed().length(),
        lessThanOrEqualTo(EncryptedDiscussionCache.maxPlaintextBytes + 28),
      );
      expect(view.last.threadId, _thread(8));
    },
  );

  test(
    'reserves all drafts before retaining the newest history that fits',
    () async {
      final entries = [
        discussion(
          messages: List.generate(
            128,
            (index) => OfflineMessage(
              origin: 'agent',
              kind: 'message',
              status: 'complete',
              content: '$index-${'a' * 3950}',
            ),
          ),
        ),
        for (var i = 2; i <= 8; i++)
          discussion(number: i).withDraft('$i${'π\n' * 11999}'),
      ];
      await cache.write(entries);
      final reopened = EncryptedDiscussionCache.forTest(
        storage,
        pairingFixture(),
        () => now,
      );
      final saved = await reopened.read();
      expect(
        saved.map((d) => (d.threadId, d.draft)),
        entries.map((d) => (d.threadId, d.draft)),
      );
      final kept = saved.first.messages;
      expect(kept, isNotEmpty);
      expect(kept.length, lessThan(128));
      expect(
        kept.map((m) => m.content),
        entries.first.messages.skip(128 - kept.length).map((m) => m.content),
      );
      expect(
        await sealed().length(),
        lessThanOrEqualTo(EncryptedDiscussionCache.maxPlaintextBytes + 28),
      );
    },
  );

  test(
    'oversized draft sets fail without replacing the last readable cache',
    () async {
      await cache.write([discussion()]);
      final original = await sealed().readAsBytes();
      final key = storage.value;
      await expectLater(
        cache.write([
          for (var i = 1; i <= 8; i++)
            discussion(number: i)
                .withDraft('\u0000' * EncryptedDiscussionCache.maxDraftLength),
        ]),
        throwsA(isA<OfflineCacheFailure>()),
      );
      expect(storage.value, key);
      expect(await sealed().readAsBytes(), orderedEquals(original));
      expect((await cache.read()).single.draft, discussion().draft);
    },
  );

  test(
    'rejects duplicate scope and expires without creating fresh authority',
    () async {
      await expectLater(
        cache.write([discussion(), discussion()]),
        throwsA(isA<OfflineCacheFailure>()),
      );
      expect(storage.value, isNull);
      await cache.write([
        discussion(),
        discussion(number: 2, at: now.subtract(const Duration(days: 8))),
      ]);
      expect((await cache.read()).single.threadId, _thread(1));
      final expired = EncryptedDiscussionCache.forTest(
        storage,
        pairingFixture(),
        () => now.add(const Duration(days: 8)),
      );
      expect(await expired.read(), isEmpty);
      await cache.clear();
      expect(storage.value, isNull);
      expect(await sealed().exists(), isFalse);
    },
  );

  for (final transient in [true, false]) {
    test(
      'Windows removal while another reader blocks deletion, transient=$transient',
      () async {
        await cache.write([discussion()]);
        final handle = using(
          (arena) => win.CreateFile(
            win.PCWSTR(
              sealed().absolute.path
                  .replaceAll('/', '\\')
                  .toNativeUtf16(allocator: arena),
            ),
            win.GENERIC_READ,
            win.FILE_SHARE_READ,
            null,
            win.OPEN_EXISTING,
            win.FILE_ATTRIBUTE_NORMAL,
            null,
          ).value,
        );
        expect(handle, isNot(win.INVALID_HANDLE_VALUE));
        var released = false;
        void release() {
          if (released) return;
          released = true;
          expect(win.CloseHandle(handle).value, isTrue);
        }

        try {
          // Verify that the test actually holds a Windows sharing violation.
          await expectLater(
            sealed().delete(),
            throwsA(
              isA<FileSystemException>().having(
                (error) => error.osError?.errorCode,
                'sharing violation',
                32,
              ),
            ),
          );
          if (transient) {
            await Future.wait([
              cache.clear(),
              Future<void>.delayed(const Duration(milliseconds: 45), () {
                expect(storage.value, isNull);
                release();
              }),
            ]);
          } else {
            await expectLater(
              cache.clear(),
              throwsA(isA<OfflineCacheFailure>()),
            );
            expect(storage.value, isNull);
            expect(await sealed().exists(), isTrue);
            release();
            await cache.clear();
          }
          expect(await sealed().exists(), isFalse);
        } finally {
          release();
        }
      },
      skip: !Platform.isWindows,
    );
  }

  test(
    'retirement reports refused removal and leaves prior ciphertext unreadable',
    () async {
      await cache.write([discussion()]);
      final oldKey = storage.value;
      final oldBytes = await sealed().readAsBytes();
      storage.refuseRemoval = true;
      await expectLater(cache.clear(), throwsA(isA<OfflineCacheFailure>()));
      expect(storage.value, isNot(oldKey));
      expect(await sealed().exists(), isFalse);
      await sealed().writeAsBytes(oldBytes);
      await expectLater(cache.read(), throwsA(isA<OfflineCacheFailure>()));
    },
  );

  test(
    'Windows Credential Manager retains a separate key through lease reopen',
    () async {
      final scratch = await Directory.systemTemp.createTemp('polyloquy-vault-');
      final random = Random.secure();
      final id = List.generate(
        24,
        (_) => random.nextInt(16).toRadixString(16),
      ).join();
      final vault = WindowsCredentialStore.forTest(
        'Polyloquy.test.$id',
        '${scratch.path}/session.lock',
      );
      final native = EncryptedDiscussionCache(vault, pairingFixture());
      try {
        await vault.open();
        await vault.replace('synthetic protected session');
        final entry = discussion(
          at: DateTime.now().subtract(const Duration(seconds: 1)),
        );
        await native.write([entry]);
        await vault.close();
        await vault.open();
        expect(await vault.read(), 'synthetic protected session');
        expect((await native.read()).single.draft, entry.draft);
        await native.clear();
        expect(await vault.readCacheKey(), isNull);
        expect(await vault.read(), 'synthetic protected session');
        final cacheDir = await vault.cacheDirectory();
        expect(await cacheDir.list().isEmpty, isTrue);
      } finally {
        await vault.open();
        try {
          await native.clear();
        } finally {
          try {
            await vault.remove();
          } finally {
            await vault.close();
          }
        }
        await for (final entry in scratch.list(followLinks: false)) {
          await entry.delete();
        }
        await scratch.delete();
      }
    },
    skip: !Platform.isWindows,
  );
}
