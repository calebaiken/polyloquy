import 'package:flutter/material.dart';

import 'agency_inbox.dart';

class AgentInboxView extends StatelessWidget {
  const AgentInboxView({super.key, required this.inbox, this.onOpenDiscussion});

  final AgencyInbox inbox;
  final ValueChanged<String>? onOpenDiscussion;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: inbox,
    builder: (context, _) {
      if (inbox.roomId.isEmpty) {
        return const Text('Select a workspace to open its mailboxes.');
      }
      return _Mailbox(
        key: ValueKey((
          inbox,
          inbox.bindingIdentity,
          inbox.namespace,
          inbox.roomId,
          inbox.threadId,
          inbox.mailboxAgentId,
          inbox.direction,
        )),
        inbox: inbox,
        onOpenDiscussion: onOpenDiscussion,
      );
    },
  );
}

class _Mailbox extends StatefulWidget {
  const _Mailbox({super.key, required this.inbox, this.onOpenDiscussion});
  final AgencyInbox inbox;
  final ValueChanged<String>? onOpenDiscussion;

  @override
  State<_Mailbox> createState() => _MailboxState();
}

class _MailboxState extends State<_Mailbox> {
  late final TextEditingController _body;
  List<String> get _recipients => inbox.draft.agentIds;
  String get _kind => inbox.draft.kind;
  bool _composing = false;
  bool _forwarding = false;
  InboxDelivery? _reviewActivation;
  InboxTask? _reviewCancel;
  int? _reviewVersion;
  late final Object? _binding;
  late final String _namespace, _room, _thread, _direction;
  late final String? _agent;

  AgencyInbox get inbox => widget.inbox;
  bool get _current =>
      mounted &&
      identical(inbox.bindingIdentity, _binding) &&
      inbox.namespace == _namespace &&
      inbox.roomId == _room &&
      inbox.threadId == _thread &&
      inbox.direction == _direction &&
      inbox.mailboxAgentId == _agent;
  bool get _ready => _current && inbox.connected && inbox.isOpen && !inbox.busy;
  bool get _canEdit =>
      _current &&
      inbox.isOpen &&
      inbox.draftReady &&
      _thread.isNotEmpty &&
      inbox.pending == null;

  @override
  void initState() {
    super.initState();
    _binding = inbox.bindingIdentity;
    _namespace = inbox.namespace;
    _room = inbox.roomId;
    _thread = inbox.threadId;
    _direction = inbox.direction;
    _agent = inbox.mailboxAgentId;
    _body = TextEditingController(text: inbox.draft.body);
    _forwarding = inbox.forwardSource != null;
    _composing =
        _forwarding ||
        _body.text.isNotEmpty ||
        _recipients.isNotEmpty ||
        _kind != 'note';
    _openMailbox();
  }

  void _openMailbox() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_current && !inbox.isOpen) {
        inbox.open(agentId: _agent, direction: _direction);
      }
    });
  }

  Future<void> _turnPage({required bool first}) async {
    if (!_ready) return;
    await (first ? inbox.firstPage() : inbox.nextPage());
    // Page controls are below the results. Bring the new page into view
    // without repositioning readers on a background refresh.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_current && inbox.isOpen) Scrollable.ensureVisible(context);
    });
  }

  @override
  void didUpdateWidget(_Mailbox oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!inbox.isOpen) _openMailbox();
    final text = inbox.draft.body;
    if (_body.text != text) {
      _body.value = TextEditingValue(
        text: text,
        selection: TextSelection.collapsed(offset: text.length),
      );
    }
  }

  @override
  void dispose() {
    _body.dispose();
    super.dispose();
  }

  String _label(String? id) {
    if (id == null) return 'Owner';
    for (final agent in inbox.agents) {
      if (agent['id'] == id) {
        final label = agent['label'];
        return label is String && label.trim().isNotEmpty ? label : id;
      }
    }
    return id;
  }

  int? _agentVersion(String? id) {
    for (final agent in inbox.agents) {
      if (agent['id'] == id) {
        final version = agent['version'];
        return version is int && version > 0 ? version : null;
      }
    }
    return null;
  }

  void _clearReview() {
    _reviewActivation = null;
    _reviewCancel = null;
    _reviewVersion = null;
  }

  void _edit(VoidCallback update) {
    if (_canEdit) setState(update);
  }

  Future<void> _send(InboxForwardSource? reviewed) async {
    if (!_ready || inbox.pending != null || !_canSend(reviewed)) return;
    final recipients = _recipients.toList();
    final delivered = reviewed == null
        ? await inbox.send(
            body: _body.text.trim(),
            kind: _kind,
            agentIds: recipients,
          )
        : await inbox.forward(reviewed, kind: _kind, agentIds: recipients);
    if (!delivered || !_current) return;
    setState(_closeComposer);
  }

  void _closeComposer() {
    inbox.setForwardSource(null);
    _composing = false;
    _forwarding = false;
  }

  bool _canSend(InboxForwardSource? reviewed) =>
      _thread.isNotEmpty &&
      (_forwarding
          ? reviewed != null && identical(inbox.forwardSource, reviewed)
          : reviewed == null && _body.text.trim().isNotEmpty) &&
      _recipients.isNotEmpty &&
      _recipients.every((id) => inbox.agents.any((agent) => agent['id'] == id));

  static String _kindLabel(String value) => switch (value) {
    'work_request' => 'Work request',
    'result' => 'Result',
    _ => 'Note',
  };

  Widget _sourcePicker(
    List<InboxForwardSource> sources,
    InboxForwardSource? source,
  ) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      DropdownButton<String>(
        key: const ValueKey('inbox-forward-source'),
        value: source?.messageId,
        isExpanded: true,
        menuMaxHeight: 320,
        hint: const Text('Choose a saved response'),
        disabledHint: sources.isEmpty
            ? const Text('No verified saved responses available')
            : null,
        items: [
          for (final option in sources)
            DropdownMenuItem(
              value: option.messageId,
              child: Text(
                '${option.label} · ${String.fromCharCodes(option.body.runes.take(64))}',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
            ),
        ],
        onChanged: _ready && _canEdit && sources.isNotEmpty
            ? (id) {
                if (!_ready || !_canEdit || !_forwarding || id == null) return;
                final chosen = sources
                    .where((option) => option.messageId == id)
                    .firstOrNull;
                if (chosen != null &&
                    inbox.forwardSources.any(
                      (option) => identical(option, chosen),
                    )) {
                  inbox.setForwardSource(id);
                }
              }
            : null,
      ),
      if (source != null) ...[
        Text('Response from ${source.label}'),
        Text(
          'Excerpt to forward',
          style: Theme.of(context).textTheme.labelLarge,
        ),
        ConstrainedBox(
          constraints: const BoxConstraints(maxHeight: 192),
          child: SingleChildScrollView(
            primary: false,
            child: SelectableText(source.body),
          ),
        ),
      ],
    ],
  );

  Widget _composer() {
    final pending = inbox.pending;
    if (pending != null) {
      final canDismiss = _ready && inbox.canDismissPendingForward;
      return Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Delivery unconfirmed',
                style: Theme.of(context).textTheme.titleMedium,
              ),
              Text(
                '${_kindLabel(pending.kind)} to ${pending.agentIds.map(_label).join(', ')}',
              ),
              if (pending.forwardSource case final source?)
                Text('Response from ${source.label}'),
              SelectableText(pending.body),
              if (canDismiss)
                const Text(
                  'This forward is no longer eligible for retry. Clearing the local retry leaves any accepted delivery in Outbox.',
                )
              else
                const Text(
                  'Retry sends the same request. It cannot create a second delivery.',
                ),
              OutlinedButton(
                onPressed: _ready && inbox.canRetryPending
                    ? () async {
                        if (!_ready ||
                            !inbox.canRetryPending ||
                            !identical(inbox.pending, pending)) {
                          return;
                        }
                        final delivered = await inbox.retrySend();
                        if (delivered && _current) {
                          setState(_closeComposer);
                        }
                      }
                    : null,
                child: const Text('Retry delivery'),
              ),
              if (canDismiss)
                TextButton(
                  onPressed: () {
                    if (_ready && inbox.dismissPendingForward(pending)) {
                      setState(_closeComposer);
                    }
                  },
                  child: const Text('Clear local retry'),
                ),
            ],
          ),
        ),
      );
    }
    if (!_composing) {
      return Align(
        alignment: Alignment.centerLeft,
        child: OutlinedButton.icon(
          onPressed: _canEdit && inbox.agents.isNotEmpty
              ? () => _edit(() {
                  if (inbox.agents.isEmpty) return;
                  _composing = true;
                  final address = _agent;
                  if (address != null &&
                      _recipients.isEmpty &&
                      inbox.agents.any((agent) => agent['id'] == address)) {
                    inbox.setDraft(agentIds: [address]);
                  }
                })
              : null,
          icon: const Icon(Icons.edit_outlined),
          label: const Text('New message'),
        ),
      );
    }
    final sources = inbox.forwardSources;
    final reviewed = _forwarding ? inbox.forwardSource : null;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              _forwarding ? 'Forward an agent response' : 'Send as owner',
              style: Theme.of(context).textTheme.titleMedium,
            ),
            const SizedBox(height: 8),
            if (_forwarding || sources.isNotEmpty)
              Wrap(
                spacing: 8,
                children: [
                  ChoiceChip(
                    label: const Text('Write message'),
                    selected: !_forwarding,
                    onSelected: _canEdit
                        ? (on) {
                            if (!on) return;
                            _edit(() {
                              inbox.setForwardSource(null);
                              _forwarding = false;
                            });
                          }
                        : null,
                  ),
                  ChoiceChip(
                    label: const Text('Forward saved response'),
                    selected: _forwarding,
                    onSelected: _ready && _canEdit && sources.isNotEmpty
                        ? (on) {
                            if (on &&
                                _ready &&
                                inbox.forwardSources.isNotEmpty) {
                              _edit(() => _forwarding = true);
                            }
                          }
                        : null,
                  ),
                ],
              ),
            Wrap(
              spacing: 8,
              children: [
                for (final kind in ['note', 'work_request'])
                  ChoiceChip(
                    label: Text(_kindLabel(kind)),
                    selected: _kind == kind,
                    onSelected: _canEdit
                        ? (_) => _edit(() {
                            inbox.setDraft(kind: kind);
                          })
                        : null,
                  ),
              ],
            ),
            const SizedBox(height: 8),
            const Text('Recipients'),
            Wrap(
              spacing: 8,
              runSpacing: 4,
              children: [
                for (final agent in inbox.agents)
                  FilterChip(
                    label: Text(_label(agent['id'] as String)),
                    selected: _recipients.contains(agent['id']),
                    onSelected:
                        _canEdit &&
                            (_recipients.length < 8 ||
                                _recipients.contains(agent['id']))
                        ? (on) => _edit(() {
                            final id = agent['id'] as String;
                            if (!inbox.agents.any(
                              (current) => current['id'] == id,
                            )) {
                              return;
                            }
                            final ids = _recipients.toList();
                            if (on) {
                              if (ids.length >= 8 || ids.contains(id)) return;
                              ids.add(id);
                            } else {
                              ids.remove(id);
                            }
                            inbox.setDraft(agentIds: ids);
                          })
                        : null,
                  ),
              ],
            ),
            const SizedBox(height: 12),
            if (_forwarding)
              _sourcePicker(sources, reviewed)
            else
              TextField(
                controller: _body,
                enabled: _canEdit,
                minLines: 2,
                maxLines: 6,
                maxLength: 24000,
                decoration: const InputDecoration(labelText: 'Message'),
                onChanged: (value) {
                  if (!_canEdit || _forwarding) return;
                  if (!inbox.setDraft(body: value)) {
                    _body.value = TextEditingValue(
                      text: inbox.draft.body,
                      selection: TextSelection.collapsed(
                        offset: inbox.draft.body.length,
                      ),
                    );
                  }
                  setState(() {});
                },
              ),
            if (_kind == 'work_request')
              const Text(
                'Delivery leaves the request in each recipient’s inbox. Activate it separately to start a mock run.',
              ),
            Wrap(
              spacing: 8,
              children: [
                FilledButton(
                  onPressed: _ready && _canSend(reviewed)
                      ? () => _send(reviewed)
                      : null,
                  child: Text(switch ((_forwarding, _kind)) {
                    (true, 'work_request') => 'Forward as work request',
                    (true, _) => 'Forward note',
                    (false, 'work_request') => 'Deliver work request',
                    _ => 'Deliver note',
                  }),
                ),
                TextButton(
                  onPressed: _canEdit ? () => _edit(_closeComposer) : null,
                  child: const Text('Close composer'),
                ),
                if (inbox.draft.body.isNotEmpty ||
                    _recipients.isNotEmpty ||
                    _kind != 'note')
                  TextButton(
                    onPressed: _canEdit
                        ? () => _edit(() {
                            inbox.clearDraft();
                            _body.clear();
                            _closeComposer();
                          })
                        : null,
                    child: const Text('Discard draft'),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _delivery(InboxDelivery delivery) {
    final task = delivery.task;
    final activate = inbox.canActivate(delivery);
    final reviewing =
        activate &&
        identical(_reviewActivation, delivery) &&
        _reviewVersion == _agentVersion(delivery.agentId);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          '${_label(delivery.agentId)} · ${delivery.status == 'read' ? 'Read' : 'Delivered'}',
        ),
        Wrap(
          spacing: 8,
          children: [
            if (inbox.canRead(delivery))
              TextButton(
                onPressed: _ready
                    ? () {
                        if (_ready && inbox.canRead(delivery)) {
                          inbox.markRead(delivery);
                        }
                      }
                    : null,
                child: Text(
                  'Mark read',
                  semanticsLabel:
                      'Mark delivery to ${_label(delivery.agentId)} as read',
                ),
              ),
            if (activate && !reviewing)
              OutlinedButton(
                onPressed: _ready
                    ? () {
                        if (!_ready || !inbox.canActivate(delivery)) return;
                        setState(() {
                          _clearReview();
                          _reviewActivation = delivery;
                          _reviewVersion = _agentVersion(delivery.agentId);
                        });
                      }
                    : null,
                child: Text(
                  'Activate work',
                  semanticsLabel:
                      'Review activation for ${_label(delivery.agentId)}',
                ),
              ),
          ],
        ),
        if (reviewing) ...[
          Text(
            'Start one mock run for ${_label(delivery.agentId)} using profile version $_reviewVersion?',
          ),
          Wrap(
            spacing: 8,
            children: [
              FilledButton(
                onPressed: _ready
                    ? () {
                        if (!_ready ||
                            !identical(_reviewActivation, delivery) ||
                            _reviewVersion != _agentVersion(delivery.agentId) ||
                            !inbox.canActivate(delivery)) {
                          return;
                        }
                        setState(_clearReview);
                        inbox.activate(delivery);
                      }
                    : null,
                child: const Text('Start mock run'),
              ),
              TextButton(
                onPressed: () {
                  if (_current) setState(_clearReview);
                },
                child: const Text('Keep pending'),
              ),
            ],
          ),
        ],
        if (task != null) ...[
          Text('Task · ${task.state}'),
          Wrap(
            spacing: 8,
            children: [
              for (final action in ['pause', 'resume', 'cancel'])
                if (inbox.canControl(task, action))
                  TextButton(
                    onPressed: _ready
                        ? () {
                            if (!_ready || !inbox.canControl(task, action)) {
                              return;
                            }
                            if (action == 'cancel') {
                              setState(() {
                                _clearReview();
                                _reviewCancel = task;
                              });
                            } else {
                              inbox.control(task, action);
                            }
                          }
                        : null,
                    child: Text(switch (action) {
                      'pause' => 'Pause task',
                      'resume' => 'Resume task',
                      _ => 'Cancel task',
                    }),
                  ),
            ],
          ),
          if (identical(_reviewCancel, task) &&
              inbox.canControl(task, 'cancel')) ...[
            Text('Cancel the task for ${_label(delivery.agentId)}?'),
            Wrap(
              spacing: 8,
              children: [
                FilledButton(
                  onPressed: _ready
                      ? () {
                          if (!_ready ||
                              !identical(_reviewCancel, task) ||
                              !inbox.canControl(task, 'cancel')) {
                            return;
                          }
                          setState(_clearReview);
                          inbox.control(task, 'cancel');
                        }
                      : null,
                  child: const Text('Confirm cancellation'),
                ),
                TextButton(
                  onPressed: () {
                    if (_current) setState(_clearReview);
                  },
                  child: const Text('Keep task'),
                ),
              ],
            ),
          ],
        ],
      ],
    );
  }

  Widget _row(InboxRow row) {
    final deliveries = row.deliveries.where(
      (d) => _direction == 'outbox' || d.agentId == _agent,
    );
    final to = [
      if (row.recipientHuman) 'Owner',
      ...row.recipientAgentIds.map(_label),
    ];
    return Card(
      key: ValueKey(row.id),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              _kindLabel(row.kind),
              style: Theme.of(context).textTheme.titleMedium,
            ),
            Text('From ${_label(row.senderAgentId)} to ${to.join(', ')}'),
            const SizedBox(height: 8),
            SelectableText(row.body),
            const SizedBox(height: 8),
            for (final delivery in deliveries) _delivery(delivery),
            if (widget.onOpenDiscussion != null)
              TextButton(
                onPressed: _ready
                    ? () {
                        if (_ready && inbox.items.contains(row)) {
                          widget.onOpenDiscussion!(row.threadId);
                        }
                      }
                    : null,
                child: const Text('Open discussion'),
              ),
            ExpansionTile(
              title: const Text('Message details'),
              childrenPadding: const EdgeInsets.only(bottom: 8),
              expandedAlignment: Alignment.centerLeft,
              expandedCrossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SelectableText('Sent ${row.createdAt}'),
                SelectableText('Communication ${row.id}'),
                SelectableText('Discussion ${row.threadId}'),
                if (row.parentId != null)
                  SelectableText('Reply to ${row.parentId}'),
                if (row.sourceMessageId != null)
                  SelectableText('Source message ${row.sourceMessageId}'),
                if (row.taskId != null)
                  SelectableText('Source task ${row.taskId}'),
                for (final delivery in deliveries)
                  if (delivery.task case final task?) ...[
                    SelectableText('Task ${task.id}'),
                    SelectableText('Run ${task.runId}'),
                    for (final id in task.resultMessageIds)
                      SelectableText('Result message $id'),
                    if (task.responseCommunicationId != null)
                      SelectableText(
                        'Response communication ${task.responseCommunicationId}',
                      ),
                  ],
              ],
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final ready = _ready;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (!inbox.connected)
          Padding(
            padding: EdgeInsets.only(
              bottom: 4 + MediaQuery.textScalerOf(context).scale(12),
            ),
            child: Semantics(
              liveRegion: true,
              child: Text(
                inbox.items.isEmpty
                    ? 'Offline. Reconnect to load this mailbox.'
                    : 'Offline. Showing the last loaded messages. Reconnect to update them.',
              ),
            ),
          ),
        DropdownButtonFormField<String>(
          initialValue: _agent ?? 'owner',
          decoration: const InputDecoration(labelText: 'Mailbox'),
          isExpanded: true,
          items: [
            const DropdownMenuItem(value: 'owner', child: Text('Owner')),
            for (final agent in inbox.agents)
              DropdownMenuItem(
                value: agent['id'] as String,
                child: Text(
                  _label(agent['id'] as String),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            if (_agent != null &&
                !inbox.agents.any((agent) => agent['id'] == _agent))
              DropdownMenuItem(value: _agent, child: Text(_agent)),
          ],
          onChanged: ready
              ? (id) {
                  if (_ready && id != null) {
                    inbox.open(
                      agentId: id == 'owner' ? null : id,
                      direction: _direction,
                    );
                  }
                }
              : null,
        ),
        const SizedBox(height: 8),
        Wrap(
          spacing: 8,
          runSpacing: 4,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            for (final direction in ['inbox', 'outbox'])
              ChoiceChip(
                label: Text(direction == 'inbox' ? 'Inbox' : 'Outbox'),
                selected: _direction == direction,
                onSelected: ready
                    ? (on) {
                        if (_ready && on && direction != _direction) {
                          inbox.open(agentId: _agent, direction: direction);
                        }
                      }
                    : null,
              ),
            IconButton(
              tooltip: 'Refresh mailbox',
              onPressed: ready
                  ? () {
                      if (_ready) inbox.refresh();
                    }
                  : null,
              icon: const Icon(Icons.refresh),
            ),
          ],
        ),
        _composer(),
        if (_thread.isEmpty)
          const Text('Select a discussion to send a message.'),
        if (inbox.busy)
          const LinearProgressIndicator(semanticsLabel: 'Updating mailbox'),
        if (inbox.error.isNotEmpty || inbox.notice.isNotEmpty)
          Semantics(
            liveRegion: true,
            child: Text(
              [inbox.error, inbox.notice].where((s) => s.isNotEmpty).join('\n'),
            ),
          ),
        if (inbox.connected &&
            inbox.isOpen &&
            !inbox.busy &&
            inbox.error.isEmpty &&
            inbox.items.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 16),
            child: Text(
              _direction == 'inbox'
                  ? 'No messages in this inbox.'
                  : 'No messages in this outbox.',
            ),
          ),
        for (final row in inbox.items) _row(row),
        if (inbox.hasMore || inbox.hasPrevious)
          Wrap(
            spacing: 8,
            children: [
              if (inbox.hasPrevious)
                OutlinedButton(
                  onPressed: ready ? () => _turnPage(first: true) : null,
                  child: Text(
                    inbox.newestFirst ? 'Latest messages' : 'First page',
                  ),
                ),
              if (inbox.hasMore)
                OutlinedButton(
                  onPressed: ready ? () => _turnPage(first: false) : null,
                  child: Text(
                    inbox.newestFirst ? 'Older messages' : 'Next page',
                  ),
                ),
            ],
          ),
      ],
    );
  }
}
