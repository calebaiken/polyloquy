import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/oidc_transport.dart';

import 'auth_support.dart';

void main() {
  test('setup rejects duplicate decoded keys and retains ordinary escaped JSON strings', () {
    final encoded = jsonEncode(setupFields());
    for (final prefix in [
      '"origin":"https://foreign.example",',
      '"orig\\u0069n":"https://foreign.example",',
      '"version":1,',
      '"epoch":"22222222-2222-4222-8222-222222222222",',
    ]) {
      expect(
        () => AgencyPairing.parse('{$prefix${encoded.substring(1)}'),
        throwsA(isA<AuthFailure>()),
      );
    }
    final escaped = encoded.replaceFirst('"origin"', '"orig\\u0069n"');
    expect(AgencyPairing.parse(escaped).namespace, pairingFixture().namespace);
    for (final malformed in [
      '${encoded.substring(0, encoded.length - 1)},}',
      '$encoded{}',
      encoded.replaceFirst('"version":1', '"version":1.0'),
      encoded.replaceFirst('"version":1', '"version":1e0'),
      encoded.replaceFirst('"owner-fixture"', '"bad\\q"'),
    ]) {
      expect(() => AgencyPairing.parse(malformed), throwsA(isA<AuthFailure>()));
    }
  });
  test('Apple callback must match the exact setup path authority state issuer and bounded unique response fields', () {
    final p = AgencyPairing.parse(
      jsonEncode({
        ...setupFields(),
        'platform': 'ios',
        'redirectUri': 'app.polyloquy:/callback',
      }),
    );
    final valid = 'app.polyloquy:/callback?state=expected&code=synthetic';
    expect(
      validateAuthorizationCallback(
        valid,
        p,
        'expected',
      ).queryParameters['code'],
      'synthetic',
    );
    for (final raw in [
      'app.polyloquy:/foreign?state=expected&code=x',
      'app.polyloquy://foreign/callback?state=expected&code=x',
      'APP.POLYLOQUY:/callback?state=expected&code=x',
      'app.polyloquy:/callback?state=foreign&code=x',
      'app.polyloquy:/callback?state=expected&state=expected&code=x',
      'app.polyloquy:/callback?state=expected&code=x&id_token=forbidden',
      'app.polyloquy:/callback?state=expected&code=x&iss=https%3A%2F%2Fforeign.example',
      'app.polyloquy:/callback?state=%FF&code=x',
      'app.polyloquy:/callback?state=expected&code=',
      'app.polyloquy:/callback?state=expected&code=x#fragment',
      '$valid&error=ambiguous',
    ]) {
      expect(
        () => validateAuthorizationCallback(raw, p, 'expected'),
        throwsA(isA<AuthFailure>()),
        reason: raw.split('?').first,
      );
    }
  });
}
