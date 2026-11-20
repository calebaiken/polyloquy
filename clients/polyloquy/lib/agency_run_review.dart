import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';

import 'agency_api.dart';
import 'agency_model.dart';

class AgencyRunReview extends StatefulWidget {
  final AgencyModel model;
  final bool foreground;

  const AgencyRunReview({
    super.key,
    required this.model,
    required this.foreground,
  });

  @override
  State<AgencyRunReview> createState() => _AgencyRunReviewState();
}

class _AgencyRunReviewState extends State<AgencyRunReview>
    with WidgetsBindingObserver {
  DialogRoute<String>? _openReview;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) _closeReview();
  }

  @override
  void didUpdateWidget(covariant AgencyRunReview oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!widget.foreground || oldWidget.model != widget.model) _closeReview();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _closeReview();
    super.dispose();
  }

  void _closeReview() {
    final route = _openReview;
    _openReview = null;
    if (route == null) return;
    // A connection notification can arrive during a route transition.
    scheduleMicrotask(() {
      if (route.isActive) route.navigator?.removeRoute(route);
    });
  }

  Future<void> _inspect(Json row, {required bool approval}) async {
    final model = widget.model;
    bool current() =>
        mounted &&
        widget.foreground &&
        identical(widget.model, model) &&
        model.connected &&
        (approval ? model.pendingApprovals : model.runArtifacts).any(
          (item) => identical(item, row),
        );
    if (_openReview != null ||
        !current() ||
        (approval && !model.canReviewApprovals)) {
      return;
    }

    final navigator = Navigator.of(context, rootNavigator: true);
    late final DialogRoute<String> route;
    bool active() => identical(_openReview, route) && current();
    bool canSubmit() => active() && model.canReviewApprovals;
    void submit(String decision) {
      if (route.isCurrent && canSubmit()) navigator.pop(decision);
    }

    void checkScope() {
      if (identical(_openReview, route) && !current()) _closeReview();
    }

    route = DialogRoute<String>(
      context: context,
      builder: (context) => ListenableBuilder(
        listenable: model,
        builder: (context, _) {
          final live = active();
          return AlertDialog(
            scrollable: true,
            title: Text(
              live
                  ? (approval
                        ? 'Review exact tool action'
                        : row['name'] as String)
                  : 'Review closed',
            ),
            content: !live
                ? const Text('This item is no longer current.')
                : approval
                ? Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(row['tool'] as String),
                      const SizedBox(height: 8),
                      const Text('Approval authorizes one attempt.'),
                      const SizedBox(height: 12),
                      SelectableText(_reviewArguments(row['args'])),
                    ],
                  )
                : SelectableText(row['content'] as String),
            actions: [
              TextButton(
                onPressed: () {
                  if (route.isCurrent) navigator.pop();
                },
                child: Text(approval ? 'Close review' : 'Close artifact'),
              ),
              if (approval && live) ...[
                OutlinedButton(
                  onPressed: canSubmit() ? () => submit('deny') : null,
                  child: const Text('Deny this action'),
                ),
                FilledButton(
                  onPressed: canSubmit() ? () => submit('approve') : null,
                  child: const Text('Approve this action'),
                ),
              ],
            ],
          );
        },
      ),
    );
    _openReview = route;
    model.addListener(checkScope);
    try {
      final decision = await navigator.push(route);
      if (approval && decision != null && canSubmit()) {
        await model.decideApproval(row, decision);
      }
    } finally {
      model.removeListener(checkScope);
      if (identical(_openReview, route)) _openReview = null;
    }
  }

  String _reviewArguments(Object? args) {
    const encoder = JsonEncoder.withIndent('  ');
    // Keep invisible direction and separator characters visible in path reviews.
    return encoder.convert(args).replaceAllMapped(
      RegExp(
        r'[\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]',
      ),
      (match) {
        final hex = match[0]!.codeUnitAt(0).toRadixString(16).padLeft(4, '0');
        return '\\u$hex';
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final model = widget.model;
    if (!widget.foreground || !model.connected) return const SizedBox.shrink();

    final approvals = model.pendingApprovals;
    final artifacts = model.runArtifacts;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (approvals.isEmpty && artifacts.isEmpty)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 8),
            child: Text('No pending actions or artifacts in this run.'),
          ),
        for (final row in approvals)
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.rule_outlined),
            title: const Text('Review tool action'),
            subtitle: Text(row['tool'] as String),
            onTap: model.canReviewApprovals
                ? () => unawaited(_inspect(row, approval: true))
                : null,
          ),
        for (final row in artifacts)
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.description_outlined),
            title: Text(row['name'] as String),
            subtitle: const Text('Open text artifact'),
            onTap: () => unawaited(_inspect(row, approval: false)),
          ),
      ],
    );
  }
}
