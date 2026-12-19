// CLDR cardinal plural categories (CLDR 44, cardinal rules), written out here so the package needs no i18n dependency.
// Whole numbers follow CLDR exactly for the languages below; a number with a fraction is `other`, except where
// CLDR gives such numbers their own category in a common case (French and Portuguese `one` for 0 < n < 2).
// A language not listed uses `one` for 1, else `other` (English's rule, right for most European languages).

/// The plural category of [n] in [locale]: `zero`, `one`, `two`, `few`, `many` or `other`.
String pluralCategory(num n, String locale) {
  final lang = locale.toLowerCase().replaceAll('_', '-').split('-').first;
  final region = locale.toLowerCase().replaceAll('_', '-').split('-').skip(1).firstOrNull;
  final abs = n.abs();
  final whole = abs == abs.truncate();
  final i = abs.truncate();
  if (!whole) {
    if ((lang == 'fr' || (lang == 'pt' && region != 'pt')) && i <= 1) return 'one';
    return 'other';
  }
  final m10 = i % 10, m100 = i % 100;
  switch (lang) {
    case 'ja' || 'zh' || 'ko' || 'th' || 'vi' || 'id' || 'ms' || 'lo' || 'my' || 'km' || 'yue' || 'jv' || 'su':
      return 'other';
    case 'fr':
      if (i <= 1) return 'one';
      return i != 0 && i % 1000000 == 0 ? 'many' : 'other';
    case 'pt':
      if (region == 'pt') return i == 1 ? 'one' : (i != 0 && i % 1000000 == 0 ? 'many' : 'other');
      if (i <= 1) return 'one';
      return i != 0 && i % 1000000 == 0 ? 'many' : 'other';
    case 'es' || 'it' || 'ca':
      if (i == 1) return 'one';
      return i != 0 && i % 1000000 == 0 ? 'many' : 'other';
    case 'hi' || 'bn' || 'gu' || 'kn' || 'am' || 'zu' || 'fa' || 'as':
      return i <= 1 ? 'one' : 'other';
    case 'ru' || 'uk' || 'be':
      if (m10 == 1 && m100 != 11) return 'one';
      if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'few';
      return 'many';
    case 'pl':
      if (i == 1) return 'one';
      if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'few';
      return 'many';
    case 'cs' || 'sk':
      if (i == 1) return 'one';
      return i >= 2 && i <= 4 ? 'few' : 'other';
    case 'hr' || 'sr' || 'bs' || 'sh':
      if (m10 == 1 && m100 != 11) return 'one';
      if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'few';
      return 'other';
    case 'lt':
      if (m10 == 1 && (m100 < 11 || m100 > 19)) return 'one';
      if (m10 >= 2 && (m100 < 11 || m100 > 19)) return 'few';
      return 'other';
    case 'lv':
      if (m10 == 0 || (m100 >= 11 && m100 <= 19)) return 'zero';
      if (m10 == 1 && m100 != 11) return 'one';
      return 'other';
    case 'ro' || 'mo':
      if (i == 1) return 'one';
      if (i == 0 || (m100 >= 1 && m100 <= 19)) return 'few';
      return 'other';
    case 'sl':
      if (m100 == 1) return 'one';
      if (m100 == 2) return 'two';
      if (m100 == 3 || m100 == 4) return 'few';
      return 'other';
    case 'ar':
      if (i == 0) return 'zero';
      if (i == 1) return 'one';
      if (i == 2) return 'two';
      if (m100 >= 3 && m100 <= 10) return 'few';
      if (m100 >= 11) return 'many';
      return 'other';
    case 'he' || 'iw':
      if (i == 1) return 'one';
      if (i == 2) return 'two';
      return 'other';
    case 'ga':
      if (i == 1) return 'one';
      if (i == 2) return 'two';
      if (i >= 3 && i <= 6) return 'few';
      if (i >= 7 && i <= 10) return 'many';
      return 'other';
    case 'cy':
      return switch (i) { 0 => 'zero', 1 => 'one', 2 => 'two', 3 => 'few', 6 => 'many', _ => 'other' };
    case 'mt':
      if (i == 1) return 'one';
      if (i == 2) return 'two';
      if (i == 0 || (m100 >= 3 && m100 <= 10)) return 'few';
      if (m100 >= 11 && m100 <= 19) return 'many';
      return 'other';
    case 'is' || 'mk':
      return m10 == 1 && m100 != 11 ? 'one' : 'other';
    case 'fil' || 'tl':
      return (i >= 1 && i <= 3) || (m10 != 4 && m10 != 6 && m10 != 9) ? 'one' : 'other';
    default:
      return i == 1 ? 'one' : 'other';
  }
}
