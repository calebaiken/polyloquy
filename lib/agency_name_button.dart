import 'dart:async';

import 'package:flutter/material.dart';

import 'agency_model.dart';

/// A name entered for one agency or workspace belongs to that binding.
class AgencyNameButton extends StatelessWidget {
  final AgencyModel model;
  final String title;
  final IconData icon;
  final String? roomId;
  final Future<void> Function(String) onCreate;

  const AgencyNameButton({
    super.key,
    required this.model,
    required this.title,
    required this.icon,
    required this.onCreate,
    this.roomId,
  });

  @override
  Widget build(BuildContext context) {
    final api = model.agencyApi;
    bool current() =>
        context.mounted &&
        api != null &&
        identical(model.agencyApi, api) &&
        (roomId == null || model.roomId == roomId);
    bool writable() => current() && model.connected && !model.busy;
    return OutlinedButton.icon(
      onPressed: writable()
          ? () {
              if (writable()) unawaited(_open(context, current, writable));
            }
          : null,
      icon: Icon(icon),
      label: Text(title),
    );
  }

  Future<void> _open(
    BuildContext context,
    bool Function() current,
    bool Function() writable,
  ) async {
    final navigator = Navigator.of(context, rootNavigator: true);
    var name = '';
    var invalidated = false;
    late final DialogRoute<String> route;
    bool active() => !invalidated && current() && route.isCurrent;
    void submit(String input) {
      final trimmed = input.trim();
      if (active() && writable() && trimmed.isNotEmpty) {
        navigator.pop(trimmed);
      }
    }

    void checkBinding() {
      if (invalidated || current()) return;
      invalidated = true;
      name = '';
      // A model notification can arrive while Flutter is updating its routes.
      // Remove only this dialog, including when another route is above it.
      scheduleMicrotask(() {
        if (route.isActive) navigator.removeRoute(route);
      });
    }

    route = DialogRoute<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(title),
        content: TextField(
          autofocus: true,
          maxLength: 120,
          decoration: const InputDecoration(labelText: 'Name'),
          onChanged: (value) {
            if (active()) name = value;
          },
          onSubmitted: submit,
        ),
        actions: [
          TextButton(
            onPressed: () {
              if (route.isCurrent) navigator.pop();
            },
            child: const Text('Cancel'),
          ),
          ListenableBuilder(
            listenable: model,
            builder: (_, child) => FilledButton(
              onPressed: writable() ? () => submit(name) : null,
              child: child,
            ),
            child: const Text('Create'),
          ),
        ],
      ),
    );
    model.addListener(checkBinding);
    try {
      final result = await navigator.push(route);
      if (result != null && !invalidated && writable()) await onCreate(result);
    } finally {
      model.removeListener(checkBinding);
    }
  }
}
