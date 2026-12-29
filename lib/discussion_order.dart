import 'agency_api.dart' show Json;

typedef DiscussionRow = ({Json message, int depth});

/// Group only replies to unique earlier messages in this exact discussion.
/// Chronological input plus the earlier-parent rule makes cycles impossible.
/// Walk iteratively so a deep chain cannot exhaust the UI isolate's stack.
List<DiscussionRow> discussionOrder(
  List<Json> messages, {
  required bool threaded,
}) {
  if (!threaded) return [for (final m in messages) (message: m, depth: 0)];
  final positions = <String, int>{};
  for (final (i, m) in messages.indexed) {
    final id = m['id'];
    if (id is String && id.isNotEmpty) {
      positions.update(id, (_) => -1, ifAbsent: () => i);
    }
  }
  final children = <int, List<int>>{};
  final roots = <int>[];
  for (final (i, m) in messages.indexed) {
    final parent = positions[m['replyTo']] ?? -1;
    if (parent >= 0 &&
        parent < i &&
        m['roomId'] != null &&
        m['threadId'] != null &&
        messages[parent]['roomId'] == m['roomId'] &&
        messages[parent]['threadId'] == m['threadId']) {
      (children[parent] ??= []).add(i);
    } else {
      roots.add(i);
    }
  }
  final stack = [for (final i in roots.reversed) (i, 0)];
  final rows = <DiscussionRow>[];
  while (stack.isNotEmpty) {
    final (i, depth) = stack.removeLast();
    rows.add((message: messages[i], depth: depth));
    for (final index in children[i]?.reversed ?? const <int>[]) {
      stack.add((index, depth + 1));
    }
  }
  return rows;
}
