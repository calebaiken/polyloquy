import 'dart:convert';
import 'dart:ffi';
import 'dart:io';

import 'package:ffi/ffi.dart';
import 'package:flutter/foundation.dart' show visibleForTesting;
import 'package:win32/win32.dart';

import 'agency_pairing.dart';

abstract interface class CredentialStore {
  Future<void> open();
  Future<String?> read();
  Future<void> replace(String value);
  Future<void> remove();
  Future<void> close();
}

/// Cache key custody shares the existing protected storage lease.
abstract interface class OfflineCacheKeyStore {
  Future<String?> readCacheKey();
  Future<void> replaceCacheKey(String value);
  Future<void> removeCacheKey();
  Future<Directory> cacheDirectory();
}

/// Separate generic per-user credentials for sessions and offline cache keys.
/// The byte lock excludes other application instances across Windows sessions.
class WindowsCredentialStore implements CredentialStore, OfflineCacheKeyStore {
  final String _target, _cacheTarget, _lockPath, _cacheName;
  RandomAccessFile? _lease;
  static const maxBytes = 2560;
  WindowsCredentialStore()
    : _target = 'Polyloquy.owner-session.v1',
      _cacheTarget = 'Polyloquy.offline-cache-key.v1',
      _cacheName = 'offline-cache-v1',
      _lockPath = _defaultLock();
  WindowsCredentialStore.forTest(String target, String lockPath)
    : _target = target,
      _cacheTarget = '$target.offline-cache-key.v1',
      _cacheName = '$target.offline-cache-v1',
      _lockPath = lockPath {
    if (!RegExp(r'^Polyloquy\.test\.[a-zA-Z0-9_-]{16,80}$').hasMatch(target)) {
      throw const AuthFailure('Invalid isolated credential target');
    }
  }
  static String _defaultLock() {
    if (!Platform.isWindows) {
      throw const AuthFailure('Windows protected storage unavailable');
    }
    return using((arena) {
      final path = SHGetKnownFolderPath(
        FOLDERID_LocalAppData.toNative(allocator: arena),
        KNOWN_FOLDER_FLAG(0),
        null,
      );
      try {
        return '${path.toDartString()}/Polyloquy/session.lock';
      } finally {
        CoTaskMemFree(path);
      }
    });
  }

  void _check() {
    if (!Platform.isWindows || _lease == null) {
      throw const AuthFailure(
        'Protected storage is unavailable or owned by another instance',
      );
    }
  }

  @override
  Future<void> open() async {
    if (_lease != null) return;
    if (!Platform.isWindows) {
      throw const AuthFailure('Windows protected storage is unavailable');
    }
    RandomAccessFile? handle;
    try {
      await File(_lockPath).parent.create(recursive: true);
      handle = await File(_lockPath).open(mode: FileMode.append);
      await handle.lock(FileLock.exclusive, 0, 1);
      _lease = handle;
    } catch (_) {
      await handle?.close();
      throw const AuthFailure(
        'Close the other Polyloquy instance before signing in',
      );
    }
  }

  @override
  Future<String?> read() => _readProtected(_target, 'session');

  @override
  Future<String?> readCacheKey() => _readProtected(_cacheTarget, 'cache key');

  // A cold engine can see FALSE paired with a zero last-error code after
  // deletion. Repeat only that ambiguous read, synchronously under the same
  // lease. Only an explicit ERROR_NOT_FOUND can establish absence.
  @visibleForTesting
  static bool credentialFound(Win32Result<bool> Function() read, String kind) {
    var result = read();
    if (!result.value && result.error == ERROR_SUCCESS) result = read();
    if (result.value) return true;
    if (result.error == ERROR_NOT_FOUND) return false;
    throw AuthFailure('Protected $kind could not be read');
  }

  Future<String?> _readProtected(String target, String kind) async {
    _check();
    return using((arena) {
      final result = arena<Pointer<CREDENTIAL>>();
      final name = PCWSTR(target.toNativeUtf16(allocator: arena));
      if (!credentialFound(
        () => CredRead(name, CRED_TYPE_GENERIC, result),
        kind,
      )) {
        return null;
      }
      try {
        final record = result.value.ref, size = record.CredentialBlobSize;
        if (record.Type != CRED_TYPE_GENERIC || size < 1 || size > maxBytes) {
          throw const FormatException();
        }
        return utf8.decode(
          record.CredentialBlob.asTypedList(size),
          allowMalformed: false,
        );
      } catch (_) {
        throw AuthFailure('Invalid protected $kind; sign in again');
      } finally {
        CredFree(result.value);
      }
    });
  }

  @override
  Future<void> replace(String value) =>
      _replaceProtected(_target, 'session', value);

  @override
  Future<void> replaceCacheKey(String value) =>
      _replaceProtected(_cacheTarget, 'cache key', value);

  Future<void> _replaceProtected(
    String target,
    String kind,
    String value,
  ) async {
    _check();
    final bytes = utf8.encode(value);
    if (bytes.isEmpty || bytes.length > maxBytes) {
      throw AuthFailure(
        '${kind == 'session' ? 'Session' : 'Offline cache key'} exceeds protected storage capacity; sign in again',
      );
    }
    using((arena) {
      final record = arena<CREDENTIAL>(), blob = arena<Uint8>(bytes.length);
      blob.asTypedList(bytes.length).setAll(0, bytes);
      record.ref
        ..Type = CRED_TYPE_GENERIC
        ..TargetName = PWSTR(target.toNativeUtf16(allocator: arena))
        ..Persist = CRED_PERSIST_LOCAL_MACHINE
        ..CredentialBlobSize = bytes.length
        ..CredentialBlob = blob
        ..UserName = PWSTR('Polyloquy'.toNativeUtf16(allocator: arena));
      try {
        if (!CredWrite(record, 0).value) {
          throw AuthFailure('Protected $kind could not be saved');
        }
      } finally {
        blob.asTypedList(bytes.length).fillRange(0, bytes.length, 0);
      }
    });
  }

  @override
  Future<void> remove() => _removeProtected(_target, 'session');

  @override
  Future<void> removeCacheKey() => _removeProtected(_cacheTarget, 'cache key');

  Future<void> _removeProtected(String target, String kind) async {
    _check();
    using((arena) {
      final removed = CredDelete(
        PCWSTR(target.toNativeUtf16(allocator: arena)),
        CRED_TYPE_GENERIC,
      );
      if (!removed.value && removed.error != ERROR_NOT_FOUND) {
        throw AuthFailure('Protected $kind could not be cleared');
      }
    });
  }

  static void _checkCacheDirectory(Directory directory) {
    final path = directory.path.replaceAll('/', '\\');
    final attributes = using(
      (arena) =>
          GetFileAttributes(PCWSTR(path.toNativeUtf16(allocator: arena))).value,
    );
    if ((attributes & FILE_ATTRIBUTE_DIRECTORY) == 0 ||
        (attributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) {
      throw const AuthFailure('Offline cache directory unavailable');
    }
  }

  @override
  Future<Directory> cacheDirectory() async {
    _check();
    final lease = _lease;
    final application = File(_lockPath).parent;
    _checkCacheDirectory(application);
    final directory = Directory('${application.path}/$_cacheName');
    await directory.create();
    _checkCacheDirectory(application);
    _checkCacheDirectory(directory);
    if (!identical(lease, _lease)) {
      throw const AuthFailure('Protected storage unavailable');
    }
    return directory;
  }

  @override
  Future<void> close() async {
    final lease = _lease;
    _lease = null;
    if (lease != null) {
      try {
        await lease.unlock(0, 1);
      } finally {
        await lease.close();
      }
    }
  }
}
