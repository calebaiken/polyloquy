import 'dart:async';

import 'package:flutter/material.dart';

import 'agency_api.dart';
import 'agency_model.dart';

class AgencySearchSection extends StatefulWidget {
  final AgencyModel model;
  final ValueChanged<String> onOpenDiscussion;
  final ValueChanged<String>? onInspectObjective;

  const AgencySearchSection({
    super.key,
    required this.model,
    required this.onOpenDiscussion,
    this.onInspectObjective,
  });

  @override
  State<AgencySearchSection> createState() => _AgencySearchSectionState();
}

class _AgencySearchSectionState extends State<AgencySearchSection> {
  static const _scopes = <(String, String)>[
    ('all', 'All room records'),
    ('messages', 'Discussion messages'),
    ('threads', 'Discussions'),
    ('artifacts', 'Saved artifacts'),
    ('communications', 'Inbox communications'),
    ('objectives', 'Room objectives'),
    ('project_evidence', 'Project evidence'),
    ('monitor_proposals', 'Monitor proposals'),
  ];

  final _query = TextEditingController();
  late AgencyApi? _binding;
  late String _room;
  String _scope = 'all';
  String _agentId = '';
  bool _currentThreadOnly = false;
  List<Json> _hits = const [];
  String? _nextCursor;
  bool _hasMore = false;
  String _lastQuery = '';
  String _activeScope = 'all';
  String? _activeThreadId;
  String? _activeAgentId;
  bool _hasSubmitted = false;
  bool _loading = false;
  bool _loadingMore = false;
  String _error = '';
  int _requestId = 0;

  @override
  void initState() {
    super.initState();
    _binding = widget.model.agencyApi;
    _room = widget.model.roomId;
    widget.model.addListener(_onModelChanged);
  }

  @override
  void didUpdateWidget(covariant AgencySearchSection oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.model != widget.model) {
      oldWidget.model.removeListener(_onModelChanged);
      widget.model.addListener(_onModelChanged);
      _resetForScope();
    }
  }

  void _onModelChanged() {
    if (!mounted) return;
    if (!identical(widget.model.agencyApi, _binding) ||
        widget.model.roomId != _room) {
      _resetForScope();
      return;
    }
    if (_agentId.isNotEmpty &&
        !widget.model.list('agents').any((a) => a['id'] == _agentId)) {
      _agentId = '';
    }
    setState(() {});
  }

  void _resetForScope() {
    _binding = widget.model.agencyApi;
    _room = widget.model.roomId;
    _requestId++;
    _agentId = '';
    _currentThreadOnly = false;
    _hits = const [];
    _nextCursor = null;
    _hasMore = false;
    _lastQuery = '';
    _hasSubmitted = false;
    _loading = false;
    _loadingMore = false;
    _error = '';
    if (mounted) setState(() {});
  }

  Future<void> _runSearch({required bool append}) async {
    final model = widget.model;
    final binding = model.agencyApi;
    final room = model.roomId;
    if (binding == null || !model.connected || room.isEmpty) return;

    final queryText = append ? _lastQuery : _query.text.trim();
    if (queryText.isEmpty) return;
    if (append && (!_hasMore || _nextCursor == null || _loading || _loadingMore)) {
      return;
    }

    final scope = append ? _activeScope : _scope;
    final threadFilter = append
        ? _activeThreadId
        : (_currentThreadOnly && model.threadId.isNotEmpty ? model.threadId : null);
    final agentFilter = append
        ? _activeAgentId
        : (_agentId.isNotEmpty ? _agentId : null);
    final cursor = append ? _nextCursor : null;

    final request = ++_requestId;
    setState(() {
      if (append) {
        _loadingMore = true;
      } else {
        _loading = true;
      }
      _error = '';
    });

    try {
      final result = await model.searchRoomHistory(
        binding: binding,
        room: room,
        query: queryText,
        scope: scope,
        threadId: threadFilter,
        agentId: agentFilter,
        cursor: cursor,
      );
      if (!mounted ||
          request != _requestId ||
          !identical(model.agencyApi, binding) ||
          model.roomId != room ||
          result == null) {
        return;
      }
      final incoming = (result['hits'] as List)
          .map((item) => Map<String, dynamic>.from(item as Map))
          .toList(growable: false);
      setState(() {
        if (append) {
          final seen = _hits
              .map((hit) => '${hit['kind']}:${hit['id']}')
              .toSet();
          final merged = List<Json>.of(_hits);
          for (final hit in incoming) {
            final key = '${hit['kind']}:${hit['id']}';
            if (seen.add(key)) merged.add(hit);
          }
          _hits = merged;
        } else {
          _hits = incoming;
          _lastQuery = queryText;
          _activeScope = scope;
          _activeThreadId = threadFilter;
          _activeAgentId = agentFilter;
          _hasSubmitted = true;
        }
        _hasMore = result['hasMore'] == true;
        _nextCursor = result['nextCursor'] as String?;
        _loading = false;
        _loadingMore = false;
      });
    } catch (cause) {
      if (!mounted || request != _requestId) return;
      setState(() {
        _error = '$cause';
        _loading = false;
        _loadingMore = false;
      });
    }
  }

  void _clear() {
    _requestId++;
    _query.clear();
    setState(() {
      _hits = const [];
      _nextCursor = null;
      _hasMore = false;
      _lastQuery = '';
      _hasSubmitted = false;
      _loading = false;
      _loadingMore = false;
      _error = '';
    });
  }

  @override
  void dispose() {
    widget.model.removeListener(_onModelChanged);
    _query.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final model = widget.model;
    final agents = model.list('agents');
    final threads = model.list('threads');
    final canQuery = model.connected &&
        model.agencyApi != null &&
        model.roomId.isNotEmpty &&
        !_loadingMore &&
        _query.text.trim().isNotEmpty;

    return Card(
      margin: const EdgeInsets.only(bottom: 16),
      child: ExpansionTile(
        title: const Text('Search room history'),
        childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
        expandedCrossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Text(
            'Scoped to this workspace. Matches messages, discussions, artifacts, inbox notes, and objectives without starting any model.',
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _query,
            maxLength: 200,
            enabled: model.connected,
            onChanged: (_) => setState(() {}),
            onSubmitted: (_) {
              if (canQuery) unawaited(_runSearch(append: false));
            },
            decoration: const InputDecoration(
              labelText: 'Search query',
              hintText: 'Keywords across room history',
            ),
          ),
          const SizedBox(height: 8),
          DropdownButtonFormField<String>(
            key: ValueKey('search-scope-$_scope'),
            initialValue: _scope,
            isExpanded: true,
            decoration: const InputDecoration(labelText: 'Search scope'),
            items: _scopes
                .map(
                  (entry) => DropdownMenuItem<String>(
                    value: entry.$1,
                    child: Text(entry.$2, overflow: TextOverflow.ellipsis),
                  ),
                )
                .toList(),
            onChanged: (value) {
              if (value != null) setState(() => _scope = value);
            },
          ),
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            key: ValueKey('search-agent-$_agentId-${agents.length}'),
            initialValue:
                _agentId.isEmpty || agents.any((a) => a['id'] == _agentId)
                ? _agentId
                : '',
            isExpanded: true,
            decoration: const InputDecoration(labelText: 'Filter by agent'),
            items: [
              const DropdownMenuItem<String>(
                value: '',
                child: Text('All agents'),
              ),
              ...agents.map(
                (agent) => DropdownMenuItem<String>(
                  value: agent['id'] as String,
                  child: Text(
                    '${agent['label']}',
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ),
            ],
            onChanged: (value) {
              if (value != null) setState(() => _agentId = value);
            },
          ),
          CheckboxListTile(
            contentPadding: EdgeInsets.zero,
            title: const Text('Current discussion only'),
            value: _currentThreadOnly && model.threadId.isNotEmpty,
            onChanged: model.threadId.isEmpty
                ? null
                : (value) => setState(() => _currentThreadOnly = value ?? false),
          ),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              FilledButton(
                onPressed: canQuery
                    ? () => unawaited(_runSearch(append: false))
                    : null,
                child: Text(_loading ? 'Searching…' : 'Search history'),
              ),
              if (_hasSubmitted || _query.text.isNotEmpty || _error.isNotEmpty)
                OutlinedButton(
                  onPressed: _clear,
                  child: const Text('Clear search'),
                ),
            ],
          ),
          if (_error.isNotEmpty) ...[
            const SizedBox(height: 12),
            Text(
              _error,
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
          ],
          if (_hasSubmitted && !_loading) ...[
            const SizedBox(height: 12),
            Text(
              '${_hits.length} result${_hits.length == 1 ? '' : 's'} for “$_lastQuery”'
              '${_hasMore ? ' · more available' : ''}',
            ),
            if (_hits.isEmpty)
              const Padding(
                padding: EdgeInsets.only(top: 8),
                child: Text('No matching records in this workspace.'),
              ),
            for (final hit in _hits)
              Padding(
                padding: const EdgeInsets.only(top: 12),
                child: Container(
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    border: Border.all(
                      color: Theme.of(context).colorScheme.outlineVariant,
                    ),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        '${hit['kind']} · ${hit['title']}'
                        '${hit['status'] != null ? ' · ${hit['status']}' : ''}',
                        style: Theme.of(context).textTheme.labelMedium,
                      ),
                      const SizedBox(height: 4),
                      SelectableText('${hit['snippet'] ?? ''}'),
                      const SizedBox(height: 8),
                      Wrap(
                        spacing: 8,
                        runSpacing: 8,
                        children: [
                          if (hit['kind'] == 'objective' &&
                              widget.onInspectObjective != null)
                            OutlinedButton(
                              onPressed: () => widget.onInspectObjective!(
                                hit['id'] as String,
                              ),
                              child: const Text('Inspect objective'),
                            ),
                          if (hit['threadId'] is String &&
                              threads.any((t) => t['id'] == hit['threadId']))
                            OutlinedButton(
                              onPressed: () => widget.onOpenDiscussion(
                                hit['threadId'] as String,
                              ),
                              child: const Text('Open discussion'),
                            ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            if (_hasMore && _nextCursor != null) ...[
              const SizedBox(height: 12),
              OutlinedButton(
                onPressed: _loading || _loadingMore
                    ? null
                    : () => unawaited(_runSearch(append: true)),
                child: Text(
                  _loadingMore ? 'Loading more…' : 'Load more results',
                ),
              ),
            ],
          ],
        ],
      ),
    );
  }
}
