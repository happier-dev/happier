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
