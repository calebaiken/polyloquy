import 'agency_api.dart';
import 'agency_pairing.dart' show isAgencyUuid;

/// A navigable workspace summary. Only the selected discussion's live
/// projection can supply actual approvals and artifact bodies.
class ActivityEntry {
  final Json run;
  final String id, threadId, title, participants;
  ActivityEntry._(
    this.run,
    this.id,
    this.threadId,
    this.title,
    this.participants,
  );

  bool get waiting => run['state'] == 'waiting_approval';

  bool matches(String query) =>
      query.isEmpty ||
      [
        title,
        participants,
        id,
        run['mode'],
        run['state'],
      ].whereType<String>().any((field) => field.toLowerCase().contains(query));

  static List<ActivityEntry> fromWorkspace(Json snapshot, String room) {
    if (!isAgencyUuid(room)) return const [];
    final threads = rows(snapshot, 'threads');
    final runs = rows(snapshot, 'runs');
    final titles = <String, String>{};
    final seen = <String>{};
    final duplicates = <String>{};
    for (final thread in threads) {
      final id = thread['id'];
      if (id is! String || !isAgencyUuid(id)) continue;
      if (!seen.add(id)) {
        titles.remove(id);
      } else if (thread['roomId'] == room) {
        final title = thread['title'];
        titles[id] = title is String && title.trim().isNotEmpty ? title : id;
      }
    }
    seen.clear();
    for (final run in runs) {
      final id = run['id'];
      if (id is String && !seen.add(id)) duplicates.add(id);
    }
    final result = <ActivityEntry>[];
    for (final run in runs.reversed) {
      final id = run['id'], thread = run['threadId'];
      final title = titles[thread];
      if (run['roomId'] != room ||
          id is! String ||
          !isAgencyUuid(id) ||
          duplicates.contains(id) ||
          thread is! String ||
          title == null) {
        continue;
      }
      final participants = run['participants'];
      final names = participants is List
          ? participants
                .whereType<Map>()
                .map((p) => p['label'])
                .whereType<String>()
                .join(', ')
          : '';
      result.add(
        ActivityEntry._(Map.unmodifiable(run), id, thread, title, names),
      );
    }
    return List.unmodifiable(result);
  }
}
