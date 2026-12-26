import { readStoredSessionMessages } from "@happier-dev/session-core/messages";
import { storage } from '@/sync/domains/state/storage';
import { formatSessionFull } from '@/voice/context/contextFormatters';
import { formatVoiceWithheldContentNotice } from '@/voice/context/redactVoiceToolResult';
import { getVoiceContextFormatterPrefs } from '@/voice/context/voiceContextPrefs';
import { readVoicePrivacySettings } from '@/sync/domains/settings/readVoicePrivacySettings';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { normalizeNonEmptyString } from '@/voice/shared/normalizeNonEmptyString';
import type { VoiceHostAuthoredContextScope } from '@/voice/session/types';
import { resolveVoiceContextSessionFromState } from './resolveVoiceContextSession';
import { areSessionAddressesEqual, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { resolveVoiceSessionRef } from '@/voice/tools/actionImpl/sessionReference';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { resolveEffectiveVoiceTargetState } from '@/voice/context/resolveEffectiveVoiceTargetState';
import { readSessionIncludedInVoiceFromState } from '@/voice/runtime/voiceUpdatePolicy';
import { resolveVoiceExecutionMachineSelectionFromState } from '@/voice/settings/executionMachine';
import { getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

export type VoiceInitialContextResolution =
  | Readonly<{
      kind: 'current_ui_only';
      initialContext: '';
    }>
  | Readonly<{
      kind: 'targetless';
      initialContext: string;
    }>
  | Readonly<{
      kind: 'missing_session';
      sessionId: string;
      initialContext: string;
    }>
  | Readonly<{
      kind: 'session';
      sessionId: string;
      sessionAddress: SessionAddress;
      initialContext: string;
    }>;

/** How a call that is bound to no Session learns which one is open, as far as the person shares the screen. */
const OPEN_SESSION_GUIDANCE = {
  automatic: 'The latest CURRENT UI CONTEXT identifies it under session: use that sessionId. If there is none yet, call readCurrentUiContext with {}.',
  on_demand: 'Before you answer or do anything about it, call readCurrentUiContext with {} and use its session.sessionId, every time, because they move around.',
  off: 'You cannot see the screen, so ask which Session they mean.',
} as const;

/**
 * Canonical initial-context resolver for both direct/local Voice startup and
 * realtime attempt startup. It owns session selection and formatting, while
 * callers retain their distinct attempt lifecycle and delivery behavior.
 */
export function resolveVoiceInitialContext(
  sessionId: string,
  options?: Readonly<{
    targetSessionId?: string | null;
    targetSessionAddress?: SessionAddress | null;
    scope?: VoiceHostAuthoredContextScope;
  }>,
): VoiceInitialContextResolution {
  if (options?.scope === 'current_ui_only') {
    return { kind: 'current_ui_only', initialContext: '' };
  }

  const state: any = storage.getState();
  const voiceMachine = resolveVoiceExecutionMachineSelectionFromState(state);
  const executionContext = voiceMachine.kind === 'resolved'
    ? [
        '<voice_execution_target>',
        JSON.stringify({ serverId: getAppliedActiveServerSnapshot().serverId, machineId: voiceMachine.machineId }),
        '</voice_execution_target>',
        'This is the Voice Machine, the one computer Voice itself runs on, and its Home; it is not the list of the person’s computers. Only when the person asks for a new Session, use this object as executionTarget unless the person explicitly chooses another Machine or Home. When asked to use the Voice Machine, do not ask which Machine or server: use this target directly with spawnSession (session.spawn_new).',
        '',
      ].join('\n')
    : '';
  const privacy = readVoicePrivacySettings(state.settings);
  const preface = executionContext + formatVoiceWithheldContentNotice(privacy);
  // The global Voice id names the call itself, never a Session the person works in.
  const requestedSessionId = sessionId === VOICE_AGENT_GLOBAL_SESSION_ID ? null : normalizeNonEmptyString(sessionId);
  const requestedSessionAddress = requestedSessionId
    ? resolveVoiceSessionRef(requestedSessionId, state, {
        activeServerId: getActiveServerSnapshot().serverId,
      })?.address ?? null
    : null;
  const targetSessionAddress = options?.targetSessionAddress
    ?? (normalizeNonEmptyString(options?.targetSessionId)
      ? resolveVoiceSessionRef(options?.targetSessionId, state, {
          activeServerId: getActiveServerSnapshot().serverId,
        })?.address ?? null
      : null);
  const targetSession = targetSessionAddress
    ? resolveVoiceContextSessionFromState(targetSessionAddress, state)
    : null;
  const contextSessionAddress = targetSession ? targetSessionAddress : requestedSessionAddress;
  const contextSessionId = contextSessionAddress?.sessionId ?? requestedSessionId;

  if (!contextSessionId) {
    return {
      kind: 'targetless',
      initialContext:
        preface +
        'VOICE SESSION STARTED\n\n' +
        '<session_context>none</session_context>\n' +
        'This conversation is not bound to a Session. When the person says "this", "it" or "here" without a name, they mean the Session open on their screen. '
        + OPEN_SESSION_GUIDANCE[privacy.currentUiContextMode]
        + ' "Tell it ..." is a message to that Session through sendSessionMessage, never a new Session. If no Session is open there, ask which one they mean; never pick one from a list.',
    };
  }

  const session = targetSession ?? (contextSessionAddress
    ? resolveVoiceContextSessionFromState(contextSessionAddress, state)
    : null);
  if (!session) {
    return {
      kind: 'missing_session',
      sessionId: contextSessionId,
      initialContext:
        preface +
        'VOICE SESSION STARTED\n\n' +
        `<session_id>${contextSessionId}</session_id>\n` +
        '<session_not_found>true</session_not_found>\n' +
        'For actions on an existing Session, use tools to list sessions and select a valid sessionId. Creating a new Session does not require an existing sessionId.',
    };
  }

  const messages = contextSessionAddress && areServerProfileIdentifiersEquivalent(contextSessionAddress.serverId, getActiveServerSnapshot().serverId)
    ? readStoredSessionMessages(state, contextSessionId)
    : [];
  const prefs = getVoiceContextFormatterPrefs({
    settings: state.settings,
    sessionId: contextSessionId,
    sessionAddress: contextSessionAddress,
    includeInVoice: readSessionIncludedInVoiceFromState(state, contextSessionAddress),
    isCurrentAttemptTarget: areSessionAddressesEqual(
      resolveEffectiveVoiceTargetState(contextSessionAddress ?? contextSessionId, options).primaryActionSessionAddress,
      contextSessionAddress,
    ),
  });
  // The Session summary is also its title. Startup leaves titles to explicit lookups.
  const startupPrefs = { ...prefs, voiceShareSessionSummary: false };
  const heading = contextSessionId === requestedSessionId
    ? 'THIS IS AN ACTIVE SESSION:'
    : 'THIS IS THE CURRENT TARGET SESSION:';
  return {
    kind: 'session',
    sessionId: contextSessionId,
    sessionAddress: contextSessionAddress!,
    initialContext: `${preface}${heading}\n\n${formatSessionFull(session, messages, startupPrefs, contextSessionAddress ?? undefined)}`,
  };
}

export function buildVoiceInitialContext(
  sessionId: string,
  options?: Readonly<{
    targetSessionId?: string | null;
    targetSessionAddress?: SessionAddress | null;
  }>,
): string {
  const resolution = resolveVoiceInitialContext(sessionId, {
    targetSessionId: options?.targetSessionId,
    targetSessionAddress: options?.targetSessionAddress,
    scope: 'session_context',
  });
  return resolution.initialContext;
}
