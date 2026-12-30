import { readWorkspacePathSpellingV1 } from '@happier-dev/plugin-sdk/fs';

import { asRecord, normalizeString, readNonBlankOpaqueIdentifier } from './openCodeParsing.js';
import type { OpenCodeToolPart } from './foregroundToolTracker.js';

export type OpenCodeServerRuntimeState = {
  providerSessionId: string | null;
  activeTurnId: string | null;
  turnInFlight: boolean;
  disposed: boolean;
  subscriptionAbort: AbortController | null;
  subscriptionReconnectTimer: ReturnType<typeof setTimeout> | null;
  promptVariant: string | null;
  promptConfig: Readonly<Record<string, unknown>> | null;
  currentTurnObservedMessageIds: Set<string>;
  currentTurnObservedToolCallKeys: Set<string>;
  /** A published call key maps to the native child session ID already written to that call, if available. */
  publishedToolCalls: Map<string, string | undefined>;
  currentTurnPublishedToolResultKeys: Set<string>;
  publishedLaunchAcknowledgementKeys: Set<string>;
  currentTurnProviderUserMessageId: string | null;
  /** The live V2 inbox delivery and assistant step that followed it. */
  currentV2PromptStep: { inboxId: string; assistantMessageId: string | null } | null;
  currentTurnProviderUserMessageIds: Set<string>;
  currentTurnProviderPromptTexts: Set<string>;
  currentTurnPromptSubmittedAtMs: number | null;
  currentTurnPromptAcceptedAtMs: number | null;
  currentTurnTerminalAssistantMessageIds: Set<string>;
  currentTurnOutputLimitReached: boolean;
  currentTurnPublishedAssistantMessageIds: Set<string>;
  emittedAssistantMessageIds: Set<string>;
};

export function createOpenCodeServerRuntimeState(): OpenCodeServerRuntimeState {
  return {
    providerSessionId: null,
    activeTurnId: null,
    turnInFlight: false,
    disposed: false,
    subscriptionAbort: null,
    subscriptionReconnectTimer: null,
    promptVariant: null,
    promptConfig: null,
    currentTurnObservedMessageIds: new Set<string>(),
    currentTurnObservedToolCallKeys: new Set<string>(),
    publishedToolCalls: new Map<string, string | undefined>(),
    currentTurnPublishedToolResultKeys: new Set<string>(),
    publishedLaunchAcknowledgementKeys: new Set<string>(),
    currentTurnProviderUserMessageId: null,
    currentV2PromptStep: null,
    currentTurnProviderUserMessageIds: new Set<string>(),
    currentTurnProviderPromptTexts: new Set<string>(),
    currentTurnPromptSubmittedAtMs: null,
    currentTurnPromptAcceptedAtMs: null,
    currentTurnTerminalAssistantMessageIds: new Set<string>(),
    currentTurnOutputLimitReached: false,
    currentTurnPublishedAssistantMessageIds: new Set<string>(),
    emittedAssistantMessageIds: new Set<string>(),
  };
}

export function readStatusType(status: unknown): string {
  const record = asRecord(status);
  return normalizeString(record?.type);
}

export function claimOpenCodeActiveTurnForTerminalEvent(
  state: OpenCodeServerRuntimeState,
): string | null {
  if (!state.turnInFlight || !state.activeTurnId) return null;
  const turnId = state.activeTurnId;
  state.turnInFlight = false;
  state.activeTurnId = null;
  return turnId;
}

export function readProviderEvent(event: unknown): Readonly<{
  type: string;
  properties: Readonly<Record<string, unknown>>;
  directory: string;
  sessionId: string;
}> {
  const eventRecord = asRecord(event);
  const payload = asRecord(eventRecord?.payload) ?? eventRecord;
  const type = normalizeString(payload?.type);
  const properties = asRecord(payload?.properties) ?? {};
  return { type, properties, directory: readWorkspacePathSpellingV1(eventRecord?.directory) ?? '', sessionId: readEventSessionId(properties, type) };
}

/**
 * The provider session an event is addressed to. OpenCode minted this id and
 * the runtime compares it against the id it holds for its own session, so the
 * reader decides presence and returns the exact bytes.
 */
export function readEventSessionId(properties: Readonly<Record<string, unknown>>, type?: string): string {
  // OpenCode v1.2.17 Session.Info.id is a session id only on Session lifecycle events.
  if (type === 'session.created' || type === 'session.updated' || type === 'session.deleted') {
    const sessionId = readNonBlankOpaqueIdentifier(asRecord(properties.info)?.id);
    if (sessionId) return sessionId;
  }
  return readNonBlankOpaqueIdentifier(properties.sessionID)
    ?? readNonBlankOpaqueIdentifier(asRecord(properties.session)?.id)
    ?? readNonBlankOpaqueIdentifier(asRecord(properties.part)?.sessionID)
    ?? readNonBlankOpaqueIdentifier(asRecord(properties.info)?.sessionID)
    ?? '';
}

export function readOpenCodeToolPart(value: unknown): OpenCodeToolPart | null {
  const record = asRecord(value);
  if (!record || normalizeString(record.type) !== 'tool') return null;
  // `sessionID`, `callID` and `messageID` are ids OpenCode minted and keys the
  // runtime correlates tool lifecycle on; `tool` and `status` are vocabulary.
  const sessionID = readNonBlankOpaqueIdentifier(record.sessionID) ?? '';
  const callID = readNonBlankOpaqueIdentifier(record.callID) ?? '';
  const tool = normalizeString(record.tool);
  const state = asRecord(record.state);
  const status = normalizeString(state?.status);
  if (!sessionID || !callID || !tool || !status) return null;
  const messageID = readNonBlankOpaqueIdentifier(record.messageID) ?? '';
  return {
    sessionID,
    callID,
    tool,
    ...(tool === 'task' || tool === 'subagent' ? { nativeChildLaunch: true as const } : {}),
    ...(messageID ? { messageID } : {}),
    state: {
      status,
      input: state?.input,
      output: state?.output,
      ...(state?.error === undefined ? {} : { error: state.error }),
      title: normalizeString(state?.title) || undefined,
      metadata: state?.metadata,
    },
  };
}

export function readOpenCodeToolCallKey(part: Pick<OpenCodeToolPart, 'sessionID' | 'callID'>): string {
  return `${part.sessionID}:${part.callID}`;
}

export function readOpenCodeNativeChildSessionId(part: OpenCodeToolPart): string | undefined {
  const metadata = asRecord(part.state.metadata);
  return readNonBlankOpaqueIdentifier(metadata?.sessionId) ?? readNonBlankOpaqueIdentifier(metadata?.sessionID) ?? undefined;
}
