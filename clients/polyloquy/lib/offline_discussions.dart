import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:flutter/foundation.dart' show listEquals, visibleForTesting;
import 'package:pointycastle/export.dart';

import 'agency_pairing.dart';
import 'credential_store.dart';

class OfflineMessage {
  final String origin, kind, status, content;
  const OfflineMessage({
    required this.origin,
    required this.kind,
    required this.status,
    required this.content,
  });

  List<String> _encode() => [origin, kind, status, content];
}

/// Display data and unsent text only. Neither event cursors nor commands are
/// part of the file format.
class OfflineDiscussion {
  final String roomId, threadId, roomName, threadTitle, draft;
  final DateTime capturedAt;
  final List<OfflineMessage> messages;
  const OfflineDiscussion({
    required this.roomId,
    required this.threadId,
    required this.roomName,
    required this.threadTitle,
    required this.capturedAt,
    required this.messages,
    required this.draft,
  });

  OfflineDiscussion withDraft(String draft) => OfflineDiscussion(
    roomId: roomId,
    threadId: threadId,
    roomName: roomName,
    threadTitle: threadTitle,
    capturedAt: capturedAt,
    messages: messages,
    draft: draft,
  );

  List<Object> _encode(Iterable<OfflineMessage> messages) => [
    roomId,
    threadId,
    roomName,
    threadTitle,
    capturedAt.millisecondsSinceEpoch,
    draft,
    messages.map((message) => message._encode()).toList(growable: false),
  ];
}

abstract interface class DiscussionCache {
  Future<List<OfflineDiscussion>> read();
  Future<void> write(List<OfflineDiscussion> entries);
  Future<void> clear();
}

class OfflineCacheFailure implements Exception {
  const OfflineCacheFailure();
  @override
  String toString() => 'Protected offline discussions are unavailable.';
}

/// All operations run under the caller's session vault lease and serial queue.
/// The fixed file contains only a random nonce and authenticated ciphertext.
class EncryptedDiscussionCache implements DiscussionCache {
  static const maxDiscussions = 8;
  static const maxMessages = 200;
  static const maxMessageLength = 4000;
  static const maxMessageMetadataLength = 64;
  static const maxDraftLength = 24000;
  static const maxTitleLength = 256;
  static const maxPlaintextBytes = 512 * 1024;
  static const maxAge = Duration(days: 7);
  static const _name = 'discussions.v1.gcm';
  static const _nonceBytes = 12, _tagBytes = 16, _keyBytes = 32;
  static const _maxSealed = maxPlaintextBytes + _nonceBytes + _tagBytes;

  final OfflineCacheKeyStore _store;
  final Uint8List _binding;
  final DateTime Function() _now;

  EncryptedDiscussionCache(OfflineCacheKeyStore store, AgencyPairing pairing)
    : this._(store, pairing, DateTime.now);

  @visibleForTesting
  EncryptedDiscussionCache.forTest(
    OfflineCacheKeyStore store,
    AgencyPairing pairing,
    DateTime Function() now,
  ) : this._(store, pairing, now);

  EncryptedDiscussionCache._(this._store, AgencyPairing pairing, this._now)
    : _binding = Uint8List.fromList(
        utf8.encode(
          'Polyloquy offline discussions v1\u0000${pairing.namespace}',
        ),
      );

  static Uint8List _random(int count) {
    final random = Random.secure();
    return Uint8List.fromList(List.generate(count, (_) => random.nextInt(256)));
  }

  static Future<File> _file(OfflineCacheKeyStore store, String name) async {
    final dir = await store.cacheDirectory();
    if (await FileSystemEntity.type(dir.path, followLinks: false) !=
        FileSystemEntityType.directory) {
      throw const OfflineCacheFailure();
    }
    return File('${dir.path}${Platform.pathSeparator}$name');
  }

  static Future<bool> _fileExists(File file) async {
    final type = await FileSystemEntity.type(file.path, followLinks: false);
    if (type == FileSystemEntityType.notFound) return false;
    if (type != FileSystemEntityType.file) throw const OfflineCacheFailure();
    return true;
  }

  static Future<Uint8List?> _readSealed(File file) async {
    if (!await _fileExists(file)) return null;
    final handle = await file.open();
    try {
      final bytes = await handle.read(_maxSealed + 1);
      if (bytes.length < _nonceBytes + _tagBytes ||
          bytes.length > _maxSealed ||
          bytes.length != await handle.length()) {
        throw const OfflineCacheFailure();
      }
      return bytes;
    } finally {
      await handle.close();
    }
  }

  Future<Uint8List?> _key({required bool create}) async {
    var encoded = await _store.readCacheKey();
    if (encoded == null) {
      if (!create) return null;
      final fresh = _random(_keyBytes);
      try {
        encoded = base64Encode(fresh);
        await _store.replaceCacheKey(encoded);
        if (await _store.readCacheKey() != encoded) {
          throw const OfflineCacheFailure();
        }
      } finally {
        fresh.fillRange(0, fresh.length, 0);
      }
    }
    if (encoded.length != 44) throw const OfflineCacheFailure();
    final key = base64Decode(encoded);
    if (key.length != _keyBytes) throw const OfflineCacheFailure();
    return key;
  }

  Uint8List _transform(
    bool encrypt,
    Uint8List key,
    Uint8List nonce,
    Uint8List payload,
  ) {
    final cipher = GCMBlockCipher(AESEngine())
      ..init(encrypt, AEADParameters(KeyParameter(key), 128, nonce, _binding));
    return cipher.process(payload);
  }

  bool _fresh(DateTime capture, DateTime now) =>
      !capture.isAfter(now) && now.difference(capture) <= maxAge;

  static String _text(Object? value, int length) {
    if (value is String && value.length <= length) return value;
    throw const OfflineCacheFailure();
  }

  static OfflineDiscussion _decode(Object? raw) {
    if (raw is! List ||
        raw.length != 7 ||
        !isAgencyUuid(raw[0]) ||
        !isAgencyUuid(raw[1]) ||
        raw[4] is! int ||
        raw[6] is! List ||
        (raw[6] as List).length > maxMessages) {
      throw const OfflineCacheFailure();
    }
    return OfflineDiscussion(
      roomId: raw[0] as String,
      threadId: raw[1] as String,
      roomName: _text(raw[2], maxTitleLength),
      threadTitle: _text(raw[3], maxTitleLength),
      capturedAt: DateTime.fromMillisecondsSinceEpoch(
        raw[4] as int,
        isUtc: true,
      ),
      draft: _text(raw[5], maxDraftLength),
      messages: List<OfflineMessage>.unmodifiable(
        (raw[6] as List).map((rawMessage) {
          if (rawMessage is! List || rawMessage.length != 4) {
            throw const OfflineCacheFailure();
          }
          return OfflineMessage(
            origin: _text(rawMessage[0], maxMessageMetadataLength),
            kind: _text(rawMessage[1], maxMessageMetadataLength),
            status: _text(rawMessage[2], maxMessageMetadataLength),
            content: _text(rawMessage[3], maxMessageLength),
          );
        }),
      ),
    );
  }

  @override
  Future<List<OfflineDiscussion>> read() async {
    try {
      final sealed = await _readSealed(await _file(_store, _name));
      if (sealed == null) return const [];
      final key = await _key(create: false);
      if (key == null) return const [];
      try {
        final plaintext = _transform(
          false,
          key,
          Uint8List.sublistView(sealed, 0, _nonceBytes),
          Uint8List.sublistView(sealed, _nonceBytes),
        );
        try {
          final entries = jsonDecode(utf8.decode(plaintext));
          if (entries is! List || entries.length > maxDiscussions) {
            throw const OfflineCacheFailure();
          }
          final now = _now();
          final scopes = <(String, String)>{};
          return List<OfflineDiscussion>.unmodifiable(
            entries.map(_decode).where((entry) {
              if (!scopes.add((entry.roomId, entry.threadId))) {
                throw const OfflineCacheFailure();
              }
              return _fresh(entry.capturedAt, now);
            }),
          );
        } finally {
          plaintext.fillRange(0, plaintext.length, 0);
        }
      } finally {
        key.fillRange(0, key.length, 0);
      }
    } catch (_) {
      throw const OfflineCacheFailure();
    }
  }

  Uint8List _encode(List<OfflineDiscussion> entries) {
    final now = _now();
    final recent = entries
        .take(maxDiscussions)
        .where((entry) => _fresh(entry.capturedAt, now))
        .toList(growable: false);
    final scopes = <(String, String)>{};
    // Reserve each draft and its metadata before spending space on history.
    // An unrepresentable draft set must leave the prior ciphertext intact.
    var remaining = maxPlaintextBytes - 2; // Outer list brackets.
    for (final entry in recent) {
      if (!scopes.add((entry.roomId, entry.threadId))) {
        throw const OfflineCacheFailure();
      }
      if (scopes.length > 1) remaining--; // Between discussions.
      remaining -= utf8.encode(jsonEncode(entry._encode(const []))).length;
      if (remaining < 0) throw const OfflineCacheFailure();
    }

    final records = <List<Object>>[];
    for (final entry in recent) {
      final history = <OfflineMessage>[];
      for (final message in entry.messages.reversed.take(maxMessages)) {
        final cost =
            utf8.encode(jsonEncode(message._encode())).length +
            (history.isEmpty ? 0 : 1);
        if (cost > remaining) break;
        remaining -= cost;
        history.add(message);
      }
      final record = entry._encode(history.reversed);
      _decode(record);
      records.add(record);
    }
    final bytes = utf8.encode(jsonEncode(records));
    if (bytes.length > maxPlaintextBytes) throw const OfflineCacheFailure();
    return bytes;
  }

  @override
  Future<void> write(List<OfflineDiscussion> entries) async {
    try {
      final plain = _encode(entries);
      Uint8List? key;
      try {
        key = (await _key(create: true))!;
        final nonce = _random(_nonceBytes);
        final sealed =
            (BytesBuilder(copy: false)
                  ..add(nonce)
                  ..add(_transform(true, key, nonce, plain)))
                .takeBytes();
        final destination = await _file(_store, _name);
        final stage = await _file(_store, '$_name.tmp');
        await _fileExists(destination); // Refuse to replace an unexpected type.
        if (await _fileExists(stage)) await stage.delete();
        try {
          await stage.writeAsBytes(sealed, flush: true);
          await stage.rename(destination.path);
          if (!listEquals(sealed, await _readSealed(destination))) {
            throw const OfflineCacheFailure();
          }
        } finally {
          if (await _fileExists(stage)) await stage.delete();
        }
      } finally {
        if (key != null) key.fillRange(0, key.length, 0);
        plain.fillRange(0, plain.length, 0);
      }
    } catch (_) {
      throw const OfflineCacheFailure();
    }
  }

  @override
  Future<void> clear() => clearStorage(_store);

  static Future<void> clearStorage(OfflineCacheKeyStore store) async {
    var failed = false;
    try {
      await store.removeCacheKey();
      failed = await store.readCacheKey() != null;
    } catch (_) {
      failed = true;
    }
    if (failed) {
      // Retire the old key even if the OS reports that deletion failed.
      try {
        final replacement = _random(_keyBytes);
        try {
          await store.replaceCacheKey(base64Encode(replacement));
        } finally {
          replacement.fillRange(0, replacement.length, 0);
        }
      } catch (_) {
        // Removal of ciphertext below is still required.
      }
    }
    for (final name in [_name, '$_name.tmp']) {
      try {
        final file = await _file(store, name);
        if (await _fileExists(file)) await file.delete();
        failed |= await _fileExists(file);
      } catch (_) {
        failed = true;
      }
    }
    if (failed) throw const OfflineCacheFailure();
  }
}
