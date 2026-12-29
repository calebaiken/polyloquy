part of 'main.dart';

extension _ObservatoryDiscussion on _AgencyScreenState {
  Widget _tabs(List<String> items) => ObservatoryTabs(
    items: items,
    segment: segment,
    onChanged: (i) => _edit(() => segment = i),
  );

  Widget _discussion(bool split) {
    final selected = model.threadId.isNotEmpty;
    final index = tab == 0 && segment == 2;
    final live = selected && (segment == 0 || (tab == 0 && segment == 1));
    final pad = _wide ? 28.0 : 17.0;
    return LayoutBuilder(
      builder: (ctx, limits) {
        final compact = limits.maxHeight < 445;
        final condensed =
            compact &&
            MediaQuery.viewInsetsOf(ctx).bottom == 0 &&
            limits.maxHeight >= 235;
        final body = !selected || index
            ? _topicList()
            : tab == 5 && segment == 1
            ? _review(files: true)
            : segment == 2
            ? _runs(split)
            : _messages();
        return Padding(
          padding: EdgeInsets.fromLTRB(
            pad,
            compact
                ? 0
                : _wide
                ? 24
                : 13,
            pad,
            10,
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (!compact) ...[
                if (!_wide && model.roomId.isNotEmpty)
                  Row(
                    children: [
                      const Icon(
                        Icons.folder_outlined,
                        color: InkTone.gold,
                        size: 18,
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          _room,
                          style: const TextStyle(color: InkTone.gold),
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      if (selected && !index) _readerButton(),
                    ],
                  ),
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        index || !selected ? _title : _topic,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: InkTone.heading.copyWith(
                          fontSize: _wide ? 28 : 24,
                        ),
                      ),
                    ),
                    if (_wide && selected && !index) _readerButton(),
                  ],
                ),
              ],
              if (condensed &&
                  selected &&
                  !(_iphone && MediaQuery.sizeOf(context).height < 455))
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        index ? _title : _topic,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: InkTone.heading,
                      ),
                    ),
                    if (!index) _readerButton(),
                  ],
                ),
              if (selected && (!compact || condensed || !live))
                _tabs(
                  tab == 5
                      ? ['Discussion', 'Files', 'Runs']
                      : [
                          'Threaded',
                          'Live chat',
                          _iphone ? 'All chats' : 'All discussions',
                        ],
                ),
              if (selected &&
                  !model.connected &&
                  (model.hasDiscussionReading || !model.refreshing))
                Text(
                  model.hasDiscussionReading
                      ? 'Last received view · offline'
                      : 'Reconnect to load this discussion.',
                  style: InkTone.detail,
                ),
              Expanded(child: body),
              if (live)
                ConstrainedBox(
                  constraints: BoxConstraints(
                    maxHeight:
                        limits.maxHeight *
                        (condensed
                            ? .41
                            : compact
                            ? .64
                            : .38),
                  ),
                  child: _composer(compact),
                ),
            ],
          ),
        );
      },
    );
  }

  Widget _readerButton() => IconButton(
    tooltip: 'Find in discussion',
    icon: const Icon(Icons.manage_search_rounded, size: 26),
    onPressed: _findInDiscussion,
  );

  Widget _topicList() => SingleChildScrollView(
    padding: const EdgeInsets.symmetric(vertical: 18),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (model.threadId.isEmpty) ...[
          const Text(
            'Select or create a workspace and discussion to begin.',
            style: InkTone.detail,
          ),
          const SizedBox(height: 16),
        ],
        if (!model.connected)
          FilledButton(
            onPressed: () => _go(7),
            child: const Text('Connection settings'),
          )
        else ...[
          _create(),
          if (model.roomId.isEmpty)
            for (final r in model.list('rooms'))
              ListTile(
                leading: const Icon(Icons.folder_outlined, color: InkTone.gold),
                title: Text('${r['name']}'),
                onTap: model.busy
                    ? null
                    : () => model.selectRoom(r['id'] as String),
              ),
          for (final t in model.list('threads'))
            ListTile(
              leading: const Icon(Icons.tag),
              title: Text('${t['title']}'),
              onTap: model.busy
                  ? null
                  : () {
                      _edit(() => segment = 0);
                      unawaited(model.selectThread(t['id'] as String));
                    },
            ),
        ],
      ],
    ),
  );

  Widget _messages() {
    final threaded = segment == 0;
    if (_timeline == null ||
        _threaded != threaded ||
        !identical(_timelineSource, model.snapshot)) {
      _timelineSource = model.snapshot;
      _threaded = threaded;
      _timeline = discussionOrder(model.list('messages'), threaded: threaded);
    }
    final messages = _timeline!;
    final authors = model.discussionAuthors;
    if (messages.isEmpty) {
      return const Center(
        child: Text('Start the discussion below.', style: InkTone.detail),
      );
    }
    // Keep short discussions next to the title. Long transcripts stay lazy
    // and anchored to the newest message when a response arrives.
    final short = messages.length <= 8;
    final list = ListView.builder(
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      shrinkWrap: short,
      key: ValueKey((model.draftScope, threaded)),
      reverse: true,
      padding: const EdgeInsets.symmetric(vertical: 18),
      itemCount: messages.length,
      itemBuilder: (ctx, i) {
        final row = messages[messages.length - i - 1];
        final m = row.message;
        final me = m['origin'] == 'user';
        final name = authors[m['id']] ?? (me ? 'You' : '${m['origin']}');
        final mark = IdentityMark('${m['agentId'] ?? name}', owner: me);
        final time = DateTime.tryParse('${m['createdAt']}')?.toLocal();
        final level = row.depth.clamp(0, _wide ? 4 : 2);
        return Container(
          margin: EdgeInsets.only(
            left: level == 0 ? 0 : 18 + (level - 1) * (_wide ? 38.0 : 24.0),
          ),
          padding: EdgeInsets.only(
            top: 12,
            bottom: 12,
            left: level == 0 ? 0 : 15,
          ),
          decoration: level == 0
              ? null
              : const BoxDecoration(
                  border: Border(
                    left: BorderSide(color: Color(0xff574953), width: 1.5),
                  ),
                ),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              mark,
              const SizedBox(width: 13),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Wrap(
                      spacing: 11,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        Text(
                          name,
                          style: InkTone.heading.copyWith(
                            fontSize: 17,
                            color: mark.color,
                          ),
                        ),
                        if (time != null)
                          Text(
                            TimeOfDay.fromDateTime(time).format(ctx),
                            style: InkTone.meta,
                          ),
                        Text(
                          [
                            m['kind'],
                            m['status'],
                          ].whereType<String>().join(' · '),
                          style: InkTone.meta,
                        ),
                      ],
                    ),
                    const SizedBox(height: 5),
                    SelectableText(
                      '${m['content']}',
                      style: Theme.of(ctx).textTheme.bodyLarge
                          ?.copyWith(fontSize: readingSize),
                    ),
                  ],
                ),
              ),
            ],
          ),
        );
      },
    );
    return short ? Align(alignment: Alignment.topCenter, child: list) : list;
  }

  Widget _composer(bool compact) => Container(
    decoration: BoxDecoration(
      color: InkTone.field,
      borderRadius: BorderRadius.circular(14),
      border: Border.all(color: InkTone.line),
    ),
    child: SingleChildScrollView(
      padding: const EdgeInsets.all(10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _submissionWarnings(),
          TextField(
            controller: draft,
            onChanged: model.setDraft,
            minLines: _wide && !compact ? 2 : 1,
            maxLines: compact ? 2 : 6,
            maxLength: 24000,
            enabled: !model.busy,
            decoration: InputDecoration(
              hintText: 'Message #$_topic…',
              hintMaxLines: 1,
              counterText: '',
              isDense: true,
              contentPadding: const EdgeInsets.all(8),
              border: InputBorder.none,
              enabledBorder: InputBorder.none,
              focusedBorder: InputBorder.none,
            ),
          ),
          Row(
            children: [
              if (model.supportsMockRuns)
                IconButton(
                  tooltip: 'Group discussion',
                  onPressed: _group,
                  icon: const Icon(Icons.group_add_outlined),
                ),
              if (model.connected && model.mockAgents.isEmpty)
                Expanded(
                  child: TextButton(
                    onPressed: model.busy ? null : () => _go(1),
                    child: const Text('Add a mock agent'),
                  ),
                )
              else
                Expanded(
                  child: picker(
                    _wide ? 'Persistent mock agent' : 'Mock agent',
                    model.agentId,
                    [
                      for (final a in model.mockAgents.values)
                        {'id': a.id, 'label': a.label},
                    ],
                    model.selectAgent,
                    'label',
                  ),
                ),
              const SizedBox(width: 9),
              if (_wide) ...[
                Tooltip(
                  message: _native?.signedIn == true
                      ? 'Unsent drafts can be saved on this device.'
                      : 'Drafts stay in memory until sent.',
                  child: const Icon(Icons.info_outline, size: 17),
                ),
                const SizedBox(width: 9),
              ],
              IconButton.filled(
                tooltip: 'Send to selected mock agent',
                onPressed: model.canSubmit ? model.submit : null,
                style: IconButton.styleFrom(
                  backgroundColor: model.canSubmit
                      ? InkTone.primary
                      : InkTone.line,
                  foregroundColor: Colors.white,
                  minimumSize: const Size(44, 44),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(10),
                  ),
                ),
                icon: const Icon(Icons.arrow_upward),
              ),
            ],
          ),
        ],
      ),
    ),
  );

  Future<void> _group() async {
    final api = model.agencyApi;
    final scope = model.draftScope;
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (ctx) => ListenableBuilder(
        listenable: model,
        builder: (ctx, _) => Padding(
          padding: EdgeInsets.fromLTRB(
            22,
            0,
            22,
            MediaQuery.viewInsetsOf(ctx).bottom + 20,
          ),
          child: SingleChildScrollView(
            child:
                api == model.agencyApi &&
                    scope == model.draftScope &&
                    model.connected
                ? AgencyGroupComposer(model: model)
                : const Text(
                    'Discussion changed. Close this panel and reopen it to continue.',
                  ),
          ),
        ),
      ),
    );
  }

  Widget _review({bool files = false}) {
    final pending = model.activity
        .where((r) => r.threadId == model.threadId && r.waiting)
        .firstOrNull;
    return SingleChildScrollView(
      padding: const EdgeInsets.symmetric(vertical: 20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (files) ...[
            const Text('Text artifacts', style: InkTone.heading),
            const SizedBox(height: 8),
            const Text(
              'Files and pending actions for the selected run.',
              style: InkTone.detail,
            ),
          ],
          if (!model.connected)
            const Text(
              'Reconnect to review live actions and files.',
              style: InkTone.detail,
            )
          else if (model.selectedRunId.isEmpty && pending != null) ...[
            const Row(
              children: [
                Icon(Icons.pending_actions_outlined, color: InkTone.violet),
                SizedBox(width: 8),
                Expanded(
                  child: Text(
                    'Pending review',
                    style: TextStyle(color: InkTone.violet),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 14),
            Text(pending.title, style: InkTone.heading),
            Text(pending.participants, style: InkTone.detail),
            const SizedBox(height: 16),
            FilledButton(
              onPressed: model.busy || !_foreground
                  ? null
                  : () => model.openActivityRun(pending),
              child: const Text('Review actions'),
            ),
            const SizedBox(height: 10),
          ] else if (model.selectedRunId.isEmpty)
            const Text(
              'Select a run to see its actions and files.',
              style: InkTone.detail,
            )
          else ...[
            const SizedBox(height: 14),
            SelectableText(
              'Run  ${model.selectedRunId}',
              style: InkTone.meta.copyWith(fontFamily: 'Commit Mono'),
            ),
            const SizedBox(height: 10),
            AgencyRunReview(model: model, foreground: _foreground),
          ],
          if (model.connected &&
              model.threadId.isNotEmpty &&
              tab == 5 &&
              segment != 2)
            OutlinedButton.icon(
              onPressed: () => _edit(() => segment = 2),
              icon: const Icon(Icons.list_alt_outlined),
              label: const Text('Browse runs'),
            ),
        ],
      ),
    );
  }

  Widget _runs(bool split) {
    final entries = model.activity
        .where((e) => e.threadId == model.threadId)
        .toList();
    if (entries.isEmpty) {
      return const Center(
        child: Text('No runs in this discussion.', style: InkTone.detail),
      );
    }
    return ListView.builder(
      itemCount: entries.length,
      itemBuilder: (ctx, i) {
        final r = entries[i];
        final selected = model.selectedRunId == r.id;
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            ListTile(
              contentPadding: EdgeInsets.zero,
              selected: selected,
              leading: Icon(
                r.waiting
                    ? Icons.pending_outlined
                    : Icons.monitor_heart_outlined,
                color: r.waiting ? InkTone.violet : InkTone.gold,
              ),
              title: Text(r.participants),
              subtitle: Text(
                '${r.run['state']} · ${r.id}',
                style: InkTone.meta,
              ),
              onTap: !model.connected || model.busy
                  ? null
                  : () => model.openActivityRun(r),
            ),
            if (selected && !split)
              AgencyRunReview(model: model, foreground: _foreground),
            const Divider(height: 1),
          ],
        );
      },
    );
  }

  Widget _inspector() => Container(
    decoration: const BoxDecoration(
      color: InkTone.panel,
      border: Border(left: BorderSide(color: InkTone.line)),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        SizedBox(
          height: 68,
          child: Row(
            children: [
              const SizedBox(width: 20),
              const Expanded(child: Text('Inspector', style: InkTone.heading)),
              IconButton(
                tooltip: 'Close inspector',
                onPressed: () => _edit(() => inspector = false),
                icon: const Icon(Icons.close, size: 18),
              ),
              const SizedBox(width: 8),
            ],
          ),
        ),
        const Divider(height: 1),
        Expanded(
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 20),
            child: _review(),
          ),
        ),
      ],
    ),
  );
}
