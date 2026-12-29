import 'agency_pairing.dart';

class AuthorizationStamp {
  final Map<String, String> headers;
  final void Function() assertCurrent;
  AuthorizationStamp(this.headers, this.assertCurrent);
}

abstract interface class AgencyAuthorization {
  AgencyPairing get pairing;
  Object get authorizationContext;
  Future<AuthorizationStamp> authorize();
  void reject(int status);
}

class AuthTokens {
  final String accessToken, refreshToken;
  final Map<String, dynamic> claims;
  AuthTokens(this.accessToken, this.refreshToken, this.claims);
}

abstract interface class AuthDriver {
  Future<AuthTokens> login();
  Future<AuthTokens> refresh(String refreshToken);
  Future<void> close();
}
