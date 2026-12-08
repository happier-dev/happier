import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { SURFACE_CONTEXT_THEME_FIXTURE } from '@happier-dev/plugin-sdk/testing';

import {
  HappierUiPaletteProvider,
  resolveHappierUiPalette,
} from '../environment/context.js';
import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import {
  createHostApiStub,
  createSurfaceContext,
} from '../surfaceFixture.testSupport.js';
import { ValueChange } from '../index.js';
import { PluginUiProvider } from './PluginUiProvider.js';

function cssColor(value: string): string {
  const probe = document.createElement('span');
  probe.style.color = value;
  return probe.style.color;
}

/** The decoration as the browser resolved it, from inline style or RNW's atomic class. */
function decoration(element: HTMLElement): string {
  const computed = getComputedStyle(element);
  return [
    computed.getPropertyValue('text-decoration-line'),
    computed.getPropertyValue('text-decoration'),
    element.style.textDecorationLine,
    element.style.textDecoration,
  ].join(' ');
}

function leaf(container: HTMLElement, text: string): HTMLElement {
  const node = [...container.querySelectorAll('div, span')].find(
    (element) => element.textContent === text && element.children.length === 0,
  );
  if (!(node instanceof HTMLElement)) throw new Error(`No text node "${text}"`);
  return node;
}

function mount(
  element: ReactElement,
  palette?: Parameters<typeof HappierUiPaletteProvider>[0]['palette'],
) {
  const context = createSurfaceContext();
  return mountThroughReactNativeWeb(
    <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      {palette ? (
        <HappierUiPaletteProvider palette={palette}>
          {element}
        </HappierUiPaletteProvider>
      ) : (
        element
      )}
    </PluginUiProvider>,
  );
}

describe('ValueChange', () => {
  it('draws the old value struck and the new one added, read as one change', () => {
    const palette = {
      ...resolveHappierUiPalette(SURFACE_CONTEXT_THEME_FIXTURE),
      versionControlAdded: '#123456',
      versionControlRemoved: '#654321',
      versionControlAddedFill: 'rgb(1, 2, 3)',
      versionControlRemovedFill: 'rgb(3, 2, 1)',
    };
    const view = mount(
      <ValueChange testID="change" label="status" before="open" after="paid" />,
      palette,
    );
    const root = view.container.querySelector('[data-testid="change"]');
    expect(root?.getAttribute('aria-label')).toBe(
      'status changed from open to paid',
    );
    const before = leaf(view.container, 'open');
    const after = leaf(view.container, 'paid');
    expect(decoration(before)).toContain('line-through');
    expect(decoration(after)).not.toContain('line-through');
    expect(before.style.color || getComputedStyle(before).color).toBe(
      cssColor('#654321'),
    );
    expect(after.style.color || getComputedStyle(after).color).toBe(
      cssColor('#123456'),
    );
    view.unmount();
  });

  it('draws a new value alone, and wraps a long value instead of cutting it', () => {
    const long =
      'Includes 3 add-on seats for the design team (Mara, Jon, Ana) as discussed on the kickoff call';
    const view = mount(
      <ValueChange testID="change" label="memo" after={long} />,
    );
    const root = view.container.querySelector('[data-testid="change"]');
    expect(root?.getAttribute('aria-label')).toBe(`memo set to ${long}`);
    const after = leaf(view.container, long);
    // No line cap: the whole value reads, on as many lines as it needs.
    expect(after.style.webkitLineClamp ?? '').toBe('');
    expect(getComputedStyle(after).textOverflow).not.toBe('ellipsis');
    expect(view.container.textContent).not.toContain('→');
    view.unmount();
  });
});
