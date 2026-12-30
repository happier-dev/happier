import { act } from 'react';
import { describe, expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { ContentPreview } from './ContentPreview.js';
import { PluginUiProvider } from './PluginUiProvider.js';
import { Text } from './Text.js';

describe('ContentPreview', () => {
  it.each([1, 1.5])('counts reading lines and opens the full preview at text scale %s', (textScale) => {
    const context = createSurfaceContext({ textScale });
    const preview = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <ContentPreview testID="description" lines={9} showMoreLabel="Read more" showLessLabel="Show less">
          <Text variant="reading" value="The description continues below the preview." />
        </ContentPreview>
      </PluginUiProvider>,
    );
    try {
      const body = preview.container.querySelector<HTMLElement>('[data-testid="description"]')!;
      const clip = body.parentElement!;
      const lineHeight = Number.parseFloat(body.firstElementChild!.getAttribute('style')!.match(/line-height:\s*([\d.]+)/)![1]!);
      const layout = Reflect.get(body, '__reactLayoutHandler') as (event: unknown) => void;
      const measure = (lines: number) => act(() => layout({ nativeEvent: { layout: { x: 0, y: 0, width: 320, height: lines * lineHeight } } }));
      measure(10);
      expect(preview.container.querySelector('[aria-label="Read more"]')).toBeNull();

      measure(12);
      expect(Number.parseFloat(clip.style.maxHeight) / lineHeight).toBeCloseTo(9);
      const toggle = preview.container.querySelector<HTMLElement>('[aria-label="Read more"]')!;
      act(() => toggle.click());
      expect(clip.style.maxHeight).toBe('');
      expect(preview.container.querySelector('[aria-label="Show less"]')).not.toBeNull();
    } finally { preview.unmount(); }
  });
});
