import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:flutter/foundation.dart' show listEquals, visibleForTesting;
import 'package:pointycastle/export.dart';

import 'agency_inbox.dart' show InboxLocalState;
import 'agency_pairing.dart';
import 'agency_run_plan.dart';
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

/// Readings and drafts may have a separate, unconfirmed mock submission.
/// Approval decisions, access tokens and event cursors are never cached.
class OfflineDiscussion {
  final String roomId, threadId, roomName, threadTitle, draft;
  final DateTime capturedAt;
  final List<OfflineMessage> messages;
  final PendingSubmission? pending;
  final InboxLocalState? inbox;
  bool get hasUnconfirmedWrite => pending != null || inbox?.hasPending == true;
  const OfflineDiscussion({
    required this.roomId,
    required this.threadId,
    required this.roomName,
    required this.threadTitle,
    required this.capturedAt,
    required this.messages,
    required this.draft,
    this.pending,
    this.inbox,
  });

  OfflineDiscussion withDraft(String draft) => withLocalState(draft, pending);

  OfflineDiscussion withLocalState(String draft, PendingSubmission? pending) =>
      _copy(draft, pending, inbox);

  OfflineDiscussion withInbox(InboxLocalState? state) =>
      _copy(draft, pending, state);

  OfflineDiscussion forOfflineReading() => _copy(draft, null, null);

  OfflineDiscussion _copy(
    String draft,
    PendingSubmission? pending,
    InboxLocalState? inbox,
  ) => OfflineDiscussion(
    roomId: roomId,
    threadId: threadId,
    roomName: roomName,
    threadTitle: threadTitle,
    capturedAt: capturedAt,
    messages: messages,
    draft: draft,
    pending: pending,
    inbox: inbox,
  );

  List<Object?> _encode(Iterable<OfflineMessage> messages) => [
    roomId,
    threadId,
    roomName,
    threadTitle,
    capturedAt.millisecondsSinceEpoch,
    draft,
    messages.map((message) => message._encode()).toList(growable: false),
    // Seven-field readings and eight-field run records retain their old shape.
    // A mailbox extension uses field nine with a nullable run in field eight.
    if (pending case final request?)
      [
        1,
        request.requestKey,
        request.prompt,
        request.plan.mode.name,
        for (final agent in request.plan.agents)
          [agent.id, agent.modelId, agent.label, agent.version],
      ]
    else if (inbox != null)
      null,
    if (inbox case final state?) state.encode(),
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
  final String _namespace;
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
    : _namespace = pairing.namespace,
      _binding = Uint8List.fromList(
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

  // Format 1 reconstructs only MockRunPlan's fixed limits and ordered roster.
  // A future change to admission fields must use a different format version.
  PendingSubmission _decodePending(Object? raw, String room, String thread) {
    if (raw is! List ||
        raw.length < 5 ||
        raw.length > 12 ||
        raw[0] != 1 ||
        raw[0] is! int ||
        raw[1] is! String ||
        (raw[1] as String).length != 40 ||
        !RegExp(r'^[0-9a-f]{40}$').hasMatch(raw[1] as String)) {
      throw const OfflineCacheFailure();
    }
    final prompt = _text(raw[2], maxDraftLength);
    if (prompt.trim().isEmpty) throw const OfflineCacheFailure();
    final mode = DiscussionMode.values.byName(_text(raw[3], 24));
    final roster = raw.skip(4).map<MockAgent>((item) {
      if (item is! List ||
          item.length != 4 ||
          !isAgencyUuid(item[0]) ||
          item[3] is! int ||
          (item[3] as int) < 1) {
        throw const OfflineCacheFailure();
      }
      final modelId = _text(item[1], 256);
      if (modelId.isEmpty) throw const OfflineCacheFailure();
      return (
        id: item[0] as String,
        modelId: modelId,
        label: _text(item[2], maxTitleLength),
        version: item[3] as int,
      );
    });
    return PendingSubmission(
      origin: _namespace,
      roomId: room,
      threadId: thread,
      prompt: prompt,
      requestKey: raw[1] as String,
      plan: MockRunPlan(mode, roster),
    );
  }

  OfflineDiscussion _decode(Object? raw) {
    if (raw is! List ||
        raw.length < 7 ||
        raw.length > 9 ||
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
      pending: raw.length == 8 || (raw.length == 9 && raw[7] != null)
          ? _decodePending(raw[7], raw[0] as String, raw[1] as String)
          : null,
      inbox: raw.length == 9
          ? InboxLocalState.decode(raw[0] as String, raw[1] as String, raw[8])
          : null,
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
    // Never silently omit a pending request when space or freshness runs out.
    final keys = <String>{};
    for (final entry in entries) {
      final inbox = entry.inbox;
      if (inbox != null &&
          (inbox.roomId != entry.roomId ||
              inbox.threadId != entry.threadId ||
              (inbox.hasPending &&
                  (!recent.contains(entry) || !keys.add(inbox.requestKey!))))) {
        throw const OfflineCacheFailure();
      }
      final pending = entry.pending;
      if (pending != null &&
          (!recent.contains(entry) ||
              pending.origin != _namespace ||
              entry.roomId != pending.roomId ||
              entry.threadId != pending.threadId ||
              !keys.add(pending.requestKey) ||
              entry.draft == pending.prompt)) {
        throw const OfflineCacheFailure();
      }
    }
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

    final records = <List<Object?>>[];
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

  static Future<bool> _removeCacheFile(
    OfflineCacheKeyStore store,
    String name,
  ) async {
    // A Windows reader can briefly deny deletion even after our own handles
    // close. The key has already been retired or its failure recorded. Only
    // retry a sharing violation, rechecking directory and file type each time.
    for (var attempt = 0; ; attempt++) {
      final file = await _file(store, name);
      if (!await _fileExists(file)) return true;
      try {
        await file.delete();
        return !await _fileExists(file);
      } on FileSystemException catch (error) {
        if (!Platform.isWindows ||
            error.osError?.errorCode != 32 ||
            attempt >= 4) {
          rethrow;
        }
        await Future<void>.delayed(Duration(milliseconds: 20 << attempt));
      }
    }
  }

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
        if (!await _removeCacheFile(store, name)) failed = true;
      } catch (_) {
        failed = true;
      }
    }
    if (failed) throw const OfflineCacheFailure();
  }
}
