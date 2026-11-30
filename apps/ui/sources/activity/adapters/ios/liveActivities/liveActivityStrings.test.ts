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
