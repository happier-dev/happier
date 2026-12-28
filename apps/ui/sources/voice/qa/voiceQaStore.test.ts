import { afterEach, describe, expect, it } from 'vitest';

import {
  getAppliedActiveServerSnapshot,
  isAppliedActiveServerRuntimeAvailable,
  publishAppliedActiveServerSnapshot,
  publishAppliedActiveServerRuntimeAvailability,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { storage } from '@/sync/domains/state/storage';

import { resetVoiceQaStoreForTests, useVoiceQaStore } from './voiceQaStore';

describe('voiceQaStore', () => {
  it('empties the QA store when the profile owner signs out or changes Account', () => {
    const previousSnapshot = getAppliedActiveServerSnapshot();
    const previousAvailability = isAppliedActiveServerRuntimeAvailable();
    const serverId = 'qa-home';
    try {
      publishAppliedActiveServerSnapshot({ serverId, serverUrl: 'https://qa.example.test', generation: 1 });
      storage.getState().activateProfileScope({ serverId, accountId: 'account-a' });
      useVoiceQaStore.getState().begin('local_voice_agent', 'session-a', {
        runtimeSessionId: 'runtime-a',
        targetSessionAddress: { serverId, sessionId: 'session-a' },
      });
      useVoiceQaStore.getState().appendUser('Account A prompt');
      expect(useVoiceQaStore.getState().entries.map(entry => entry.text)).toEqual(['Account A prompt']);

      storage.getState().clearProfileScope();
      expect(useVoiceQaStore.getState()).toMatchObject({
        entries: [], status: 'idle', provider: null, sessionId: null, runtimeSessionId: null, targetSessionAddress: null,
      });
      storage.getState().activateProfileScope({ serverId, accountId: 'account-b' });
      useVoiceQaStore.getState().appendUser('Account B prompt');
      expect(useVoiceQaStore.getState().entries.map(entry => entry.text)).toEqual(['Account B prompt']);

      storage.getState().activateProfileScope({ serverId, accountId: 'account-a' });
      expect(useVoiceQaStore.getState().entries).toEqual([]);
    } finally {
      storage.getState().clearProfileScope();
      publishAppliedActiveServerRuntimeAvailability(false);
      publishAppliedActiveServerSnapshot(previousSnapshot, previousAvailability);
    }
  });

  it('retains the selected Home when the same session id is retargeted', () => {
    const first = { serverId: 'home-a', sessionId: 'same' };
    const second = { serverId: 'home-b', sessionId: 'same' };
    useVoiceQaStore.getState().begin('local_voice_agent', '__voice_agent__', { targetSessionAddress: first });
    expect(useVoiceQaStore.getState().targetSessionAddress).toEqual(first);
    useVoiceQaStore.getState().setResolvedSessions({ targetSessionAddress: second, runtimeSessionId: 'runtime' });
    expect(useVoiceQaStore.getState().targetSessionAddress).toEqual(second);
  });
  afterEach(() => {
    resetVoiceQaStoreForTests();
  });

  it('retains only the newest 500 diagnostic entries', () => {
    for (let index = 0; index <= 500; index += 1) {
      useVoiceQaStore.getState().appendSystem(`entry ${index}`);
    }

    const entries = useVoiceQaStore.getState().entries;
    expect(entries).toHaveLength(500);
    expect(entries[0]?.text).toBe('entry 1');
    expect(entries.at(-1)?.text).toBe('entry 500');
  });
});
