import * as React from 'react';
import renderer, { act } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';

import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { useVoiceSessionStore } = await import('./voiceSessionStore');
const { useVoiceProviderRuntimeDemand } = await import('./useVoiceProviderRuntimeDemand');

describe('W29-D Pass 3 Voice runtime & demand subscription cost contracts', () => {
  it('causes zero idle re-renders of useVoiceProviderRuntimeDemand consumers when voiceSettingsV1.providerId changes', async () => {
    const initialSettings = storage.getState().settings;
    const initialSession = useVoiceSessionStore.getState();
    useVoiceSessionStore.setState({ adapterId: null, status: 'disconnected', canStop: false });

    let renderCount = 0;
    let latestDemand: ReadonlySet<string> | null = null;
    function DemandConsumer(): null {
      renderCount += 1;
      latestDemand = useVoiceProviderRuntimeDemand();
      return null;
    }

    let tree: renderer.ReactTestRenderer | null = null;
    try {
      await act(async () => {
        tree = renderer.create(<DemandConsumer />);
      });
      expect(renderCount).toBe(1);
      const idleDemandRef = latestDemand;
      expect([...idleDemandRef!]).toEqual([]);

      // 5 settings providerId mutations while Voice is idle -> 0 re-renders & stable EMPTY_DEMAND ref.
      for (const providerId of ['test.voice/a', 'test.voice/b', 'test.voice/c', null, 'test.voice/d']) {
        await act(async () => {
          storage.setState((state) => ({
            settings: {
              ...state.settings,
              voiceSettingsV1: { ...state.settings.voiceSettingsV1, providerId },
            },
          }));
        });
      }
      expect(renderCount).toBe(1);
      expect(latestDemand).toBe(idleDemandRef);

      // Real control: once an attempt is live and stoppable, selecting a handoff provider immediately flows through.
      await act(async () => {
        useVoiceSessionStore.setState({ adapterId: 'test.voice/active', status: 'connected', canStop: true });
      });
      expect([...latestDemand!]).toEqual(['test.voice/active', 'test.voice/d']);

      await act(async () => {
        storage.setState((state) => ({
          settings: {
            ...state.settings,
            voiceSettingsV1: { ...state.settings.voiceSettingsV1, providerId: 'test.voice/next' },
          },
        }));
      });
      expect([...latestDemand!]).toEqual(['test.voice/active', 'test.voice/next']);
    } finally {
      act(() => { tree?.unmount(); });
      storage.setState({ settings: initialSettings });
      useVoiceSessionStore.setState(initialSession);
    }
  });
});
