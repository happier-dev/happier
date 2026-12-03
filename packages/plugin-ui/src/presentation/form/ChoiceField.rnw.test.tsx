import { describe, expect, it, onTestFinished } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { HappierChoiceField } from './ChoiceField.js';

const theme = createSurfaceContext().theme;

describe('choice field', () => {
  it('leads its closed reading with the chosen value’s glyph (a compact kind select)', () => {
    const view = mountThroughReactNativeWeb(
      <HappierChoiceField
        label="Kind"
        options={[
          { value: 'http', label: 'HTTP' },
          { value: 'tcp', label: 'TCP' },
        ]}
        value="http"
        onChange={() => undefined}
        leading={<span data-testid="kind-glyph" />}
        theme={theme}
        testID="kind"
      />,
    );
    onTestFinished(() => view.unmount());
    const field = view.container.querySelector<HTMLElement>(
      '[data-testid="kind.trigger"]',
    )!;
    expect(field.querySelector('[data-testid="kind-glyph"]')).not.toBeNull();
    expect(field.textContent).toContain('HTTP');
  });
});
