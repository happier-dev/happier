import { afterEach, describe, expect, it, vi } from 'vitest';

const ensureBound = vi.hoisted(() => vi.fn(async () => ({
  adapterId: 'local_conversation',
  controlSessionId: '__voice_agent__',
  conversationSessionId: 'carrier-1',
  conversationSessionAddress: { serverId: 'home-1', sessionId: 'carrier-1' },
  transcriptMode: 'native_session' as const,
  targetSessionAddress: { serverId: 'home-1', sessionId: 'target-1' },
  updatedAt: 1,
})));

vi.mock('@/voice/binding/voiceConversationBindingRuntime', () => ({
  voiceSessionBindingManager: { ensureBound },
}));

import { getVoiceAdapterRegistry, registerVoiceAdapters } from '@/voice/session/voiceAdapterRegistry';
import {
  getVoiceProviderSettingsRuntimeDemand,
  subscribeVoiceProviderSettingsRuntimeDemand,
} from '@/voice/session/voiceProviderRuntimeDemand';
import {
  acknowledgeVoiceSessionRuntimeReady,
  resetVoiceSessionLifecycleControllerStoreForTests,
  setVoiceSessionLifecycleController,
} from '@/voice/session/voiceSessionLifecycleControllerStore';
import { ensureDefaultLocalVoiceQaBinding } from './ensureDefaultLocalVoiceQaBinding';

const previousAdapters = getVoiceAdapterRegistry().list();

describe('ensureDefaultLocalVoiceQaBinding', () => {
  afterEach(() => {
    registerVoiceAdapters(previousAdapters);
    resetVoiceSessionLifecycleControllerStoreForTests();
    ensureBound.mockClear();
  });

  it('demands the lazy VoiceSessionRuntime before binding when local_conversation is not yet registered', async () => {
    registerVoiceAdapters([]);
    const observedDemand: string[][] = [];
    const unsubscribe = subscribeVoiceProviderSettingsRuntimeDemand(() => {
      const ids = [...getVoiceProviderSettingsRuntimeDemand()];
      observedDemand.push(ids);
      if (ids.includes('local_conversation')) {
        registerVoiceAdapters([{ id: 'local_conversation' } as never]);
        setVoiceSessionLifecycleController({} as never);
        acknowledgeVoiceSessionRuntimeReady(true);
      }
    });
    try {
      const binding = await ensureDefaultLocalVoiceQaBinding({
        controlSessionId: '__voice_agent__',
        requestedTargetSessionAddress: { serverId: 'home-1', sessionId: 'target-1' },
      });
      expect(binding?.conversationSessionId).toBe('carrier-1');
      expect(observedDemand.some(ids => ids.includes('local_conversation'))).toBe(true);
      expect(getVoiceProviderSettingsRuntimeDemand().size).toBe(0);
      expect(ensureBound).toHaveBeenCalledWith({
        adapterId: 'local_conversation',
        controlSessionId: '__voice_agent__',
        requestedTargetSessionId: 'target-1',
        requestedTargetServerId: 'home-1',
      });
    } finally {
      unsubscribe();
    }
  });
});
