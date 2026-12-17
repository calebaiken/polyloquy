import 'package:flutter_test/flutter_test.dart';
import 'package:polyloquy/agency_pairing.dart';
import 'package:polyloquy/credential_store.dart';
import 'package:win32/win32.dart' as win;

void main() {
  const ambiguous = win.Win32Result(value: false, error: win.ERROR_SUCCESS);
  const absent = win.Win32Result(value: false, error: win.ERROR_NOT_FOUND);
  const denied = win.Win32Result(value: false, error: win.ERROR_ACCESS_DENIED);
  // A successful call's return value takes precedence over stale last-error.
  const present = win.Win32Result(value: true, error: win.ERROR_NOT_FOUND);

  bool check(List<win.Win32Result<bool>> observations) {
    var calls = 0;
    try {
      return WindowsCredentialStore.credentialFound(
        () => observations[calls++],
        'session',
      );
    } finally {
      expect(calls, observations.length);
    }
  }

  test('a definitive credential read never needs a second call', () {
    expect(check([absent]), isFalse);
    expect(check([present]), isTrue);
    expect(() => check([denied]), throwsA(isA<AuthFailure>()));
  });

  test('a zero-error failure requires explicit confirmation of absence', () {
    expect(check([ambiguous, absent]), isFalse);
    expect(check([ambiguous, present]), isTrue);
  });

  test(
    'a second failed read cannot hide an error or trigger another retry',
    () {
      for (final finalResult in [denied, ambiguous]) {
        expect(
          () => check([ambiguous, finalResult]),
          throwsA(isA<AuthFailure>()),
        );
      }
    },
  );
}
