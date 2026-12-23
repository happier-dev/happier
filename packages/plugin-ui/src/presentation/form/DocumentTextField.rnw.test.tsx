import { describe, expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { HappierTextField } from './Fields.js';

const theme = createSurfaceContext().theme;

function emptyBodyMinHeight(minLines?: number): number {
  const view = mountThroughReactNativeWeb(
    <HappierTextField
      appearance="document"
      documentRole="body"
      multiline
      label="Comment"
      value=""
      onChangeText={() => {}}
      theme={theme}
      {...(minLines === undefined ? {} : { minLines })}
    />,
  );
  try {
    const area = view.container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Comment"]',
    );
    if (!area) throw new Error('Expected the document field');
    return Number.parseFloat(getComputedStyle(area).minHeight);
  } finally {
    view.unmount();
  }
}

describe('a document body written in place', () => {
  it('opens one line tall when it is a comment box (minLines 1), and keeps room for a few lines otherwise', () => {
    const oneLine = emptyBodyMinHeight(1);
    const body = emptyBodyMinHeight();
    expect(oneLine).toBeGreaterThan(0);
    expect(body).toBeCloseTo(oneLine * 3, 0);
  });
});

function fieldDirection(value: string): string | null {
  const view = mountThroughReactNativeWeb(
    <HappierTextField appearance="field" multiline label="Notes" value={value} onChangeText={() => {}} theme={theme} />,
  );
  try {
    return view.container.querySelector('textarea[aria-label="Notes"]')?.getAttribute('dir') ?? null;
  } finally {
    view.unmount();
  }
}

describe('long text in a several-line field', () => {
  it('names its direction, which a browser otherwise works out again for every drawn line', () => {
    expect(fieldDirection('A short note')).toBe('auto');
    expect(fieldDirection('12 — ' + 'A long note. '.repeat(20_000))).toBe('ltr');
    expect(fieldDirection('12 — ' + 'הערה ארוכה. '.repeat(20_000))).toBe('rtl');
    expect(fieldDirection('12 — ' + 'ملاحظة طويلة. '.repeat(20_000))).toBe('rtl');
    // A left-to-right line that quotes Hebrew still reads left to right.
    expect(fieldDirection('A note about שלום. '.repeat(20_000))).toBe('ltr');
    // Lines that run both ways each keep the direction the browser finds.
    expect(fieldDirection('A long note.\nהערה ארוכה.\n'.repeat(20_000))).toBe('auto');
  });
});
