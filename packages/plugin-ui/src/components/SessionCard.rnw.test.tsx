import { act } from 'react';
import type { PluginUiHostApi, SessionStateV1 } from '@happier-dev/plugin-sdk/ui';
import { describe, expect, it } from 'vitest';

import { mountThroughReactNativeWebAsync } from '../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { PluginUiProvider } from './PluginUiProvider.js';
import { SessionCard } from './SessionCard.js';

const SESSION: SessionStateV1 = {
  sessionId: 'linked', title: 'Review the change', lifecycle: 'active',
  runtime: 'working', operational: 'working', pendingPermissions: [],
  workStatus: { state: 'thinking', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' },
};

describe('SessionCard read facts', () => {
  it('distinguishes a read failure from confirmed absence and follows recovery', async () => {
    let fail = true;
    let invalidate: Parameters<PluginUiHostApi['watchSession']>[1] | undefined;
    const base = createHostApiStub();
    const context = createSurfaceContext();
    const hostApi = createHostApiStub(context, {
      version: () => ({ ...base.version(), methods: ['readSession', 'watchSession'] }),
      readSession: async () => {
        if (fail) throw new Error('Host unavailable');
        return SESSION;
      },
      watchSession: async (_id, listener) => {
        invalidate = listener;
        return { dispose() {} };
      },
    });
    const view = await mountThroughReactNativeWebAsync(
      <PluginUiProvider hostApi={hostApi} context={context}>
        <SessionCard sessionId="linked" onOpen={() => {}} />
      </PluginUiProvider>,
    );
    try {
      expect(view.container.textContent).toContain('Session unavailable');
      expect(view.container.textContent).not.toContain('Session not found');
      fail = false;
      await act(async () => {
        invalidate!({ version: 1, subscriptionId: 'linked', kind: 'invalidated', digest: 'recovered' });
      });
      expect(view.container.textContent).toContain(SESSION.title);
      expect(view.container.textContent).toContain('Working');
      const open = view.container.querySelector(`[aria-label="Open ${SESSION.title}"]`);
      expect(open?.textContent).toBe('Open session');
    } finally { view.unmount(); }
  });

  it.each([
    { supported: true, expected: 'Session not found', offersOpen: false },
    { supported: false, expected: 'Session unavailable', offersOpen: true },
  ])('renders the owner result when read support is $supported', async ({ supported, expected, offersOpen }) => {
    const base = createHostApiStub();
    const context = createSurfaceContext();
    const hostApi = createHostApiStub(context, {
      version: () => ({ ...base.version(), methods: supported ? ['readSession'] : [] }),
      readSession: async () => null,
    });
    const view = await mountThroughReactNativeWebAsync(
      <PluginUiProvider hostApi={hostApi} context={context}>
        <SessionCard sessionId="linked" onOpen={() => {}} onPress={() => {}} />
      </PluginUiProvider>,
    );
    try {
      expect(view.container.textContent).toContain(expected);
      // A Session that is gone or not shared can't be opened: the card says so and offers no press at all.
      expect(view.container.textContent?.includes('isn’t shared with you')).toBe(!offersOpen);
      expect(view.container.querySelectorAll('button, [role="button"]').length > 0).toBe(offersOpen);
    }
    finally { view.unmount(); }
  });
});
