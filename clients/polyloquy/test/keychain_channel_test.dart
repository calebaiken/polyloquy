import 'dart:async';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/native_credential_store.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('pending or rejected native close retains ownership until acknowledged; mock only', () async {
    const channel = MethodChannel('polyloquy.keychain.close-test');
    final release = Completer<void>();
    var closeCalls = 0;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
          if (call.method == 'open') return 'fixed-test-lease';
          expect((call.arguments as Map)['lease'], 'fixed-test-lease');
          if (call.method == 'close') {
            closeCalls++;
            if (closeCalls == 1) {
              await release.future;
              throw PlatformException(code: 'temporary_close_failure');
            }
          }
          return null;
        });
    final store = KeychainCredentialStore.forTest(channel);
    try {
      await store.open();
      final first = store.close(), second = store.close();
      expect(identical(first, second), isTrue);
      await expectLater(store.open(), throwsA(isA<AuthFailure>()));
      await expectLater(store.read(), throwsA(isA<AuthFailure>()));
      await expectLater(store.readCacheKey(), throwsA(isA<AuthFailure>()));
      final rejected = expectLater(first, throwsA(isA<PlatformException>()));
      release.complete();
      await rejected;
      expect(closeCalls, 1);
      expect(await store.read(), null);
      await store.close();
      expect(closeCalls, 2);
      await expectLater(store.read(), throwsA(isA<AuthFailure>()));
    } finally {
      if (!release.isCompleted) release.complete();
      await store.close();
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, null);
    }
  });
  test('Dart Keychain separates cache key and session under the same lease; mock only', () async {
    const channel = MethodChannel('polyloquy.keychain.component-test');
    String? owner, value, cacheKey;
    var sequence = 0, writes = 0, cacheWrites = 0;
    final directory = Directory.systemTemp.absolute.path;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
          if (call.method == 'open') {
            if (owner != null) throw PlatformException(code: 'owned');
            owner = 'lease-${++sequence}';
            return owner;
          }
          final args = call.arguments as Map;
          if (args['lease'] != owner) {
            throw PlatformException(code: 'wrong_owner');
          }
          switch (call.method) {
            case 'read':
              return value;
            case 'replace':
              expect(args.keys.toSet(), {'lease', 'value'});
              writes++;
              value = args['value'] as String;
              return null;
            case 'remove':
              value = null;
              return null;
            case 'readCacheKey':
              expect(args.keys.toSet(), {'lease'});
              return cacheKey;
            case 'replaceCacheKey':
              expect(args.keys.toSet(), {'lease', 'value'});
              cacheWrites++;
              cacheKey = args['value'] as String;
              return null;
            case 'removeCacheKey':
              expect(args.keys.toSet(), {'lease'});
              cacheKey = null;
              return null;
            case 'cacheDirectory':
              expect(args.keys.toSet(), {'lease'});
              return directory;
            case 'close':
              owner = null;
              return null;
            default:
              throw PlatformException(code: 'unknown');
          }
        });
    final first = KeychainCredentialStore.forTest(channel),
        second = KeychainCredentialStore.forTest(channel);
    try {
      await first.open();
      await expectLater(second.open(), throwsA(isA<PlatformException>()));
      await first.replace('synthetic-refresh');
      expect(await first.read(), 'synthetic-refresh');
      expect(await first.readCacheKey(), null);
      await first.replaceCacheKey('synthetic-cache-key');
      expect(await first.readCacheKey(), 'synthetic-cache-key');
      expect(await first.read(), 'synthetic-refresh');
      expect((await first.cacheDirectory()).path, directory);
      await expectLater(
        first.replaceCacheKey('🔐' * 1000),
        throwsA(isA<AuthFailure>()),
      );
      await expectLater(
        first.replace('🔐' * 1000),
        throwsA(isA<AuthFailure>()),
      );
      expect(writes, 1);
      expect(cacheWrites, 1);
      await first.remove();
      expect(await first.read(), null);
      expect(await first.readCacheKey(), 'synthetic-cache-key');
      await first.close();
      await second.open();
      await second.replace('synthetic-next');
      expect(await second.read(), 'synthetic-next');
      await expectLater(first.read(), throwsA(isA<AuthFailure>()));
      await expectLater(first.cacheDirectory(), throwsA(isA<AuthFailure>()));
      expect(await second.readCacheKey(), 'synthetic-cache-key');
      await second.removeCacheKey();
      expect(await second.readCacheKey(), null);
      expect(await second.read(), 'synthetic-next');
      await second.remove();
    } finally {
      await first.close();
      await second.close();
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, null);
    }
  });
}
