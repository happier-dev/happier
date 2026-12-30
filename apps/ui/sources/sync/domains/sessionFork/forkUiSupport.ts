import type { Machine, Session } from '@/sync/domains/state/storageTypes';
import { isMachineStartedByWaitingInput } from '@/sync/domains/session/input/pendingActivationWakeDecision';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { EXTERNAL_SESSION_HISTORICAL_IMPORT_LOCAL_ID_PREFIX } from '@happier-dev/protocol/sessions/external/historicalImportIdentity';
import { isFirstPromptForkTarget, isSessionReplayEnabled, type SessionForkPoint } from '@happier-dev/protocol/sessions/fork';
import {
  areSameAgentRoutingIdentity,
  evaluateNativeForkEligibility,
  type NativeForkUnavailableReason,
  resolveAgentIdFromSessionMetadata,
} from '@happier-dev/agents';
import type { CurrentProjectedAgentCapabilities } from '@/agents/backendCatalog/currentAgentCapabilities';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';

export type SessionForkSupportSource =
  | Pick<Session, 'metadata' | 'metadataLayoutVersion' | 'ownerMetadataView' | 'serverId' | 'encryptionMode'>
  | (Pick<SessionListRenderableSession, 'metadata' | 'encryptionMode'> & Readonly<{ serverId?: string | null }>);

export type SessionForkNativeUnavailableReason = Exclude<NativeForkUnavailableReason, 'workspace' | 'child_route_changed'> | 'goes_on_from_recap' | 'imported_history';

/**
 * The computer runs this encrypted Session without its person's sign-in, so it can't copy the Agent's own conversation.
 * A copy there goes on from the messages.
 */
export function forksSessionByRecap(input: Readonly<{
  session: Pick<Session, 'encryptionMode'> | null | undefined;
  machine: Pick<Machine, 'access'> | null | undefined;
}>): boolean {
  return input.session?.encryptionMode !== 'plain' && isMachineStartedByWaitingInput(input.machine);
}

/**
 * Which fork routes this exact Session + cutoff can offer.
 *
 * `canForkConversation`/`canForkFromMessage` used to collapse these facts into
 * one boolean with an `||`, which was enough while the UI never had to say *how*
 * it was forking. The strategy modal has to name the routes separately — a
 * Native card may be shown disabled where only Replay is possible. The
 * shared Agents verdict drives the card and the CLI lifecycle handler.
 *
 * `configure` lives here rather than a layer up for the same reason: the entry
 * points' "is there anything to open a modal for?" question and the modal's
 * "which cards are live?" question have to be the same question, or an entry
 * point deletes itself while the modal it would have opened still had a route.
 */
export type SessionForkStrategyAvailability = Readonly<{
  /** Opening the first prompt as a draft carries no previous conversation. */
  firstPrompt?: true;
  /** The Agent can fork this cutoff through its own conversation history. */
  native: boolean;
  /**
   * Happier Replay can seed a child from this cutoff. Its only closable cause
   * is the `sessionReplayEnabled` setting, so the disabled card needs no reason
   * field of its own.
   */
  replay: boolean;
  /** Source-context continuation to New Session, gated by `sessions.agentSwitching`. */
  configure: boolean;
  /** Set exactly when `native` is false and this Session/cutoff is real. */
  nativeUnavailableReason: SessionForkNativeUnavailableReason | null;
}>;

const UNAVAILABLE: SessionForkStrategyAvailability = {
  native: false,
  replay: false,
  configure: false,
  nativeUnavailableReason: null,
};

function isUsableForkPoint(forkPoint: SessionForkPoint): boolean {
  if (forkPoint.type === 'latest') return true;
  return Number.isFinite(forkPoint.upToSeqInclusive) && forkPoint.upToSeqInclusive > 0;
}

export function resolveSessionForkStrategyAvailability(params: Readonly<{
    session: SessionForkSupportSource | null | undefined;
    forkPoint: SessionForkPoint;
    sourceMessageRole?: 'user' | 'agent';
    sourceMessageLocalId?: string | null;
    firstUserSequence?: number;
    replayEnabled: boolean | null | undefined;
    /**
     * The caller's already-resolved `sessions.agentSwitching` decision for THIS
     * Session's server. Required, not optional: the gate is `fail_closed`, so an
     * omitted decision would advertise a route the modal cannot offer.
     */
    agentSwitchingEnabled: boolean;
    /** `forksSessionByRecap` for this Session and its computer. */
    byRecap?: boolean;
    /** Exact V2 declaration for an external Agent; absent/stale data closes that path. */
    currentAgentCapabilities?: CurrentProjectedAgentCapabilities | null;
}>): SessionForkStrategyAvailability {
  const session = params.session ?? null;
  if (!session) return UNAVAILABLE;
  if (!isUsableForkPoint(params.forkPoint)) return UNAVAILABLE;
  if (params.forkPoint.type === 'seq' && isFirstPromptForkTarget(
    params.forkPoint.upToSeqInclusive, params.sourceMessageRole, params.firstUserSequence,
  )) {
    return { ...UNAVAILABLE, firstPrompt: true };
  }

  const other = { replay: isSessionReplayEnabled(params.replayEnabled), configure: params.agentSwitchingEnabled === true };
  if (params.forkPoint.type === 'seq' && params.sourceMessageLocalId?.startsWith(EXTERNAL_SESSION_HISTORICAL_IMPORT_LOCAL_ID_PREFIX)) {
    return { ...other, native: false, nativeUnavailableReason: 'imported_history' };
  }
  if (params.byRecap) return { ...other, native: false, nativeUnavailableReason: 'goes_on_from_recap' };

  const metadata = 'ownerMetadataView' in session
    ? readSessionOwnerMetadataView(session)
    : session.metadata;
  const agentId = resolveAgentIdFromSessionMetadata(metadata);
  const currentAgent = params.currentAgentCapabilities;
  const verdict = evaluateNativeForkEligibility({
    agentId,
    metadata,
    forkPoint: params.forkPoint,
    sessionCapabilities: currentAgent && agentId && areSameAgentRoutingIdentity(currentAgent.agentId, agentId)
      ? currentAgent.capabilities.sessions
      : null,
  });

  return {
    native: verdict.strategy === 'native',
    ...other,
    nativeUnavailableReason: verdict.strategy === 'native' ? null
      : verdict.reason === 'workspace' || verdict.reason === 'child_route_changed' ? 'agent_unsupported'
      : verdict.reason,
  };
}

export function offersAnySessionForkRoute(availability: SessionForkStrategyAvailability): boolean {
  return availability.firstPrompt === true || availability.native || availability.replay || availability.configure;
}

export function canForkConversation(params: {
  session: SessionForkSupportSource | null | undefined;
  replayEnabled: boolean | null | undefined;
  agentSwitchingEnabled: boolean;
  byRecap?: boolean;
  currentAgentCapabilities?: CurrentProjectedAgentCapabilities | null;
}): boolean {
  return offersAnySessionForkRoute(resolveSessionForkStrategyAvailability({
    session: params.session,
    forkPoint: { type: 'latest' },
    byRecap: params.byRecap,
    replayEnabled: params.replayEnabled,
    agentSwitchingEnabled: params.agentSwitchingEnabled,
    currentAgentCapabilities: params.currentAgentCapabilities,
  }));
}

export function canForkFromMessage(params: {
  session: SessionForkSupportSource | null | undefined;
  messageSeq: number | null;
  sourceMessageRole?: 'user' | 'agent';
  sourceMessageLocalId?: string | null;
  firstUserSequence?: number;
  replayEnabled: boolean | null | undefined;
  agentSwitchingEnabled: boolean;
  byRecap?: boolean;
  currentAgentCapabilities?: CurrentProjectedAgentCapabilities | null;
}): boolean {
  const messageSeq = params.messageSeq;
  if (messageSeq == null) return false;
  return offersAnySessionForkRoute(resolveSessionForkStrategyAvailability({
    session: params.session,
    forkPoint: { type: 'seq', upToSeqInclusive: messageSeq },
    sourceMessageRole: params.sourceMessageRole,
    sourceMessageLocalId: params.sourceMessageLocalId,
    firstUserSequence: params.firstUserSequence,
    byRecap: params.byRecap,
    replayEnabled: params.replayEnabled,
    agentSwitchingEnabled: params.agentSwitchingEnabled,
    currentAgentCapabilities: params.currentAgentCapabilities,
  }));
}
