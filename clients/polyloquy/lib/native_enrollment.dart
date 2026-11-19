import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'agency_pairing.dart';

final _ticket = RegExp(r'^[a-zA-Z0-9_-]{43}$');
final _jsonType = RegExp(
  r'^application/json(?:[ \t]*;[ \t]*charset=(?:utf-8|"utf-8"))?$',
  caseSensitive: false,
);

bool hasBindingJsonType(HttpHeaders headers) {
  final types = headers[HttpHeaders.contentTypeHeader];
  return types != null && types.length == 1 && _jsonType.hasMatch(types.single);
}

class EnrollmentInvitation {
  final String id, ticket;

  static bool validTicket(String value) =>
      value.length == 43 && _ticket.hasMatch(value);

  EnrollmentInvitation(this.id, this.ticket) {
    if (!isAgencyUuid(id) || !validTicket(ticket)) {
      throw const AuthFailure('Check the enrollment ID and single-use ticket.');
    }
  }

  /// Submit once. Only a lost transport response after dispatch permits
  /// reconciliation without a receipt. The caller must verify /api/session
  /// for this exact newly authenticated installation in either case.
  Future<String?> claim(
    AgencyPairing pairing,
    String access,
    void Function() assertCurrent,
  ) async {
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 5);
    var awaitingResponse = false;
    var finished = false;
    try {
      return await (() async {
        final request = await client.postUrl(
          pairing.origin.resolve('/api/enrollments/claim'),
        );
        if (finished) throw const AuthFailure('Enrollment stopped.');
        assertCurrent();
        request.followRedirects = false;
        request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $access');
        pairing.bindingHeaders.forEach(request.headers.set);
        request.headers.contentType = ContentType.json;
        final body = utf8.encode(
          jsonEncode({'enrollmentId': id, 'ticket': ticket}),
        );
        request.contentLength = body.length;
        awaitingResponse = true;
        request.add(body);
        final response = await request.close();
        awaitingResponse = false;
        assertCurrent();
        if (response.statusCode != HttpStatus.ok ||
            !hasBindingJsonType(response.headers)) {
          throw const AuthFailure('Enrollment could not be confirmed.');
        }
        final bytes = <int>[];
        await for (final chunk in response) {
          if (bytes.length + chunk.length > 4096) {
            throw const AuthFailure('Invalid enrollment confirmation.');
          }
          bytes.addAll(chunk);
        }
        assertCurrent();
        final receipt = AgencyPairing.decodeBindingFields(utf8.decode(bytes));
        if (receipt.length != 4 ||
            receipt['enrollmentId'] != id ||
            receipt['clientId'] != pairing.clientId ||
            receipt['state'] != 'active' ||
            !isAgencyUuid(receipt['deviceId'])) {
          throw const AuthFailure('Invalid enrollment confirmation.');
        }
        return receipt['deviceId'] as String;
      })().timeout(const Duration(seconds: 8));
    } on TimeoutException {
      if (!awaitingResponse) rethrow;
    } on SocketException {
      if (!awaitingResponse) rethrow;
    } on HttpException {
      if (!awaitingResponse) rethrow;
    } finally {
      finished = true;
      client.close(force: true);
    }
    assertCurrent();
    return null;
  }
}
