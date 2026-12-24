import { act } from 'react';
import { describe, expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import {
  HappierDisclosure,
  type HappierDisclosureMotion,
  type HappierDisclosureMotionDriver,
} from './Disclosure.js';

/** A driver whose height run stays open until the test finishes it, so both moments can be looked at. */
function createHeldDriver() {
  let finish: (() => void) | null = null;
  const motion: HappierDisclosureMotion = {
    setHeight: () => {},
    animateHeight: (_to, _durationMs, onFinished) => { finish = onFinished; },
    setOpacity: () => {},
    animateOpacity: () => {},
    cancel: () => {},
  };
  const driver: HappierDisclosureMotionDriver = {
    useMotion: () => motion,
    Body: ({ children, style, testID }) => {
      const styles = (Array.isArray(style) ? style.flat(4) : [style]).filter(Boolean) as { overflow?: string }[];
      return <div data-testid={testID} data-cuts={String(styles.some((entry) => entry.overflow === 'hidden'))}>{children}</div>;
    },
  };
  return { driver, finish: () => finish?.() };
}

describe('HappierDisclosure', () => {
  it('cuts its body only while it closes, so an open body keeps the focus ring at its edge whole', async () => {
    const held = createHeldDriver();
    const render = (expanded: boolean) => (
      <HappierDisclosure testID="group" expanded={expanded} onExpandedChange={() => {}} reducedMotion={false} motion={held.driver} header={null}>
        <button type="button">Hide series</button>
      </HappierDisclosure>
    );
    const mount = mountThroughReactNativeWeb(render(true));
    const cuts = () => mount.container.querySelector('[data-testid="group:body"]')?.getAttribute('data-cuts');
    try {
      expect(cuts()).toBe('false');
      await mount.render(render(false));
      expect(cuts()).toBe('true');
      await act(async () => { held.finish(); });
      expect(cuts()).toBeUndefined();
    } finally {
      mount.unmount();
    }
  });
});
