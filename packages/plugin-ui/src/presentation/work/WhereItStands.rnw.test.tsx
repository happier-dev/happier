import type * as React from 'react';
import { describe, expect, it } from 'vitest';

import { HappierUiEnvironmentProvider } from '../../environment/context.js';
import { projectHappierUiEnvironment } from '../../environment/projectEnvironment.js';
import * as authorBarrel from '../../index.public.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';

const { WhereItStands } = authorBarrel;
type Steps = React.ComponentProps<typeof WhereItStands>['steps'];

function mount(steps: Steps, narrow = false) {
  return mountThroughReactNativeWeb(
    <HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(createSurfaceContext({ translations: {} }))}>
      <WhereItStands steps={steps} narrow={narrow} accessibilityLabel="Where it stands" testID="stands" />
    </HappierUiEnvironmentProvider>,
  );
}
const current = (root: Element) => [...root.querySelectorAll('[aria-current="step"]')].map(step => step.getAttribute('data-testid'));
const direction = (root: Element) => getComputedStyle(root.querySelector('[data-testid="stands"]')!).flexDirection;

describe('WhereItStands', () => {
  it('marks the first open step after one that happened as the next, and none before anything happened', async () => {
    const mounted = mount([
      { key: 'merged', label: 'Merge', detail: 'into main', state: 'open' },
      { key: 'closed', label: 'Close the issue', detail: '#47', state: 'open' },
    ]);
    try {
      expect(current(mounted.container)).toEqual([]);
      await mounted.render(
        <HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(createSurfaceContext({ translations: {} }))}>
          <WhereItStands accessibilityLabel="Where it stands" testID="stands" steps={[
            { key: 'merged', label: 'Merged', detail: 'by you, 14:07', state: 'done' },
            { key: 'closed', label: 'Close the issue', detail: '#47', state: 'open' },
          ]} />
        </HappierUiEnvironmentProvider>,
      );
      expect(current(mounted.container)).toEqual(['stands.closed']);
      expect(mounted.container.textContent).toContain('by you, 14:07');
    } finally { mounted.unmount(); }
  });

  it('gives a busy step the place of the next one', () => {
    const mounted = mount([
      { key: 'merged', label: 'Merged', state: 'done' },
      { key: 'deployed', label: 'Deploying', state: 'busy' },
      { key: 'closed', label: 'Close the issue', state: 'open' },
    ]);
    try { expect(current(mounted.container)).toEqual(['stands.deployed']); } finally { mounted.unmount(); }
  });

  it('stands steps below each other on a phone only when they need the room', () => {
    const short: Steps = [{ key: 'merged', label: 'Merged', state: 'done' }, { key: 'closed', label: 'Close the issue', state: 'open' }];
    const noted: Steps = [{ ...short[0]!, note: 'Taken back in #61' }, short[1]!];
    for (const [steps, narrow, expected] of [[short, true, 'row'], [noted, true, 'column'], [noted, false, 'row']] as const) {
      const mounted = mount(steps, narrow);
      try { expect(direction(mounted.container)).toBe(expected); } finally { mounted.unmount(); }
    }
  });

  it('draws nothing without steps', () => {
    const mounted = mount([]);
    try { expect(mounted.container.textContent).toBe(''); expect(mounted.container.querySelector('[role="list"]')).toBeNull(); } finally { mounted.unmount(); }
  });
});
