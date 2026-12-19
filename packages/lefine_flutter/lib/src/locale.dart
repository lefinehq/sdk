/// Locale codes as the Lefine edge spells them: lower case, `-` between parts (`pt_BR` and `pt-BR` are `pt-br`).
String cdnLocale(String locale) => locale.trim().replaceAll('_', '-').toLowerCase();

final _locale = RegExp(r'^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$');
final _script = RegExp(r'^[a-z]{4}$');

/// True for a code the edge can serve (`de`, `pt-br`, `zh-hant-tw`).
bool isCdnLocale(String locale) => _locale.hasMatch(locale);

/// The languages a lookup for [locale] tries before the source language: `pt-br`, then `pt`. A script is never
/// dropped: `zh-hant-tw` tries `zh-hant`, never `zh` (another writing system).
List<String> localeChain(String locale) {
  final parts = cdnLocale(locale).split('-');
  final keep = parts.length >= 2 && _script.hasMatch(parts[1]) ? 2 : 1;
  return [for (var n = parts.length; n >= keep; n--) parts.take(n).join('-')];
}
