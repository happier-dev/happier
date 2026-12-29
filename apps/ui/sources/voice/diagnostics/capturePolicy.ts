import type { VoiceSpeechDiagnosticsCaptureContextV1 } from '@happier-dev/protocol/voice/diagnostics';

import { storage } from '@/sync/domains/state/storage';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import { randomUUID } from '@/platform/randomUUID';
import { resolveMachineForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';

import { getVoiceSessionPresentedBinding } from '@/voice/session/voiceSessionStore';

type DiagnosticDirection = 'stt_input' | 'tts_output';

// Per-session opt-outs are intentionally process-local and never enter session
// metadata, account settings, sync, analytics, or provider context.
const disabledSessionIds = new Set<string>();
const authorizationIdsBySession = new Map<string, string>();

/** Recordings and their policy stay on this Account's own Machines, never on one another person shares. */
export function selectVoiceDiagnosticsMachineId(
  state: ReturnType<typeof storage.getState>,
  executionMachineId: string | null,
): string | null {
  return executionMachineId && !resolveMachineForActiveServerFromState(state, executionMachineId)?.isShared
    ? executionMachineId : null;
}

export function resolveVoiceDiagnosticsCaptureAuthorizationId(sessionId: string): string {
  const existing = authorizationIdsBySession.get(sessionId);
  if (existing) return existing;
  const created = randomUUID();
  authorizationIdsBySession.set(sessionId, created);
  return created;
}

export function setVoiceDiagnosticsSessionCaptureAllowed(sessionId: string, allowed: boolean): void {
  if (!sessionId) return;
  if (allowed) disabledSessionIds.delete(sessionId);
  else disabledSessionIds.add(sessionId);
}

export function isVoiceDiagnosticsSessionCaptureAllowed(sessionId: string | null | undefined): boolean {
  return Boolean(sessionId) && !disabledSessionIds.has(sessionId!);
}

export function resolveVoiceDiagnosticsSessionId(sessionId: string | null | undefined): string | null {
  const binding = getVoiceSessionPresentedBinding();
  return binding && binding.controlSessionId === sessionId ? binding.conversationSessionAddress.sessionId : sessionId ?? null;
}

export function resolveVoiceDiagnosticsCaptureContextFromSettings(input: Readonly<{
  settings: unknown;
  sessionId: string | null | undefined;
  direction: DiagnosticDirection;
  durationMs: number | null;
}>): VoiceSpeechDiagnosticsCaptureContextV1 | undefined {
  const sessionId = resolveVoiceDiagnosticsSessionId(input.sessionId);
  if (!isVoiceDiagnosticsSessionCaptureAllowed(sessionId) || !sessionId) return undefined;
  const rawSettings = input.settings && typeof input.settings === 'object'
    ? (input.settings as { voice?: unknown }).voice
    : undefined;
  const diagnostics = voiceSettingsParse(rawSettings).diagnostics;
  if (!diagnostics.enabled || diagnostics.consentVersion !== 1) return undefined;
  if (input.direction === 'stt_input' && !diagnostics.captureSttInput) return undefined;
  if (input.direction === 'tts_output' && !diagnostics.captureTtsOutput) return undefined;
  return {
    sessionId,
    captureAllowed: true,
    durationMs: input.durationMs,
    authorizationId: resolveVoiceDiagnosticsCaptureAuthorizationId(sessionId),
  };
}

export function resolveVoiceDiagnosticsCaptureContext(input: Readonly<{
  machineId: string;
  sessionId: string | null | undefined;
  direction: DiagnosticDirection;
  durationMs: number | null;
}>): VoiceSpeechDiagnosticsCaptureContextV1 | undefined {
  const state = storage.getState();
  if (!selectVoiceDiagnosticsMachineId(state, input.machineId)) return undefined;
  return resolveVoiceDiagnosticsCaptureContextFromSettings({ ...input, settings: state.settings });
}

export function resetVoiceDiagnosticsSessionPolicyForTests(): void {
  disabledSessionIds.clear();
  authorizationIdsBySession.clear();
}
