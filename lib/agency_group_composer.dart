import 'package:flutter/foundation.dart' show listEquals;
import 'package:flutter/material.dart';

import 'agency_model.dart';
import 'agency_run_plan.dart';

/// Shares the discussion draft, submission lock and retry record with single
/// agent requests. Selection belongs to one visible discussion and connection.
class AgencyGroupComposer extends StatefulWidget {
  final AgencyModel model;

  AgencyGroupComposer({required this.model})
    : super(key: ValueKey((model.agencyApi, model.draftScope)));

  @override
  State<AgencyGroupComposer> createState() => _AgencyGroupComposerState();
}

class _AgencyGroupComposerState extends State<AgencyGroupComposer> {
  DiscussionMode _mode = DiscussionMode.panel;
  final _selected = <MockAgent>[];

  @override
  Widget build(BuildContext context) {
    final model = widget.model;
    final api = model.agencyApi;
    final scope = model.draftScope;
    final prompt = model.draft;
    final available = model.mockAgents;
    final stale = _selected.any((a) => available[a.id] != a);
    final plan = _selected.length >= 2 ? MockRunPlan(_mode, _selected) : null;
    final editable =
        model.connected && !model.busy && !model.hasPendingSubmission;
    bool current() =>
        mounted && identical(model.agencyApi, api) && model.draftScope == scope;
    return ExpansionTile(
      tilePadding: EdgeInsets.zero,
      title: const Text('Group discussion'),
      subtitle: const Text('Choose 2 to 8 mock agents in speaking order.'),
      childrenPadding: const EdgeInsets.only(bottom: 12),
      expandedCrossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        DropdownButtonFormField<DiscussionMode>(
          initialValue: _mode,
          decoration: const InputDecoration(labelText: 'Discussion mode'),
          isExpanded: true,
          items: [
            for (final option in DiscussionMode.values)
              if (option != DiscussionMode.manual)
                DropdownMenuItem(value: option, child: Text(option.title)),
          ],
          onChanged: editable
              ? (value) {
                  if (current() && value != null) setState(() => _mode = value);
                }
              : null,
        ),
        const SizedBox(height: 8),
        Text(_mode.description),
        if (available.length < 2)
          const Text(
            'Create or enable two mock agents in Agents to start a group.',
          ),
        if (stale) ...[
          const Text(
            'A selected profile changed. Clear the group and review the current profiles.',
          ),
          OutlinedButton(
            onPressed: editable ? () => setState(_selected.clear) : null,
            child: const Text('Clear group'),
          ),
        ] else
          for (final agent in available.values)
            CheckboxListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(agent.label),
              subtitle: Text(
                '${agent.modelId} · Version ${agent.version} · ${agent.id}',
              ),
              value: _selected.contains(agent),
              onChanged:
                  editable &&
                      (_selected.contains(agent) || _selected.length < 8)
                  ? (on) {
                      if (!current() || model.mockAgents[agent.id] != agent) {
                        return;
                      }
                      setState(() {
                        if (on == true &&
                            !_selected.contains(agent) &&
                            _selected.length < 8) {
                          _selected.add(agent);
                        } else if (on == false) {
                          _selected.remove(agent);
                        }
                      });
                    }
                  : null,
            ),
        if (plan != null && !stale) ...[
          Text(plan.label, style: Theme.of(context).textTheme.titleMedium),
          Text(
            'Up to ${plan.invocationLimit} mock calls. No automatic retries.',
          ),
          const SizedBox(height: 8),
          FilledButton.icon(
            onPressed: model.canStartDiscussion
                ? () {
                    if (!current() ||
                        model.draft != prompt ||
                        _mode != plan.mode ||
                        !listEquals(_selected, plan.agents)) {
                      return;
                    }
                    model.submitPlan(plan);
                  }
                : null,
            icon: const Icon(Icons.forum_outlined),
            label: Text('Start mock ${plan.mode.name}'),
          ),
        ],
      ],
    );
  }
}
