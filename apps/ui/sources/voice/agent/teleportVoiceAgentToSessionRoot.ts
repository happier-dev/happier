import { storage } from '@/sync/domains/state/storage';
import { voiceAgentSessions } from '@/voice/agent/voiceAgentSessions';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { getVoiceAgentSessionTeleportAvailability } from '@/voice/agent/getVoiceAgentSessionTeleportAvailability';
import { voiceSessionBindingManager } from '@/voice/binding/voiceConversationBindingRuntime';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';

export type VoiceTeleportResult =
  | Readonly<{ ok: true }>
  | Readonly<{
    ok: false;
    code: 'VOICE_TELEPORT_DISABLED' | 'VOICE_TELEPORT_BLOCKED_BY_HOME' | 'VOICE_TELEPORT_UNAVAILABLE';
  }>;

export async function teleportVoiceAgentToSessionRoot(params: Readonly<{ sessionId: string; serverId?: string | null }>): Promise<VoiceTeleportResult> {
  const target = normalizeSessionAddress(params.serverId ?? getActiveServerSnapshot().serverId, params.sessionId);
  if (!target) return { ok: false, code: 'VOICE_TELEPORT_UNAVAILABLE' };

  const availability = getVoiceAgentSessionTeleportAvailability({ voice: storage.getState().settings.voice, sessionId: target.sessionId });
  if (!availability.ok) return availability;

  try {
    const binding = await voiceSessionBindingManager.ensureBound({
      adapterId: 'local_conversation',
      controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
      requestedTargetSessionId: target.sessionId,
      requestedTargetServerId: target.serverId,
      continueAtRequestedRoot: true,
    });
    if (!binding) return { ok: false, code: 'VOICE_TELEPORT_UNAVAILABLE' };
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'session_unavailable') {
      return { ok: false, code: 'VOICE_TELEPORT_UNAVAILABLE' };
    }
    throw error;
  }
  await voiceAgentSessions.stop(VOICE_AGENT_GLOBAL_SESSION_ID).catch(() => {});
  return { ok: true };
}
