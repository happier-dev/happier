import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { voiceSessionBindingManager } from '@/voice/binding/voiceConversationBindingRuntime';
import type { VoiceSessionBinding } from '@/voice/binding/voiceConversationBindingTypes';
import { getVoiceAdapterRegistry } from '@/voice/session/voiceAdapterRegistry';
import { acquireVoiceProviderRuntimeDemand } from '@/voice/session/voiceProviderRuntimeDemand';
import { requestVoiceSessionRuntime } from '@/voice/session/voiceSessionLifecycleControllerStore';

export async function ensureVoiceQaRuntimeMounted(providerId: string, timeoutMs = 10_000): Promise<void> {
  const normalizedProviderId = providerId.trim();
  if (!normalizedProviderId || getVoiceAdapterRegistry().get(normalizedProviderId)) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(0, timeoutMs));
  const demand = acquireVoiceProviderRuntimeDemand(normalizedProviderId, controller.signal);
  const request = requestVoiceSessionRuntime(normalizedProviderId, controller.signal);
  try {
    await request.ready;
  } finally {
    clearTimeout(timer);
    request.dispose();
    demand.release();
  }
}

export async function ensureDefaultLocalVoiceQaBinding(params: Readonly<{
  controlSessionId: string;
  requestedTargetSessionAddress?: SessionAddress | null;
}>): Promise<VoiceSessionBinding | null> {
  await ensureVoiceQaRuntimeMounted('local_conversation');
  return await voiceSessionBindingManager.ensureBound({
    adapterId: 'local_conversation',
    controlSessionId: params.controlSessionId,
    requestedTargetSessionId: params.requestedTargetSessionAddress?.sessionId ?? null,
    requestedTargetServerId: params.requestedTargetSessionAddress?.serverId ?? null,
  });
}
