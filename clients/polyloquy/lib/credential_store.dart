import 'dart:convert';
import 'dart:ffi';
import 'dart:io';

import 'package:ffi/ffi.dart';
import 'package:win32/win32.dart';

import 'agency_pairing.dart';

abstract interface class CredentialStore {
  Future<void> open();
  Future<String?> read();
  Future<void> replace(String value);
  Future<void> remove();
  Future<void> close();
}

/// A single generic per-user credential, without encrypted-file fallback.
/// The byte lock excludes other application instances across Windows sessions.
class WindowsCredentialStore implements CredentialStore {
  final String _target, _lockPath;
  RandomAccessFile? _lease;
  static const maxBytes = 2560;
  WindowsCredentialStore()
    : _target = 'Polyloquy.owner-session.v1',
      _lockPath = _defaultLock();
  WindowsCredentialStore.forTest(String target, String lockPath)
    : _target = target,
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
  Future<String?> read() async {
    _check();
    return using((arena) {
      final result = arena<Pointer<CREDENTIAL>>();
      final read = CredRead(
        PCWSTR(_target.toNativeUtf16(allocator: arena)),
        CRED_TYPE_GENERIC,
        result,
      );
      if (!read.value) {
        if (read.error == ERROR_NOT_FOUND) return null;
        throw const AuthFailure('Protected session could not be read');
      }
      try {
        final record = result.value.ref, size = record.CredentialBlobSize;
        if (record.Type != CRED_TYPE_GENERIC || size < 1 || size > maxBytes) {
          throw const AuthFailure('Invalid protected session');
        }
        return utf8.decode(
          record.CredentialBlob.asTypedList(size),
          allowMalformed: false,
        );
      } catch (_) {
        throw const AuthFailure('Invalid protected session; sign in again');
      } finally {
        CredFree(result.value);
      }
    });
  }

  @override
  Future<void> replace(String value) async {
    _check();
    final bytes = utf8.encode(value);
    if (bytes.isEmpty || bytes.length > maxBytes) {
      throw const AuthFailure(
        'Session exceeds protected storage capacity; sign in again',
      );
    }
    using((arena) {
      final record = arena<CREDENTIAL>(), blob = arena<Uint8>(bytes.length);
      blob.asTypedList(bytes.length).setAll(0, bytes);
      record.ref
        ..Type = CRED_TYPE_GENERIC
        ..TargetName = PWSTR(_target.toNativeUtf16(allocator: arena))
        ..Persist = CRED_PERSIST_LOCAL_MACHINE
        ..CredentialBlobSize = bytes.length
        ..CredentialBlob = blob
        ..UserName = PWSTR('Polyloquy'.toNativeUtf16(allocator: arena));
      if (!CredWrite(record, 0).value) {
        throw const AuthFailure('Protected session could not be saved');
      }
      blob.asTypedList(bytes.length).fillRange(0, bytes.length, 0);
    });
  }

  @override
  Future<void> remove() async {
    _check();
    using((arena) {
      final removed = CredDelete(
        PCWSTR(_target.toNativeUtf16(allocator: arena)),
        CRED_TYPE_GENERIC,
      );
      if (!removed.value && removed.error != ERROR_NOT_FOUND) {
        throw const AuthFailure('Protected session could not be cleared');
      }
    });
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
