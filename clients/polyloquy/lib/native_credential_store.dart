import 'dart:io';
import 'dart:convert';

import 'package:flutter/services.dart';

import 'agency_pairing.dart';
import 'credential_store.dart';

CredentialStore nativeCredentialStore() {
  if (Platform.isWindows) return WindowsCredentialStore();
  if (Platform.isIOS) return KeychainCredentialStore();
  throw const AuthFailure(
    'Secure sign-in is currently supported on Windows and iPhone only',
  );
}

class KeychainCredentialStore implements CredentialStore, OfflineCacheKeyStore {
  final MethodChannel _channel;
  final bool _testPlatform;
  String? _lease;
  Future<void>? _closing;
  KeychainCredentialStore()
    : _channel = const MethodChannel('app.polyloquy/credentials'),
      _testPlatform = false;
  KeychainCredentialStore.forTest(this._channel) : _testPlatform = true;
  @override
  Future<void> open() async {
    if (_closing != null) {
      throw const AuthFailure('Protected storage close is still pending');
    }
    if (_lease != null) return;
    if (!Platform.isIOS && !_testPlatform) {
      throw const AuthFailure('iPhone Keychain unavailable');
    }
    final lease = await _channel.invokeMethod<String>('open');
    if (lease == null || lease.isEmpty) {
      throw const AuthFailure('Protected storage ownership unavailable');
    }
    _lease = lease;
  }

  void _check() {
    if (_lease == null || _closing != null) {
      throw const AuthFailure('Protected storage unavailable');
    }
  }

  @override
  Future<String?> read() async {
    _check();
    return _channel.invokeMethod<String>('read', {'lease': _lease});
  }

  @override
  Future<void> replace(String value) async {
    _check();
    if (utf8.encode(value).length > WindowsCredentialStore.maxBytes) {
      throw const AuthFailure('Session exceeds protected storage capacity');
    }
    await _channel.invokeMethod<void>('replace', {
      'lease': _lease,
      'value': value,
    });
  }

  @override
  Future<void> remove() async {
    _check();
    await _channel.invokeMethod<void>('remove', {'lease': _lease});
  }

  Future<T?> _cacheCall<T>(String method, {String? value}) async {
    _check();
    final lease = _lease;
    final result = await _channel.invokeMethod<T>(method, {
      'lease': lease,
      'value': ?value,
    });
    if (_lease != lease || _closing != null) {
      throw const AuthFailure('Protected storage unavailable');
    }
    return result;
  }

  @override
  Future<String?> readCacheKey() async {
    final value = await _cacheCall<String>('readCacheKey');
    if (value != null &&
        (value.isEmpty ||
            utf8.encode(value).length > WindowsCredentialStore.maxBytes)) {
      throw const AuthFailure('Invalid protected cache key');
    }
    return value;
  }

  @override
  Future<void> replaceCacheKey(String value) async {
    if (value.isEmpty ||
        utf8.encode(value).length > WindowsCredentialStore.maxBytes) {
      throw const AuthFailure(
        'Offline cache key exceeds protected storage capacity',
      );
    }
    await _cacheCall<void>('replaceCacheKey', value: value);
  }

  @override
  Future<void> removeCacheKey() async {
    await _cacheCall<void>('removeCacheKey');
  }

  @override
  Future<Directory> cacheDirectory() async {
    final path = await _cacheCall<String>('cacheDirectory');
    if (path == null || path.isEmpty || !Directory(path).isAbsolute) {
      throw const AuthFailure('Offline cache directory unavailable');
    }
    return Directory(path);
  }

  @override
  Future<void> close() {
    if (_closing != null) return _closing!;
    final lease = _lease;
    if (lease == null) return Future.value();
    late final Future<void> closing;
    closing = _channel
        .invokeMethod<void>('close', {'lease': lease})
        .then((_) {
          if (_lease == lease) _lease = null;
        })
        .whenComplete(() {
          if (identical(_closing, closing)) _closing = null;
        });
    _closing = closing;
    return closing;
  }
}
