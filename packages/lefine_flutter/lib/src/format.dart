import 'plural.dart';

/// Formats an ICU message as the edge serves it, with [args]: `{name}`, `{n, plural, =0 {none} one {# item} other {# items}}`
/// (`offset:` too), `{g, select, female {her} other {their}}`, and `{n, selectordinal, ...}` (exact `=N`, else `other`).
/// `{x, number}`, `{x, date}` and `{x, time}` print the value as it is. `''` is a quote; `'{'` quotes a brace.
///
/// It never throws: an argument the app did not pass stays as `{name}`, and text that does not parse is printed as written.
String formatMessage(String message, String locale, [Map<String, Object?> args = const {}]) {
  try {
    return _Formatter(locale, args).run(message, null);
  } catch (_) {
    return message;
  }
}

/// True when [message] has an argument or an ICU block (anything [formatMessage] would change).
bool hasArguments(String message) => message.contains('{') || message.contains("'");

class _Formatter {
  _Formatter(this.locale, this.args);
  final String locale;
  final Map<String, Object?> args;

  /// [pound] is the number `#` prints inside a plural branch (null outside one).
  String run(String msg, num? pound) {
    final out = StringBuffer();
    var i = 0;
    while (i < msg.length) {
      final c = msg[i];
      if (c == "'") {
        // '' is a quote; a quote before { } # starts a literal run up to the next lone quote.
        if (i + 1 < msg.length && msg[i + 1] == "'") {
          out.write("'");
          i += 2;
          continue;
        }
        if (i + 1 < msg.length && '{}#'.contains(msg[i + 1])) {
          var j = i + 1;
          while (j < msg.length) {
            if (msg[j] == "'") {
              if (j + 1 < msg.length && msg[j + 1] == "'") {
                out.write("'");
                j += 2;
                continue;
              }
              break;
            }
            out.write(msg[j]);
            j++;
          }
          i = j + 1;
          continue;
        }
        out.write(c);
        i++;
      } else if (c == '{') {
        final end = _closing(msg, i);
        if (end < 0) {
          out.write(msg.substring(i));
          break;
        }
        out.write(_argument(msg.substring(i + 1, end), msg.substring(i, end + 1), pound));
        i = end + 1;
      } else if (c == '#' && pound != null) {
        out.write(_number(pound));
        i++;
      } else {
        out.write(c);
        i++;
      }
    }
    return out.toString();
  }

  /// The index of the brace that closes the one at [start], or -1. Quoted braces do not count.
  int _closing(String s, int start) {
    var depth = 0;
    var quoted = false;
    for (var j = start; j < s.length; j++) {
      final c = s[j];
      if (c == "'") {
        if (j + 1 < s.length && s[j + 1] == "'") {
          j++;
          continue;
        }
        if (quoted || (j + 1 < s.length && '{}#'.contains(s[j + 1]))) quoted = !quoted;
        continue;
      }
      if (quoted) continue;
      if (c == '{') depth++;
      if (c == '}' && --depth == 0) return j;
    }
    return -1;
  }

  String _argument(String body, String raw, num? pound) {
    final first = body.indexOf(',');
    final name = (first < 0 ? body : body.substring(0, first)).trim();
    if (first < 0) {
      if (!args.containsKey(name)) return raw;
      return _plain(args[name]);
    }
    final rest = body.substring(first + 1);
    final second = rest.indexOf(',');
    final type = (second < 0 ? rest : rest.substring(0, second)).trim();
    final options = second < 0 ? '' : rest.substring(second + 1);
    final value = args[name];
    switch (type) {
      case 'plural' || 'selectordinal':
        if (value is! num) return raw;
        final (offset, branches) = _branches(options);
        final shown = value - offset;
        final exact = branches['=${_number(value)}'];
        final category = type == 'plural' ? pluralCategory(shown, locale) : 'other';
        final chosen = exact ?? branches[category] ?? branches['other'];
        return chosen == null ? raw : run(chosen, shown);
      case 'select':
        if (!args.containsKey(name)) return raw;
        final (_, branches) = _branches(options);
        final chosen = branches['$value'] ?? branches['other'];
        return chosen == null ? raw : run(chosen, pound);
      default: // number, date, time and anything else: the value as it is
        if (!args.containsKey(name)) return raw;
        return _plain(value);
    }
  }

  /// `offset:1 =0 {a} one {b} other {c}` → (1, {=0: a, one: b, other: c}).
  (num, Map<String, String>) _branches(String s) {
    num offset = 0;
    final out = <String, String>{};
    var i = 0;
    while (i < s.length) {
      while (i < s.length && s[i].trim().isEmpty) {
        i++;
      }
      final start = i;
      while (i < s.length && s[i] != '{' && s[i].trim().isNotEmpty) {
        i++;
      }
      final selector = s.substring(start, i);
      if (selector.startsWith('offset:')) {
        offset = num.tryParse(selector.substring(7)) ?? 0;
        continue;
      }
      while (i < s.length && s[i].trim().isEmpty) {
        i++;
      }
      if (i >= s.length || s[i] != '{') break;
      final end = _closing(s, i);
      if (end < 0) break;
      if (selector.isNotEmpty) out[selector] = s.substring(i + 1, end);
      i = end + 1;
    }
    return (offset, out);
  }

  String _plain(Object? v) => v is num ? _number(v) : '$v';
  String _number(num n) => n == n.truncate() ? '${n.truncate()}' : '$n';
}
