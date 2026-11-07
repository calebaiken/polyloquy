import 'dart:convert';

import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/credential_store.dart';
import 'package:polyloquy/session_authorization.dart';

Map<String, dynamic> setupFields({
  String origin = 'https://agency.example',
  String issuer = 'https://identity.example/realms/private',
}) => {
  'version': 1,
  'origin': origin,
  'issuer': issuer,
  'redirectUri': 'http://127.0.0.1:18282/callback',
  'clientId': 'polyloquy-device-0123456789abcdef0123456789abcdef',
  'ownerSubject': 'owner-fixture',
  'agencyId': '11111111-1111-4111-8111-111111111111',
  'epoch': '22222222-2222-4222-8222-222222222222',
  'accountId': '33333333-3333-4333-8333-333333333333',
  'workspaceId': '44444444-4444-4444-8444-444444444444',
  'platform': 'windows',
};
AgencyPairing pairingFixture() =>
    AgencyPairing.parse(jsonEncode(setupFields()));
Map<String, dynamic> sessionFixture(AgencyPairing p) => {
  'id': p.agencyId,
  'epoch': p.epoch,
  'accountId': p.accountId,
  'workspaceId': p.workspaceId,
  'protocolVersion': 1,
  'issuer': p.issuer.toString(),
  'deviceId': '55555555-5555-4555-8555-555555555555',
};
AuthTokens tokenFixture(
  AgencyPairing p, {
  String access = 'synthetic-access',
  String refresh = 'synthetic-refresh',
  int seconds = 300,
}) => AuthTokens(access, refresh, {
  'sub': p.ownerSubject,
  'iss': p.issuer.toString(),
  'azp': p.clientId,
  'exp': DateTime.now().millisecondsSinceEpoch ~/ 1000 + seconds,
});

class MemoryCredentials implements CredentialStore {
  String? value;
  bool opened = false, failRemove = false;
  final writes = <String>[];
  Future<void> Function(String)? beforeWrite;
  Future<void> Function()? beforeRead;
  @override
  Future<void> open() async {
    opened = true;
  }

  @override
  Future<String?> read() async {
    if (!opened) throw StateError('closed');
    await beforeRead?.call();
    return value;
  }

  @override
  Future<void> replace(String next) async {
    if (!opened) throw StateError('closed');
    await beforeWrite?.call(next);
    value = next;
    writes.add(next);
  }

  @override
  Future<void> remove() async {
    if (failRemove) throw StateError('synthetic delete refusal');
    value = null;
  }

  @override
  Future<void> close() async {
    opened = false;
  }
}

class FakeAuthDriver implements AuthDriver {
  final AgencyPairing pairing;
  int loginCalls = 0, refreshCalls = 0;
  bool closed = false;
  Future<AuthTokens> Function()? onLogin;
  Future<AuthTokens> Function(String)? onRefresh;
  FakeAuthDriver(this.pairing);
  @override
  Future<AuthTokens> login() async {
    loginCalls++;
    return onLogin != null ? onLogin!() : tokenFixture(pairing);
  }

  @override
  Future<AuthTokens> refresh(String old) async {
    refreshCalls++;
    return onRefresh != null
        ? onRefresh!(old)
        : tokenFixture(pairing, refresh: 'synthetic-rotated');
  }

  @override
  Future<void> close() async {
    closed = true;
  }
}
