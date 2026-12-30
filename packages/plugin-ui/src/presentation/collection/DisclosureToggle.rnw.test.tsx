import { act, useState } from 'react';
import { describe, expect, it } from 'vitest';

import { HappierUiEnvironmentProvider, projectHappierUiEnvironment } from '../../environment/index.public.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContextFixture } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { HappierDisclosureToggle } from './DisclosureToggle.js';

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <HappierDisclosureToggle
        testID="output-toggle"
        label="Review output"
        open={open}
        onPress={() => setOpen((value) => !value)}
        caret={<i data-testid="caret" data-expanded={String(open)} />}
        renderLabel={(label) => <span data-testid="label">{label}</span>}
        focusColor="rgb(1, 2, 3)"
      />
      {open ? (
        <span data-testid="body">npm ERR! missing script: dev</span>
      ) : null}
    </>
  );
}

describe('HappierDisclosureToggle', () => {
  it('is one button named by its label that reports and flips its open state, by pointer and by keyboard', async () => {
    const mount = mountThroughReactNativeWeb(<Harness />);
    const body = () => mount.container.querySelector('[data-testid="body"]');
    try {
      const toggle = mount.container.querySelector<HTMLElement>(
        '[data-testid="output-toggle"]',
      )!;
      expect(toggle.getAttribute('role')).toBe('button');
      expect(toggle.getAttribute('aria-label')).toBe('Review output');
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      // The caret and the label are drawn by the toggle itself, caret first.
      const caret = toggle.querySelector('[data-testid="caret"]');
      const label = toggle.querySelector('[data-testid="label"]');
      expect(caret).not.toBeNull();
      expect(label?.textContent).toBe('Review output');
      expect(
        caret!.compareDocumentPosition(label!) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(body()).toBeNull();

      await act(async () => {
        toggle.click();
      });
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(
        toggle
          .querySelector('[data-testid="caret"]')
          ?.getAttribute('data-expanded'),
      ).toBe('true');
      expect(body()).not.toBeNull();

      // A keyboard reaches it and Enter activates it (a browser turns a native button's Enter into the click
      // jsdom does not synthesize).
      await act(async () => {
        toggle.focus();
      });
      expect(document.activeElement).toBe(toggle);
      await act(async () => {
        toggle.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            bubbles: true,
            cancelable: true,
          }),
        );
        toggle.dispatchEvent(
          new KeyboardEvent('keyup', {
            key: 'Enter',
            code: 'Enter',
            bubbles: true,
            cancelable: true,
          }),
        );
        toggle.dispatchEvent(
          new MouseEvent('click', { bubbles: true, cancelable: true }),
        );
      });
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(body()).toBeNull();
    } finally {
      mount.unmount();
    }
  });
  it('reads as a body line with what it holds after it, quiet, when it sits among fields (f-d1 "More build settings")', () => {
    const view = mountThroughReactNativeWeb(
      <HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(createSurfaceContextFixture())}>
        <HappierDisclosureToggle testID="more" label="More build settings" summary="app folder, framework · as found"
          size="body" open={false} onPress={() => undefined} caret={<i />} />
      </HappierUiEnvironmentProvider>,
    );
    try {
      const words = (text: string) => Array.from(view.container.querySelectorAll<HTMLElement>('div, span'))
        .find((node) => node.textContent === text && node.children.length === 0)!;
      expect(words('More build settings').style.fontSize).toBe('13px');
      expect(words('app folder, framework · as found').style.fontSize).toBe('12px');
      expect(getComputedStyle(words('app folder, framework · as found')).color)
        .not.toBe(getComputedStyle(words('More build settings')).color);
      expect(view.container.querySelector('[data-testid="more"]')!.getAttribute('aria-label')).toBe('More build settings');
    } finally {
      view.unmount();
    }
  });
  it('names a form\'s own options in the text ink and semibold before their quiet summary (experiment start)', () => {
    const view = mountThroughReactNativeWeb(
      <HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(createSurfaceContextFixture())}>
        <HappierDisclosureToggle label="Quiet" size="body" open={false} onPress={() => undefined} caret={<i />} />
        <HappierDisclosureToggle label="Options" size="body" labelEmphasis="strong" open={false} onPress={() => undefined} caret={<i />} />
      </HappierUiEnvironmentProvider>,
    );
    try {
      const words = (text: string) => Array.from(view.container.querySelectorAll<HTMLElement>('div, span'))
        .find((node) => node.textContent === text && node.children.length === 0)!;
      expect(getComputedStyle(words('Options')).fontWeight).toBe('600');
      expect(getComputedStyle(words('Options')).color).not.toBe(getComputedStyle(words('Quiet')).color);
    } finally {
      view.unmount();
    }
  });
});
