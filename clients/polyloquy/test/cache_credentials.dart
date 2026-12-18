import 'dart:async';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/credential_store.dart';

import 'auth_support.dart';

// Synthetic credential slots with real encrypted cache files per test.
class CacheCredentials extends MemoryCredentials
    implements OfflineCacheKeyStore {
  CacheCredentials(this.directory);

  final Directory directory;
  String? key;
  Future<void> Function()? beforeKeyWrite;
  Future<void> Function()? beforeDirectory;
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
    await beforeDirectory?.call();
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

Future<CacheCredentials> cacheCredentialsFixture() async {
  final directory = await Directory.systemTemp.createTemp(
    'polyloquy-native-cache-test-',
  );
  addTearDown(() async {
    for (final entry in await directory.list().toList()) {
      await entry.delete();
    }
    await directory.delete();
  });
  return CacheCredentials(directory);
}
