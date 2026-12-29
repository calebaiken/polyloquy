part of 'main.dart';

extension _ObservatoryHome on _AgencyScreenState {
  Widget _home() {
    final now = DateTime.now();
    final period = now.hour < 12
        ? 'morning'
        : now.hour < 18
        ? 'afternoon'
        : 'evening';
    final setup = !model.connected || _signing || _enteringInvitation;
    final reviews = model.activity.where((a) => a.waiting).toList();
    final rooms = model.list('rooms');
    final topics = model.list('threads');
    final selected = model.roomId.isNotEmpty;
    final status = setup
        ? 'Connect to your agency or open saved discussions.'
        : !selected
        ? rooms.isEmpty
              ? 'Create your first workspace to get started.'
              : 'Choose a workspace to continue.'
        : reviews.isEmpty
        ? 'No runs are waiting for your review.'
        : '${reviews.length} ${reviews.length == 1 ? 'run needs' : 'runs need'} your review.';
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        LayoutBuilder(
          builder: (context, limits) {
            final showChart = limits.maxWidth > 560;
            return Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        MaterialLocalizations.of(context).formatFullDate(now),
                        style: InkTone.meta.copyWith(
                          color: InkTone.gold,
                          fontSize: 13,
                        ),
                      ),
                      const SizedBox(height: 6),
                      Text(
                        'Good $period.',
                        style: InkTone.heading.copyWith(
                          fontSize: _wide ? 38 : 29,
                        ),
                      ),
                      const SizedBox(height: 5),
                      Text(
                        status,
                        style: InkTone.detail.copyWith(fontSize: 16),
                      ),
                    ],
                  ),
                ),
                if (showChart)
                  const ExcludeSemantics(
                    child: CustomPaint(
                      size: Size(194, 102),
                      painter: _OrbitChart(),
                    ),
                  ),
              ],
            );
          },
        ),
        const SizedBox(height: 21),
        if (setup)
          _connections()
        else if (!selected) ...[
          Row(
            children: [
              const Expanded(child: Text('Workspaces', style: InkTone.heading)),
              _create(workspace: true),
            ],
          ),
          const SizedBox(height: 12),
          for (final r in rooms) ...[
            ListTile(
              contentPadding: const EdgeInsets.symmetric(horizontal: 4),
              leading: const Icon(Icons.folder_outlined, color: InkTone.gold),
              title: Text('${r['name']}'),
              trailing: const Icon(Icons.chevron_right),
              onTap: model.busy
                  ? null
                  : () => model.selectRoom(r['id'] as String),
            ),
            const Divider(height: 1),
          ],
        ] else ...[
          Wrap(
            spacing: 12,
            runSpacing: 8,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              OutlinedButton.icon(
                onPressed: model.busy ? null : _chooseRoom,
                icon: const Icon(
                  Icons.folder_open_outlined,
                  color: InkTone.gold,
                ),
                label: Text(
                  _room,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              _create(),
            ],
          ),
          const SizedBox(height: 18),
          _summary(),
          const SizedBox(height: 24),
          if (reviews.isNotEmpty) ...[
            const Text('Needs your attention', style: InkTone.heading),
            const SizedBox(height: 12),
            for (final r in reviews.take(3))
              card(
                LayoutBuilder(
                  builder: (context, limits) {
                    final info = Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            const Icon(
                              Icons.pending_actions_outlined,
                              size: 18,
                              color: InkTone.violet,
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                'Pending review',
                                style: InkTone.meta.copyWith(
                                  color: InkTone.violet,
                                ),
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 9),
                        Text(r.title, style: InkTone.heading),
                        if (r.participants.isNotEmpty)
                          Text(r.participants, style: InkTone.detail),
                      ],
                    );
                    final open = FilledButton(
                      onPressed: model.busy || !_foreground
                          ? null
                          : () {
                              _go(5);
                              _edit(() => segment = 2);
                              unawaited(model.openActivityRun(r));
                            },
                      child: const Text('Review actions'),
                    );
                    return limits.maxWidth >= 530
                        ? Row(
                            children: [
                              Expanded(child: info),
                              const SizedBox(width: 16),
                              open,
                            ],
                          )
                        : Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [info, const SizedBox(height: 15), open],
                          );
                  },
                ),
              ),
            if (reviews.length > 3)
              TextButton(
                onPressed: () => _go(2),
                child: const Text('See all activity'),
              ),
          ],
          if (topics.isNotEmpty) ...[
            const SizedBox(height: 8),
            const Text('Continue where you left off', style: InkTone.heading),
            for (final t in topics.take(8)) ...[
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const CircleAvatar(
                  backgroundColor: InkTone.selected,
                  child: Icon(Icons.chat_bubble_outline, color: InkTone.rose),
                ),
                title: Text('${t['title']}'),
                subtitle: Text(_room, style: InkTone.detail),
                trailing: const Icon(Icons.chevron_right),
                onTap: model.busy ? null : () => _openThread(t['id'] as String),
              ),
              const Divider(height: 1),
            ],
            if (topics.length > 8)
              TextButton(
                onPressed: () => _go(6),
                child: const Text('All discussions'),
              ),
          ] else
            const Text(
              'Start a discussion to bring your agents together.',
              style: InkTone.detail,
            ),
          if (model.mockAgents.isEmpty)
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(
                icon: const Icon(Icons.person_add_alt),
                label: const Text('Add a mock agent'),
                onPressed: () => _go(1),
              ),
            ),
        ],
      ],
    );
  }

  Widget _summary() {
    final counts = [
      ('Topics', model.list('threads').length, 6),
      ('Profiles', model.list('agents').length, 1),
      ('Runs', model.activity.length, 2),
    ];
    return DecoratedBox(
      decoration: BoxDecoration(
        color: InkTone.panel,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: InkTone.line),
      ),
      child: Row(
        children: [
          for (final (label, value, id) in counts) ...[
            if (id != 6) Container(width: 1, height: 34, color: InkTone.line),
            Expanded(
              child: Semantics(
                button: true,
                child: InkWell(
                  borderRadius: BorderRadius.circular(12),
                  onTap: () => _go(id),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      vertical: 10,
                      horizontal: 3,
                    ),
                    child: Column(
                      children: [
                        Text('$value', style: InkTone.heading),
                        Text(
                          label,
                          style: InkTone.detail,
                          textAlign: TextAlign.center,
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }

  Future<void> _chooseRoom() async {
    final binding = model.agencyApi;
    final scope = model.draftScope;
    final id = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      useSafeArea: true,
      isScrollControlled: true,
      builder: (ctx) => ListenableBuilder(
        listenable: model,
        builder: (ctx, _) {
          if (binding != model.agencyApi ||
              scope != model.draftScope ||
              !model.connected) {
            return const SafeArea(
              child: ListTile(
                title: Text('Workspace changed. Reopen to continue.'),
              ),
            );
          }
          final rooms = model.list('rooms');
          return SafeArea(
            child: ConstrainedBox(
              constraints: BoxConstraints(
                maxHeight: MediaQuery.sizeOf(ctx).height * .64,
              ),
              child: ListView.builder(
                shrinkWrap: true,
                itemCount: rooms.length + 1,
                itemBuilder: (_, index) {
                  if (index == 0) {
                    return Padding(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 16,
                        vertical: 6,
                      ),
                      child: Wrap(
                        alignment: WrapAlignment.spaceBetween,
                        crossAxisAlignment: WrapCrossAlignment.center,
                        children: [
                          const Text('Workspaces', style: InkTone.heading),
                          AgencyNameButton(
                            model: model,
                            title: 'New workspace',
                            icon: Icons.add,
                            onCreate: (name) async {
                              if (!ctx.mounted ||
                                  ModalRoute.of(ctx)?.isCurrent != true ||
                                  binding != model.agencyApi ||
                                  scope != model.draftScope) {
                                return;
                              }
                              Navigator.pop(ctx);
                              await model.createRoom(name);
                            },
                          ),
                        ],
                      ),
                    );
                  }
                  final r = rooms[index - 1];
                  return ListTile(
                    leading: const Icon(
                      Icons.folder_outlined,
                      color: InkTone.gold,
                    ),
                    title: Text('${r['name']}'),
                    trailing: r['id'] == model.roomId
                        ? const Icon(Icons.check)
                        : null,
                    onTap: model.busy
                        ? null
                        : () => Navigator.pop(ctx, r['id']),
                  );
                },
              ),
            ),
          );
        },
      ),
    );
    if (mounted &&
        id != null &&
        !model.busy &&
        model.connected &&
        binding == model.agencyApi &&
        scope == model.draftScope) {
      await model.selectRoom(id);
    }
  }
}

/// Decorative orbital diagram. It encodes no run or presence data.
class _OrbitChart extends CustomPainter {
  const _OrbitChart();
  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1
      ..color = InkTone.line;
    canvas.translate(size.width / 2, size.height / 2);
    canvas.drawLine(const Offset(-92, 0), const Offset(92, 0), paint);
    canvas.drawLine(const Offset(0, -49), const Offset(0, 49), paint);
    for (final r in [24.0, 43.0]) {
      canvas.drawCircle(Offset.zero, r, paint);
    }
    for (final sign in [-1, 1]) {
      canvas.save();
      canvas.rotate(sign * .48);
      final color = sign == 1 ? InkTone.gold : InkTone.red;
      canvas.drawOval(
        Rect.fromCenter(center: Offset.zero, width: 164, height: 62),
        paint
          ..style = PaintingStyle.stroke
          ..color = color.withValues(alpha: .8)
          ..strokeWidth = 1.4,
      );
      canvas.drawCircle(
        Offset(82.0 * sign, 0),
        4,
        paint
          ..style = PaintingStyle.fill
          ..color = color,
      );
      canvas.restore();
    }
    canvas.drawCircle(Offset.zero, 5, paint..color = InkTone.title);
  }

  @override
  bool shouldRepaint(_OrbitChart oldDelegate) => false;
}
