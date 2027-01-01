import 'package:flutter_test/flutter_test.dart';
import 'package:lefine_flutter/lefine_flutter.dart';

void main() {
  group('formatMessage', () {
    test('arguments, and an argument not passed stays as written', () {
      expect(formatMessage('Hi {name}!', 'en', {'name': 'Ali'}), 'Hi Ali!');
      expect(formatMessage('Hi {name}!', 'en'), 'Hi {name}!');
      expect(formatMessage('{n} of {total}', 'en', {'n': 2, 'total': 5.0}), '2 of 5');
    });

    test('plural: =N first, then the CLDR category, then other; # is the number', () {
      const m = '{count, plural, =0 {No files} one {# file} other {# files}}';
      expect(formatMessage(m, 'en', {'count': 0}), 'No files');
      expect(formatMessage(m, 'en', {'count': 1}), '1 file');
      expect(formatMessage(m, 'en', {'count': 7}), '7 files');
      const ru = '{n, plural, one {# файл} few {# файла} many {# файлов} other {# файла}}';
      expect(formatMessage(ru, 'ru', {'n': 21}), '21 файл');
      expect(formatMessage(ru, 'ru', {'n': 3}), '3 файла');
      expect(formatMessage(ru, 'ru', {'n': 11}), '11 файлов');
    });

    test('plural with offset, text around it, and a nested argument', () {
      const m = '{host} and {guests, plural, offset:1 =0 {nobody} =1 {{guest}} one {{guest} and # other} other {{guest} and # others}}.';
      expect(formatMessage(m, 'en', {'host': 'Ali', 'guests': 1, 'guest': 'Ayşe'}), 'Ali and Ayşe.');
      expect(formatMessage(m, 'en', {'host': 'Ali', 'guests': 2, 'guest': 'Ayşe'}), 'Ali and Ayşe and 1 other.');
      expect(formatMessage(m, 'en', {'host': 'Ali', 'guests': 4, 'guest': 'Ayşe'}), 'Ali and Ayşe and 3 others.');
    });

    test('select, and other when the value has no branch', () {
      const m = '{g, select, female {She} male {He} other {They}} replied';
      expect(formatMessage(m, 'en', {'g': 'female'}), 'She replied');
      expect(formatMessage(m, 'en', {'g': 'x'}), 'They replied');
    });

    test("quotes: '' is a quote, '{' is a literal brace, # outside a plural is text", () {
      expect(formatMessage("It''s {name}", 'en', {'name': 'ok'}), "It's ok");
      expect(formatMessage("Use '{name}' as is", 'en', {'name': 'x'}), 'Use {name} as is');
      expect(formatMessage('Item #1', 'en'), 'Item #1');
    });

    test('never throws: broken text is printed as written', () {
      expect(formatMessage('{count, plural, one {# x}', 'en', {'count': 1}), '{count, plural, one {# x}');
      expect(formatMessage('{count, plural, one {a}}', 'en', {'count': 'no'}), '{count, plural, one {a}}');
    });
  });

  group('pluralCategory (CLDR cardinal)', () {
    test('languages with other only, English, French, Arabic, Polish, Czech, Welsh', () {
      expect([0, 1, 5].map((n) => pluralCategory(n, 'ja')), ['other', 'other', 'other']);
      expect([0, 1, 2].map((n) => pluralCategory(n, 'en-US')), ['other', 'one', 'other']);
      expect([0, 1, 2, 1000000].map((n) => pluralCategory(n, 'fr')), ['one', 'one', 'other', 'many']);
      expect([0, 1, 2, 5, 11, 100, 102].map((n) => pluralCategory(n, 'ar')), ['zero', 'one', 'two', 'few', 'many', 'other', 'other']);
      expect([1, 2, 5, 22, 25].map((n) => pluralCategory(n, 'pl')), ['one', 'few', 'many', 'few', 'many']);
      expect([1, 3, 5].map((n) => pluralCategory(n, 'cs')), ['one', 'few', 'other']);
      expect([0, 1, 2, 3, 6, 7].map((n) => pluralCategory(n, 'cy')), ['zero', 'one', 'two', 'few', 'many', 'other']);
      expect([1, 2].map((n) => pluralCategory(n, 'tr')), ['one', 'other']);
    });

    test('fractions are other, except French and Brazilian Portuguese below 2', () {
      expect(pluralCategory(1.5, 'en'), 'other');
      expect(pluralCategory(1.5, 'fr'), 'one');
      expect(pluralCategory(1.5, 'pt-BR'), 'one');
      expect(pluralCategory(1.5, 'pt-PT'), 'other');
    });
  });

  group('locales', () {
    test('cdnLocale and the lookup chain; a script is never dropped', () {
      expect(cdnLocale('pt_BR'), 'pt-br');
      expect(localeChain('pt-BR'), ['pt-br', 'pt']);
      expect(localeChain('de'), ['de']);
      expect(localeChain('zh-Hant-TW'), ['zh-hant-tw', 'zh-hant']);
      expect(localeChain('sr-Latn'), ['sr-latn']);
    });
  });
}
