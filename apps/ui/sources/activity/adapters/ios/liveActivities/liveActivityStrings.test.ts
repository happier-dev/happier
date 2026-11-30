import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const nativeFile = (name: string) =>
  readFileSync(
    new URL(`../../../../../widgets/native/${name}`, import.meta.url),
    'utf8',
  );

describe('LiveActivity.xcstrings', () => {
  it('translates every literal key the native surfaces read, in every locale the catalog ships', () => {
    const catalog = JSON.parse(nativeFile('LiveActivity.xcstrings')) as {
      strings: Record<
        string,
        { localizations: Record<string, { stringUnit: { value: string } }> }
      >;
    };
    const locales = Object.keys(
      catalog.strings['liveActivity.allowOnce'].localizations,
    );
    const swift = [
      'HappierActivityDesign.swift',
      'HappierFocusLiveActivityView.swift',
      'HappierActivityWidgets.swift',
      'HappierWidgetTemplates.swift',
      'HappierWidgetGallery.swift',
    ]
      .map(nativeFile)
      .join('\n');
    // `liveActivity.state` is a snapshot marker (the title is the state word), not a string the surfaces show.
    const keys = new Set(
      [...swift.matchAll(/"(liveActivity\.[A-Za-z.]+)"/g)].map(
        (match) => match[1],
      ),
    );
    keys.delete('liveActivity.state');
    // The gallery reads its own keys through a `liveActivity.widget.` prefix helper; check those too.
    for (const match of swift.matchAll(/widgetString\("([A-Za-z.]+)"/g)) {
      keys.add(`liveActivity.widget.${match[1]}`);
    }

    expect(keys.size).toBeGreaterThan(0);
    for (const key of keys) {
      expect(
        Object.keys(catalog.strings[key]?.localizations ?? {}).sort(),
        key,
      ).toEqual([...locales].sort());
    }
  });
});

describe('Quiet forms item words', () => {
  it('say the island\'s words on every TypeScript surface (the notch), in every locale the catalog ships', async () => {
    const catalog = JSON.parse(nativeFile('LiveActivity.xcstrings')) as {
      strings: Record<string, { localizations: Record<string, {
        stringUnit?: { value: string };
        variations?: { plural: Record<string, { stringUnit: { value: string } }> };
      }> }>;
    };
    const { en } = await import('@/text/translations/en');
    const locales = {
      en, ca: (await import('@/text/translations/ca')).ca, de: (await import('@/text/translations/de')).de,
      es: (await import('@/text/translations/es')).es, fr: (await import('@/text/translations/fr')).fr,
      it: (await import('@/text/translations/it')).it, ja: (await import('@/text/translations/ja')).ja,
      pl: (await import('@/text/translations/pl')).pl, pt: (await import('@/text/translations/pt')).pt,
      ru: (await import('@/text/translations/ru')).ru, 'zh-Hans': (await import('@/text/translations/zh-Hans')).zhHans,
      'zh-Hant': (await import('@/text/translations/zh-Hant')).zhHant,
    };
    // The catalog's value with its numbers filled in order (`%lld`, `%2$lld`, and the plural's `%arg`).
    const native = (key: string, locale: string, ...numbers: number[]) => {
      const entry = catalog.strings[key]!.localizations[locale]!;
      const plural = (count: number) => entry.variations!.plural[count === 1 ? 'one' : 'other']!.stringUnit.value;
      let value = entry.stringUnit?.value ?? plural(numbers[0]!);
      value = value.replace('%#@findings@', `${numbers[0] === 1 ? '%lld finding' : '%lld findings'}`);
      let index = 0;
      return value.replace(/%(?:\d\$)?lld|%arg/g, () => String(numbers[index++]));
    };
    for (const [locale, translations] of Object.entries(locales)) {
      const items = translations.settingsNotifications.activitySurfaces.items;
      expect(items.stepOf({ current: 4, total: 5 }), locale).toBe(native('liveActivity.stepOf', locale, 4, 5));
      expect(items.findings({ count: 3 }), locale).toBe(native('liveActivity.findings', locale, 3));
      expect(items.findingsBlocking({ count: 3, blocking: 1 }), locale).toBe(native('liveActivity.findingsBlocking', locale, 3, 1));
      expect(items.queue({ count: 4 }), locale).toBe(native('liveActivity.queue', locale, 4));
      expect(items.queuePartial({ count: 25 }), locale).toBe(native('liveActivity.queuePartial', locale, 25));
      for (const [ts, key] of [['reviewStep', 'liveActivity.reviewStep'], ['openReview', 'liveActivity.openReview'],
        ['openIssue', 'liveActivity.openIssue'], ['heroWorkflow', 'liveActivity.hero.workflow'], ['heroReview', 'liveActivity.hero.review'],
        ['heroTriage', 'liveActivity.hero.triage'], ['heroExecutionRun', 'liveActivity.hero.executionRun'],
        ['outcomeAllowedOnce', 'liveActivity.allowedOnce'], ['outcomeAlwaysAllowed', 'liveActivity.alwaysAllowed'],
        ['outcomeDenied', 'liveActivity.denied']] as const) {
        expect(items[ts], `${locale} ${ts}`).toBe(native(key, locale));
      }
    }
  });
});
