import 'dart:convert';

final _uuidPattern = RegExp(
  r'^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$',
);
bool isAgencyUuid(Object? id) =>
    id is String && id.length == 36 && _uuidPattern.hasMatch(id);

class AuthFailure implements Exception {
  final String message;
  final String? code;
  const AuthFailure(this.message, [this.code]);
  @override
  String toString() => message;
}

/// Public configuration copied through the trusted operator/enrollment path.
/// It contains no credential and never takes discovery settings from a token.
class AgencyPairing {
  final Uri origin, issuer, redirectUri;
  final String clientId, ownerSubject, agencyId, epoch, accountId, workspaceId;
  final String platform;
  final bool testLoopback;
  const AgencyPairing._({
    required this.origin,
    required this.issuer,
    required this.redirectUri,
    required this.clientId,
    required this.ownerSubject,
    required this.agencyId,
    required this.epoch,
    required this.accountId,
    required this.workspaceId,
    required this.platform,
    required this.testLoopback,
  });

  // The setup schema is a flat object of strings plus version1. Standard Dart
  // decoding validates each JSON string; the scanner preserves duplicate keys
  // so they cannot silently choose a different origin or owner by ordering.
  static Map<String, dynamic> decodeBindingFields(String text) {
    var offset = 0;
    void space() {
      while (offset < text.length && ' \t\r\n'.contains(text[offset])) {
        offset++;
      }
    }

    void punctuation(String expected) {
      space();
      if (offset >= text.length || text[offset] != expected) {
        throw const FormatException();
      }
      offset++;
    }

    String string() {
      space();
      final match = RegExp(r'"(?:[^"\\\x00-\x1f]|\\.)*"')
          .matchAsPrefix(text, offset);
      if (match == null) throw const FormatException();
      offset = match.end;
      final value = jsonDecode(match.group(0)!);
      if (value is! String) throw const FormatException();
      return value;
    }

    final values = <String, dynamic>{};
    punctuation('{');
    space();
    if (offset < text.length && text[offset] == '}') {
      offset++;
    } else {
      for (;;) {
        final key = string();
        if (values.containsKey(key)) {
          throw const FormatException('Duplicate setup key');
        }
        punctuation(':');
        space();
        if (offset < text.length && text[offset] == '"') {
          values[key] = string();
        } else if (offset < text.length && text[offset] == '1') {
          values[key] = 1;
          offset++;
        } else {
          throw const FormatException();
        }
        space();
        if (offset < text.length && text[offset] == '}') {
          offset++;
          break;
        }
        punctuation(',');
      }
    }
    space();
    if (offset != text.length) throw const FormatException();
    return values;
  }

  static AgencyPairing parse(String text, {bool testLoopback = false}) {
    const invalid = AuthFailure(
      'Invalid agency setup. Obtain a fresh setup from your trusted operator.',
    );
    if (utf8.encode(text).length > 4096) throw invalid;
    try {
      final value = decodeBindingFields(text);
      const keys = {
        'version',
        'origin',
        'issuer',
        'redirectUri',
        'clientId',
        'ownerSubject',
        'agencyId',
        'epoch',
        'accountId',
        'workspaceId',
        'platform',
      };
      if (value.length != keys.length ||
          !value.keys.every(keys.contains) ||
          value['version'] != 1) {
        throw invalid;
      }
      String field(String key) {
        final item = value[key];
        if (item is! String ||
            item.isEmpty ||
            item.length > 1024 ||
            item.contains(RegExp(r'[\x00-\x20\x7f]'))) {
          throw invalid;
        }
        return item;
      }

      Uri trusted(String raw, {bool realm = false}) {
        final uri = Uri.parse(raw);
        if (uri.toString() != raw ||
            !uri.hasAuthority ||
            uri.userInfo.isNotEmpty ||
            uri.hasQuery ||
            uri.hasFragment ||
            uri.host.isEmpty ||
            !(uri.scheme == 'https' ||
                testLoopback &&
                    uri.scheme == 'http' &&
                    uri.host == '127.0.0.1' &&
                    uri.hasPort) ||
            (realm
                ? !RegExp(r'^/realms/[a-zA-Z0-9_-]{1,80}$').hasMatch(uri.path)
                : uri.path.isNotEmpty && uri.path != '/')) {
          throw invalid;
        }
        return realm ? uri : uri.replace(path: '/');
      }

      final origin = trusted(field('origin')),
          issuer = trusted(field('issuer'), realm: true);
      final platform = field('platform'),
          redirect = Uri.parse(field('redirectUri'));
      if (platform == 'windows') {
        if (redirect.scheme != 'http' ||
            redirect.host != '127.0.0.1' ||
            !redirect.hasPort ||
            redirect.port < 1024 ||
            redirect.port > 65535 ||
            redirect.path != '/callback' ||
            redirect.hasQuery ||
            redirect.hasFragment ||
            redirect.userInfo.isNotEmpty) {
          throw invalid;
        }
      } else if (platform != 'ios' ||
          redirect.toString() != 'app.polyloquy:/callback') {
        throw invalid;
      }
      final client = field('clientId'), subject = field('ownerSubject');
      if (!RegExp(r'^polyloquy-device-[a-zA-Z0-9_-]{16,80}$')
              .hasMatch(client) ||
          subject.length > 256) {
        throw invalid;
      }
      final ids = [
        field('agencyId'),
        field('epoch'),
        field('accountId'),
        field('workspaceId'),
      ];
      if (!ids.every(isAgencyUuid)) {
        throw invalid;
      }
      return AgencyPairing._(
        origin: origin,
        issuer: issuer,
        redirectUri: redirect,
        clientId: client,
        ownerSubject: subject,
        agencyId: ids[0],
        epoch: ids[1],
        accountId: ids[2],
        workspaceId: ids[3],
        platform: platform,
        testLoopback: testLoopback,
      );
    } catch (_) {
      throw invalid;
    }
  }

  Map<String, dynamic> toJson() => {
    'version': 1,
    'origin': origin.origin,
    'issuer': issuer.toString(),
    'redirectUri': redirectUri.toString(),
    'clientId': clientId,
    'ownerSubject': ownerSubject,
    'agencyId': agencyId,
    'epoch': epoch,
    'accountId': accountId,
    'workspaceId': workspaceId,
    'platform': platform,
  };
  String get namespace => jsonEncode(toJson());
  Map<String, String> get bindingHeaders => {
    'x-polyloquy-agency': agencyId,
    'x-polyloquy-epoch': epoch,
    'x-polyloquy-workspace': workspaceId,
  };
  void verifySession(dynamic value) {
    if (value is! Map ||
        value['id'] != agencyId ||
        value['epoch'] != epoch ||
        value['accountId'] != accountId ||
        value['workspaceId'] != workspaceId ||
        value['protocolVersion'] != 1 ||
        value['issuer'] != issuer.toString() ||
        !isAgencyUuid(value['deviceId'])) {
      throw const AuthFailure(
        'Agency identity changed. Clear this connection and obtain fresh setup.',
        'agency_binding_changed',
      );
    }
  }
}
