import 'agency_api.dart';
import 'agency_pairing.dart' show isAgencyUuid;

typedef MockAgent = ({String id, String modelId, String label, int version});

enum DiscussionMode {
  manual('Single agent', 'One response.'),
  panel('Panel', 'Each agent answers independently.'),
  roundtable(
    'Roundtable',
    'Two rounds. Agents review the first round together.',
  ),
  debate(
    'Debate',
    'Two rounds of alternating arguments. The last agent gives the verdict.',
  ),
  delegation(
    'Delegation',
    'The first agent plans and synthesizes. The others receive one level of work.',
  );

  const DiscussionMode(this.title, this.description);
  final String title, description;
}

/// A copied, ordered selection. A reconnect or edit cannot change a retry.
class MockRunPlan {
  final DiscussionMode mode;
  final List<MockAgent> agents;

  MockRunPlan(this.mode, Iterable<MockAgent> selection)
    : agents = List.unmodifiable(selection) {
    final n = agents.length;
    if ((mode == DiscussionMode.manual ? n != 1 : n < 2 || n > 8) ||
        agents.map((a) => a.id).toSet().length != n) {
      throw ArgumentError('Invalid agent selection');
    }
  }

  int get invocationLimit => switch (mode) {
    DiscussionMode.manual || DiscussionMode.panel => agents.length,
    DiscussionMode.roundtable => 2 * agents.length,
    DiscussionMode.debate => 2 * agents.length + 1,
    DiscussionMode.delegation => agents.length + 1,
  };

  String get label => mode == DiscussionMode.manual
      ? agents.single.label
      : '${mode.title} · ${agents.map((a) => a.label).join(', ')}';

  Json get limits => {
    'maxInvocations': invocationLimit,
    'maxRetries': 0,
    if (mode == DiscussionMode.roundtable || mode == DiscussionMode.debate)
      'rounds': 2,
    if (mode == DiscussionMode.delegation) 'maxDepth': 1,
  };

  Json get fields => {
    'mode': mode.name,
    'participants': [
      for (final agent in agents)
        {'agentId': agent.id, 'expectedMockVersion': agent.version},
    ],
    'limits': limits,
  };

  bool matchesReceipt(Json receipt) {
    final participants = receipt['participants'];
    final limits = receipt['limits'];
    final models = receipt['models'];
    if (!isAgencyUuid(receipt['id']) ||
        receipt['mode'] != mode.name ||
        participants is! List ||
        participants.length != agents.length ||
        limits is! Json ||
        !this.limits.entries.every((e) => limits[e.key] == e.value) ||
        models is! List ||
        models.any((m) => m is! Json || m['provider'] != 'mock')) {
      return false;
    }
    final expectedModels = agents.map((a) => a.modelId).toSet();
    if (models.length != expectedModels.length ||
        !models.every((m) => expectedModels.remove(m['id']))) {
      return false;
    }
    for (var i = 0; i < agents.length; ++i) {
      final p = participants[i], agent = agents[i];
      if (p is! Json ||
          p['agentId'] != agent.id ||
          p['agentVersion'] != agent.version ||
          p['modelId'] != agent.modelId) {
        return false;
      }
    }
    return true;
  }
}

/// A frozen request for explicit retry only. Its namespace comes from the verified pairing.
class PendingSubmission {
  final String origin, roomId, threadId, prompt, requestKey;
  final MockRunPlan plan;
  const PendingSubmission({
    required this.origin,
    required this.roomId,
    required this.threadId,
    required this.plan,
    required this.prompt,
    required this.requestKey,
  });
  Json get body => {'prompt': prompt, ...plan.fields, 'requestKey': requestKey};

  bool matchesReceipt(dynamic run) {
    return run is Json &&
        run['roomId'] == roomId &&
        run['threadId'] == threadId &&
        run['requestKey'] == requestKey &&
        plan.matchesReceipt(run);
  }
}
