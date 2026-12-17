import 'dart:async';

import 'package:flutter/material.dart';

import 'agency_activity.dart';
import 'agency_model.dart';
import 'agency_run_review.dart';

class AgencyActivityView extends StatefulWidget {
  const AgencyActivityView({
    super.key,
    required this.model,
    required this.foreground,
  });

  final AgencyModel model;
  final bool foreground;

  @override
  State<AgencyActivityView> createState() => _AgencyActivityViewState();
}

class _AgencyActivityViewState extends State<AgencyActivityView> {
  static const _page = 25;
  final _search = TextEditingController();
  bool _waitingOnly = false;
  int _limit = _page;

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  void _filter(bool waiting) => setState(() {
    _waitingOnly = waiting;
    _limit = _page;
  });

  @override
  Widget build(BuildContext context) {
    final model = widget.model;
    final entries = model.activity;
    if (entries.isEmpty) {
      return Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Text(
            model.list('runs').isEmpty
                ? 'No executions in this workspace.'
                : 'Run details are unavailable. Refresh the workspace.',
          ),
        ),
      );
    }
    final query = _search.text.trim().toLowerCase();
    final waiting = entries.where((entry) => entry.waiting).length;
    final visible = entries
        .where(
          (entry) => (!_waitingOnly || entry.waiting) && entry.matches(query),
        )
        .take(_limit + 1)
        .toList(growable: false);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        TextField(
          controller: _search,
          textInputAction: TextInputAction.search,
          onChanged: (_) => _filter(_waitingOnly),
          decoration: InputDecoration(
            labelText: 'Search activity',
            hintText: 'Discussion, agent or run ID',
            prefixIcon: const Icon(Icons.search),
            suffixIcon: _search.text.isEmpty
                ? null
                : IconButton(
                    tooltip: 'Clear search',
                    icon: const Icon(Icons.clear),
                    onPressed: () {
                      _search.clear();
                      _filter(_waitingOnly);
                    },
                  ),
          ),
        ),
        const SizedBox(height: 8),
        Wrap(
          spacing: 8,
          children: [
            ChoiceChip(
              selected: !_waitingOnly,
              label: const Text('All activity'),
              onSelected: (_) => _filter(false),
            ),
            ChoiceChip(
              selected: _waitingOnly,
              label: Text('Waiting for approval ($waiting)'),
              onSelected: (_) => _filter(true),
            ),
          ],
        ),
        if (!model.connected)
          Text(
            model.refreshing
                ? 'Loading activity…'
                : 'Saved activity may be out of date. Reconnect to review.',
          ),
        const SizedBox(height: 12),
        if (visible.isEmpty) const Text('No runs match these filters.'),
        for (final entry in visible.take(_limit))
          _RunCard(
            key: ValueKey(entry.id),
            entry: entry,
            model: model,
            foreground: widget.foreground,
          ),
        if (visible.length > _limit)
          OutlinedButton(
            onPressed: () => setState(() => _limit += _page),
            child: const Text('Show older runs'),
          ),
      ],
    );
  }
}

class _RunCard extends StatelessWidget {
  const _RunCard({
    super.key,
    required this.entry,
    required this.model,
    required this.foreground,
  });
  final ActivityEntry entry;
  final AgencyModel model;
  final bool foreground;

  @override
  Widget build(BuildContext context) {
    final run = entry.run;
    final state = run['state'];
    final current = entry.threadId == model.threadId;
    final selected = current && model.selectedRunId == entry.id;
    final interactive = foreground && model.connected && !model.busy;
    final source = model.snapshot;
    Widget control(String action, String label) => OutlinedButton(
      onPressed: foreground && model.canControl(run)
          ? () {
              if (identical(model.snapshot, source)) {
                unawaited(model.control(entry.id, action));
              }
            }
          : null,
      child: Text(label),
    );
    return Card(
      margin: const EdgeInsets.only(bottom: 16),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(entry.title, style: Theme.of(context).textTheme.titleMedium),
            if (entry.participants.isNotEmpty) Text(entry.participants),
            Text(
              '${entry.waiting ? 'Waiting for approval' : state} · ${run['mode']}',
            ),
            Text(
              '${run['invocations']} invocation(s) · USD ${run['spentUsd']}',
            ),
            SelectableText(entry.id),
            if (run['blocker'] != null) Text('${run['blocker']}'),
            const SizedBox(height: 8),
            OutlinedButton(
              onPressed: interactive
                  ? () {
                      if (selected && model.selectedRunId == entry.id) {
                        model.selectRun('');
                      } else {
                        unawaited(model.openActivityRun(entry));
                      }
                    }
                  : null,
              child: Text(
                selected
                    ? 'Hide details'
                    : current
                    ? 'Actions and artifacts'
                    : 'Open discussion and review',
              ),
            ),
            if (selected && model.connected)
              AgencyRunReview(model: model, foreground: foreground),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                if (const {
                  'queued',
                  'running',
                  'waiting_approval',
                }.contains(state))
                  control('pause', 'Pause'),
                if (const {
                  'paused',
                  'interrupted',
                  'waiting_approval',
                }.contains(state))
                  control('resume', 'Resume explicitly'),
                if (!const {
                  'completed',
                  'cancelled',
                  'failed',
                  'blocked',
                }.contains(state))
                  control('cancel', 'Cancel run'),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
