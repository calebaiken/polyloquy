import 'package:flutter/material.dart';

abstract final class InkTone {
  static const canvas = Color(0xff101014),
      rail = Color(0xff0d0d11),
      panel = Color(0xff16161b),
      field = Color(0xff1c1c23),
      line = Color(0xff32323b),
      control = Color(0xff77717f),
      title = Color(0xfff3efe6),
      body = Color(0xffe2dfe4),
      muted = Color(0xffb7b4be),
      primary = Color(0xffb62342),
      red = Color(0xffed4e6a),
      rose = Color(0xffff748c),
      selected = Color(0xff3c1924),
      gold = Color(0xffdfba80),
      violet = Color(0xffc7a9ff),
      mint = Color(0xff7ad6af),
      blue = Color(0xff91bff0);
  static const meta = TextStyle(
    fontFamily: 'IBM Plex Mono',
    fontSize: 12,
    color: muted,
  );
  static const detail = TextStyle(color: muted, height: 1.5, fontSize: 14);
  static const heading = TextStyle(
    fontFamily: 'Space Grotesk',
    fontWeight: FontWeight.w700,
    color: title,
    fontSize: 19,
    height: 1.22,
  );
}

ThemeData observatoryTheme() {
  const scheme = ColorScheme.dark(
    primary: InkTone.rose,
    onPrimary: InkTone.rail,
    secondary: InkTone.gold,
    surface: InkTone.panel,
    onSurface: InkTone.title,
    outline: InkTone.line,
    onSurfaceVariant: InkTone.muted,
    outlineVariant: InkTone.line,
    error: Color(0xffff99a7),
    surfaceTint: Colors.transparent,
  );
  final border = OutlineInputBorder(
    borderRadius: BorderRadius.circular(10),
    borderSide: const BorderSide(color: InkTone.control),
  );
  final shape = RoundedRectangleBorder(borderRadius: BorderRadius.circular(9));
  return ThemeData(
    useMaterial3: true,
    colorScheme: scheme,
    scaffoldBackgroundColor: InkTone.canvas,
    dividerColor: InkTone.line,
    dividerTheme: const DividerThemeData(color: InkTone.line, thickness: 1),
    fontFamily: 'Space Grotesk',
    fontFamilyFallback: const ['Segoe UI', 'Arial'],
    textTheme: const TextTheme(
      headlineSmall: InkTone.heading,
      titleLarge: InkTone.heading,
      titleMedium: TextStyle(fontWeight: FontWeight.w600, fontSize: 17),
      bodyLarge: TextStyle(fontSize: 16, height: 1.48, color: InkTone.body),
      bodyMedium: TextStyle(fontSize: 15, height: 1.46, color: InkTone.body),
      labelMedium: InkTone.meta,
    ),
    iconTheme: const IconThemeData(color: InkTone.muted, size: 21),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        backgroundColor: InkTone.primary,
        foregroundColor: Colors.white,
        minimumSize: const Size(44, 44),
        shape: shape,
        textStyle: const TextStyle(
          fontFamily: 'Space Grotesk',
          fontSize: 15,
          fontWeight: FontWeight.w600,
        ),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        foregroundColor: InkTone.title,
        side: const BorderSide(color: InkTone.control),
        minimumSize: const Size(44, 44),
        shape: shape,
      ),
    ),
    cardTheme: CardThemeData(
      color: InkTone.panel,
      elevation: 0,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(13),
        side: const BorderSide(color: InkTone.line),
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: InkTone.field,
      border: border,
      enabledBorder: border,
      focusedBorder: border.copyWith(
        borderSide: const BorderSide(color: InkTone.rose),
      ),
      hintStyle: InkTone.detail,
      contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
    ),
  );
}

class OrbitMark extends CustomPainter {
  const OrbitMark();
  @override
  void paint(Canvas canvas, Size size) {
    final r = size.shortestSide / 2;
    canvas.translate(r, r);
    final paint = Paint()
      ..isAntiAlias = true
      ..strokeWidth = r * .135
      ..style = PaintingStyle.stroke;
    for (final i in [-1, 1]) {
      canvas.save();
      canvas.rotate(i * .73);
      canvas.drawOval(
        Rect.fromCenter(center: Offset.zero, width: 2.33 * r, height: r),
        paint..color = i == 1 ? InkTone.gold : InkTone.red,
      );
      canvas.restore();
    }
    canvas.drawCircle(
      Offset.zero,
      r * .155,
      paint
        ..color = InkTone.title
        ..style = PaintingStyle.fill,
    );
  }

  @override
  bool shouldRepaint(OrbitMark oldDelegate) => false;
}

class IdentityMark extends StatelessWidget {
  final String id;
  final bool owner;
  const IdentityMark(this.id, {super.key, this.owner = false});
  static const colors = [
    InkTone.gold,
    InkTone.violet,
    InkTone.blue,
    InkTone.mint,
    InkTone.rose,
  ];
  static const icons = [
    Icons.auto_awesome_outlined,
    Icons.diamond_outlined,
    Icons.show_chart,
    Icons.view_in_ar_outlined,
    Icons.light_mode_outlined,
  ];
  int get index =>
      id.codeUnits.fold<int>(0, (hash, c) => (hash * 31 + c) % 997) %
      colors.length;
  Color get color => owner ? InkTone.title : colors[index];
  @override
  Widget build(BuildContext context) => CircleAvatar(
    radius: 19,
    backgroundColor: owner ? InkTone.selected : color.withValues(alpha: .12),
    child: Icon(
      owner ? Icons.person_outline : icons[index],
      size: 21,
      color: color,
    ),
  );
}

class ObservatoryTabs extends StatelessWidget {
  final List<String> items;
  final int segment;
  final ValueChanged<int> onChanged;
  const ObservatoryTabs({
    super.key,
    required this.items,
    required this.segment,
    required this.onChanged,
  });
  @override
  Widget build(BuildContext context) => Container(
    decoration: const BoxDecoration(
      border: Border(bottom: BorderSide(color: InkTone.line)),
    ),
    child: SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: Row(
        children: [
          for (final (i, item) in items.indexed)
            Padding(
              padding: EdgeInsets.only(
                right: MediaQuery.sizeOf(context).width < 440 ? 16 : 25,
              ),
              child: Semantics(
                selected: segment == i,
                button: true,
                child: InkWell(
                  onTap: () => onChanged(i),
                  child: Container(
                    constraints: const BoxConstraints(minHeight: 49),
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      border: Border(
                        bottom: BorderSide(
                          width: 2.5,
                          color: i == segment
                              ? InkTone.red
                              : Colors.transparent,
                        ),
                      ),
                    ),
                    child: Text(
                      item,
                      style: TextStyle(
                        color: i == segment ? InkTone.title : InkTone.muted,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    ),
  );
}
