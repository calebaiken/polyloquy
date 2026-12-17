part of 'agency_inbox.dart';

/// Only local composition and an unresolved passive delivery belong here.
/// The containing discussion supplies the authenticated pairing and expiry.
/// No mailbox rows, activation requests or task controls are serializable.
class InboxLocalState {
  final String roomId, threadId;
  final InboxDraft? _draft;
  final InboxPending? _pending;

  const InboxLocalState._(
    this.roomId,
    this.threadId,
    this._draft,
    this._pending,
  );

  bool get hasPending => _pending != null;
  String? get requestKey => _pending?._key;

  List<Object?> encode() {
    final draft = _draft, pending = _pending, source = pending?.forwardSource;
    return [
      1,
      if (draft != null) [draft.body, draft.kind, draft.agentIds] else null,
      if (pending != null)
        [
          pending._key,
          pending.body,
          pending.kind,
          pending.agentIds,
          draft != null && identical(pending._submittedDraft, draft),
          if (source != null)
            [
              source.messageId,
              source.agentId,
              source.label,
              source._runId,
              source._participantId,
              source._savedDigest,
              pending._retryRefused,
            ]
          else
            null,
        ]
      else
        null,
    ];
  }

  static InboxLocalState decode(String room, String thread, Object? raw) {
    const invalid = FormatException('Invalid local mailbox data');
    String text(Object? value, int limit) {
      if (value is! String || value.length > limit) throw invalid;
      return value;
    }

    String kind(Object? value) {
      if (value != 'note' && value != 'work_request') throw invalid;
      return value as String;
    }

    List<String> recipients(Object? value) {
      if (value is! List ||
          value.length > 8 ||
          !value.every(isAgencyUuid) ||
          value.toSet().length != value.length) {
        throw invalid;
      }
      return List<String>.unmodifiable(value);
    }

    if (!isAgencyUuid(room) ||
        !isAgencyUuid(thread) ||
        raw is! List ||
        raw.length != 3 ||
        raw[0] is! int ||
        raw[0] != 1 ||
        (raw[1] == null && raw[2] == null)) {
      throw invalid;
    }
    final d = raw[1], p = raw[2];
    InboxDraft? draft;
    if (d != null) {
      if (d is! List || d.length != 3) throw invalid;
      draft = InboxDraft._(
        text(d[0], _maxBodyLength),
        kind(d[1]),
        recipients(d[2]),
      );
    }
    InboxPending? pending;
    if (p != null) {
      if (p is! List || p.length != 6 || p[4] is! bool) throw invalid;
      final key = text(p[0], 40), body = text(p[1], _maxBodyLength);
      final type = kind(p[2]), ids = recipients(p[3]);
      if (!RegExp(r'^[a-f0-9]{40}$').hasMatch(key) || ids.isEmpty) {
        throw invalid;
      }
      final f = p[5];
      InboxForwardSource? source;
      if (f != null) {
        if (f is! List ||
            f.length != 7 ||
            !isAgencyUuid(f[0]) ||
            !isAgencyUuid(f[1]) ||
            text(f[2], 80).trim().isEmpty ||
            !isAgencyUuid(f[3]) ||
            !_participantId.hasMatch(text(f[4], 80)) ||
            !RegExp(r'^[0-9a-f]{64}$').hasMatch(text(f[5], 64)) ||
            f[6] is! bool ||
            p[4] == true) {
          throw invalid;
        }
        source = InboxForwardSource._(f[0], f[1], body, f[2], f[3], f[4], f[5]);
      } else if (body.isEmpty || body.trim() != body) {
        throw invalid;
      }
      final submitted = p[4] == true;
      if (submitted &&
          (draft == null ||
              draft.body.trim() != body ||
              draft.kind != type ||
              !listEquals(draft.agentIds, ids))) {
        throw invalid;
      }
      pending = InboxPending._(
        body,
        type,
        ids,
        thread,
        key,
        submitted ? draft : null,
        source,
      );
      if (f != null) pending._retryRefused = f[6] as bool;
    }
    return InboxLocalState._(room, thread, draft, pending);
  }
}

typedef PersistInbox = Future<bool> Function(
  AgencyApi api,
  (String, String) scope,
  InboxLocalState? state,
);
