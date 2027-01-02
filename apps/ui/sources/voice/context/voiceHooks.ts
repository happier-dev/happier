import {
  formatNewMessages,
  formatFailedTurn,
  formatUserActionRequest,
  formatPermissionRequest,
  formatReadyEvent,
  formatReadyAnswer,
  formatWatchReport,
  formatSessionFull,
  summarizeMessagesForVoiceHuman,
  summarizeAssistantMessagesForVoiceHuman,
  summarizeAgentRequestForVoiceHuman,
} from './contextFormatters';
import type { Message } from "@happier-dev/session-core/messages";
import { matchesPendingRequestOccurrence, pendingRequestOccurrenceFacts, pendingRequestOccurrenceKey } from '@happier-dev/session-core/pending';
import { listPendingSessionRequests } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { resolveVoiceSpokenDecisionRequestKey } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { isFollowDeliveryMutedV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { readSessionReplyTimeoutFailureDetailsV1, SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { readAccountDeliveryMutedScopes } from '@/activity/source/accountDeliveryMutes';
import { captureServerCredentialAccountScopeLifetime, readCurrentServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readSessionInputResultForAction } from '@/sync/api/session/sessionInputResultActions';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { redactVoicePathLikeString } from '@/voice/shared/redactVoicePathLikeData';
import { readExecutionRunIdFromToolPayload } from '@/sync/domains/session/participants/deriveExecutionRunPollingRefreshKey';
import { isAgentThreadTextConversationTurnMeta } from '@happier-dev/protocol/messages/structured/conversationTurnOriginV1';
import { readStoredSessionMessagesForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { storage } from '@/sync/domains/state/storage';
import { readVoicePrivacySettings } from '@/sync/domains/settings/readVoicePrivacySettings';
import { VOICE_CONFIG } from '@/voice/runtime/voiceConfig';
import { recordActiveVoiceSpokenRequestObserved } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { getVoiceContextSinkForSession } from '@/voice/context/getVoiceContextSinkForSession';
import type { VoiceContextSink } from '@/voice/context/VoiceContextSink';
import { resolveEffectiveVoiceTargetState } from '@/voice/context/resolveEffectiveVoiceTargetState';
import { getVoiceContextFormatterPrefs } from '@/voice/context/voiceContextPrefs';
import { useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';
import { readSessionIncludedInVoiceFromState, resolveVoiceSessionUpdatePolicy, type VoiceSessionUpdatePolicy } from '@/voice/runtime/voiceUpdatePolicy';
import { buildAgentRequestSemanticSummary, type AgentRequestKind } from '@happier-dev/protocol/activity/agentRequestSummary';
import { readNativeVoiceRequestAddresses } from '@/voice/binding/VoiceConversationBindingResolver';
import { resolveVoiceContextSessionFromState } from '@/voice/context/resolveVoiceContextSession';
import type { VoiceCurrentUiContext } from '@/voice/tools/currentUiContextToolPort';
import type { HostAuthoredContextClass, VoiceHostAuthoredContextScope, VoiceHostTextNow } from '@/voice/session/types';
import { resolveVoiceInitialContext } from '@/voice/context/buildVoiceInitialContext';
import { areSessionAddressesEqual, normalizeSessionAddress, sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { buildVoiceBrief, type VoiceBriefSource } from './buildVoiceBrief';
import { getVoiceSessionLifecycleController } from '@/voice/session/voiceSessionLifecycleControllerStore';
import { getVoiceSessionAttemptId, getVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { resolveVoiceSessionLabel } from '@/voice/context/resolveVoiceSessionLabel';
import { t } from '@/text';
import { registerVoiceAgentRequestHook } from './voiceHooksRegistry';
import { readDeliveredAnswerSessionAddress } from './spokenActionOutcome';

/**
 * Centralized voice assistant hooks for multi-session context updates.
 *
 * These hooks route app events to the active voice context sink (realtime voice session, or local agent).
 */

interface SessionMetadata {
  summary?: { text?: string };
  path?: string;
  machineId?: string;
  [key: string]: any;
}

/** Full session context already disclosed during the current Voice attempt. */
const voiceAttemptShownSessionAddresses = new Set<string>();
const voiceAttemptAnnouncedPermissionRequests = new Set<string>();
/**
 * What a watch of this attempt speaks for: the whole Session, or one of its Runs. The general notices about it only
 * inform Voice. `told` lasts until the Session gets new input: its last answer and Ready often arrive after the end.
 */
type VoiceSessionWatch = { runs: Set<string>; session: boolean; told: boolean };
type ReportedTurnRows = { positions: Set<number>; fallbackMessageId?: string };
type PendingSessionAnswer = { reportedTurns?: Map<string, ReportedTurnRows> };
type OwedSessionAnswer = PendingSessionAnswer & { localId: string; account: ServerAccountScopeLifetime; stopSignal?: AbortSignal };
type AwaitingSessionAnswer = PendingSessionAnswer & { ready: boolean };
type SessionReplies = { awaiting: Set<AwaitingSessionAnswer>; owed: Map<string, OwedSessionAnswer>; answered: boolean; reporting?: Promise<boolean> };
type VoiceSessionState = { watch?: VoiceSessionWatch; replies?: SessionReplies };
const voiceAttemptSessions = new Map<string, VoiceSessionState>();

type VoiceDebugEvent =
  | 'voice_contextual_update'
  | 'voice_session_started'
  | 'voice_session_stopped';

function emitVoiceDebugDiagnostic(
  event: VoiceDebugEvent,
  params: Readonly<{
    sessionId?: string | null;
    payload?: string | null | undefined;
  }>,
) {
  if (!VOICE_CONFIG.ENABLE_DEBUG_LOGGING) return;

  const payload = typeof params.payload === 'string' ? params.payload : '';
  const normalizedSessionId = String(params.sessionId ?? '').trim();

  // Keep diagnostics content-safe so broad console shipping cannot exfiltrate raw voice context.
  // eslint-disable-next-line no-console
  console.debug('[VoiceDebug]', {
    channel: 'voice',
    event,
    sessionId: normalizedSessionId.length > 0 ? normalizedSessionId : null,
    payloadChars: payload.length,
    payloadLines: payload.length > 0 ? payload.split('\n').length : 0,
    hasPayload: payload.length > 0,
  });
}

function normalizeLifecycleAddress(address: SessionAddress): SessionAddress | null {
  return normalizeSessionAddress(address?.serverId, address?.sessionId);
}

async function admitSessionUpdate(address: SessionAddress): Promise<Readonly<{
  sink: VoiceContextSink;
  policy: VoiceSessionUpdatePolicy;
}> | null> {
  const sink = getVoiceContextSinkForSession(address.sessionId);
  if (!sink || !sinkAcceptsHostAuthoredContext(sink, 'session_context')) return null;

  // Session settings and the Account's mute both apply to automatic delivery.
  const targetState = resolveEffectiveVoiceTargetState(address);
  const state = storage.getState();
  const policy = resolveVoiceSessionUpdatePolicy({
    sessionId: address.sessionId,
    sessionAddress: address,
    settings: state.settings,
    includeInVoice: readSessionIncludedInVoiceFromState(state, address),
    isCurrentAttemptTarget: areSessionAddressesEqual(targetState.primaryActionSessionAddress, address),
  });
  if (policy.level === 'none') return null;

  const attemptId = getVoiceSessionAttemptId();
  let lifetime = readCurrentServerCredentialAccountScopeLifetime(address.serverId);
  if (!lifetime) {
    const resolution = await resolveServerCredentialAccountScope(address.serverId);
    if (resolution.kind !== 'bound') return null;
    lifetime = captureServerCredentialAccountScopeLifetime(resolution);
  }
  const scopes = await readAccountDeliveryMutedScopes(lifetime.scope);
  if (!lifetime.isCurrent() || getVoiceSessionAttemptId() !== attemptId || scopes === null
    || isFollowDeliveryMutedV1(scopes, {
      senderSessionId: address.sessionId,
      source: { kind: 'session', sessionId: address.sessionId },
    })) return null;

  return { sink, policy };
}

/**
 * The single authority over ambient disclosure caused by observing this
 * device's UI. The current-UI subscription is the only automatic disclosure
 * path: `off` and `on_demand` withhold it, while `automatic` admits only its
 * bounded navigation projection.
 */
function isAmbientCurrentUiDisclosureEnabled(): boolean {
  return readVoicePrivacySettings(storage.getState().settings).currentUiContextMode === 'automatic';
}

function getVoiceContextPrefs(address: SessionAddress) {
  const settings = storage.getState().settings;
  const targetState = resolveEffectiveVoiceTargetState(address);
  return getVoiceContextFormatterPrefs({
    sessionId: address.sessionId,
    sessionAddress: address,
    settings,
    includeInVoice: readSessionIncludedInVoiceFromState(storage.getState(), address),
    isCurrentAttemptTarget: areSessionAddressesEqual(targetState.primaryActionSessionAddress, address),
  });
}

/** What the person asked for by name follows the Account's switches; update levels govern only unasked reports. */
function getVoiceRequestedPrefs() {
  return getVoiceContextFormatterPrefs({ settings: storage.getState().settings });
}

/**
 * The single host-authored context disclosure decision. A `current_ui_only`
 * sink attaches to an Agent runtime that already owns the conversation's
 * prompt and content, so stored-session context never reaches it through any
 * transport the sink happens to offer.
 */
function sinkAcceptsHostAuthoredContext(
  sink: VoiceContextSink,
  contextClass: HostAuthoredContextClass,
): boolean {
  return !(contextClass === 'session_context' && sink.hostAuthoredContext === 'current_ui_only');
}

/** Delivery consumes the sink admitted by the event's context disclosure decision. */
function reportContextualUpdate(
  sink: VoiceContextSink,
  sessionId: string,
  update: string | null | undefined,
  contextClass: HostAuthoredContextClass,
): boolean {
  emitVoiceDebugDiagnostic('voice_contextual_update', { sessionId, payload: update });
  if (!update) return false;
  sink.sendContextualUpdate(sessionId, update, contextClass);
  return true;
}

/**
 * Automatic UI updates intentionally contain only the provider-composed
 * navigation projection and which Session is open. Mounted entity/detail records and opaque command
 * descriptors remain on-demand tool data, never ambient voice context.
 */
function formatCurrentUiNavigationUpdate(snapshot: VoiceCurrentUiContext): string {
  const navigation = snapshot.navigation;
  const session = snapshot.session;
  // Automatic navigation identifies an open Session by id. Session and Machine
  // titles are available in explicit current-UI reads.
  const hasAutomaticSafeTitle = navigation.title !== undefined
    && navigation.area !== 'plugin'
    && navigation.screen !== 'settings.plugin_page'
    && navigation.area !== 'session'
    && navigation.area !== 'machine';
  return `CURRENT UI CONTEXT\n\n${JSON.stringify({ navigation: {
    area: navigation.area,
    screen: navigation.screen,
    ...(navigation.presentation === undefined ? {} : { presentation: navigation.presentation }),
    // Plugin page labels are useful in an explicit current-UI read, but are
    // plugin-provided text and must not cross the automatic provider channel.
    // The composer preserves external plugin Settings title provenance through
    // this host-owned semantic screen without exposing page identity or text.
    ...(hasAutomaticSafeTitle ? { title: navigation.title } : {}),
  }, ...(session ? { session: { sessionId: session.sessionId } } : {}) })}`;
}

/**
 * An automatic-update projector is deliberately created by the exact Voice
 * attempt owner. It remembers only that attempt's last delivered metadata
 * projection: no module-global registry can make a later attempt inherit a
 * prior attempt's context, and retirement is an ordinary one-shot transition.
 */
export type CurrentUiContextAutomaticUpdateProjector = Readonly<{
  project: (snapshot: VoiceCurrentUiContext | null) => string | null;
  markDelivered: (update: string) => void;
}>;

export function createCurrentUiContextAutomaticUpdateProjector(): CurrentUiContextAutomaticUpdateProjector {
  const unavailableUpdate = 'CURRENT UI CONTEXT\n\n{"navigation":{"state":"unavailable"}}';
  let lastDeliveredProjection: string | null = null;
  return Object.freeze({
    project(snapshot) {
      const nextProjection = snapshot === null
        ? (lastDeliveredProjection === null ? null : unavailableUpdate)
        : formatCurrentUiNavigationUpdate(snapshot);
      return nextProjection === lastDeliveredProjection ? null : nextProjection;
    },
    markDelivered(update) {
      lastDeliveredProjection = update;
    },
  });
}

function reportAnnouncedSessionUpdate(sink: VoiceContextSink, sessionId: string, update: string | null | undefined, admit?: () => boolean) {
  if (!update) return;

  if (sink.announceAssistantText) {
    reportContextualUpdate(sink, sessionId, update, 'session_context');
    return;
  }

  if (admit) sink.sendTextMessage(sessionId, update, undefined, admit);
  else sink.sendTextMessage(sessionId, update);
}

function announceAssistantText(sink: VoiceContextSink, sessionId: string, update: string | null | undefined, isWanted?: () => boolean) {
  if (!update) return;
  sink.announceAssistantText?.(sessionId, update, isWanted);
}

function reportSession(sink: VoiceContextSink, address: SessionAddress, level: VoiceSessionUpdatePolicy['level']) {
  const key = sessionAddressKey(address);
  if (voiceAttemptShownSessionAddresses.has(key)) return;
  if (level !== 'summaries' && level !== 'snippets') return;
  const session = resolveVoiceContextSessionFromState(address, storage.getState());
  if (!session) return;
  const messages = readStoredSessionMessagesForAddress(storage.getState(), address, {
    activeServerId: address.serverId,
  });
  const contextUpdate = formatSessionFull(session, messages, getVoiceContextPrefs(address), address);
  if (reportContextualUpdate(sink, address.sessionId, contextUpdate, 'session_context')) {
    voiceAttemptShownSessionAddresses.add(key);
  }
}

function formatNewMessagesActivity(address: SessionAddress, messages: Message[]): string {
  const count = Array.isArray(messages) ? messages.length : 0;
  const plural = count === 1 ? '' : 's';
  return `New messages in session: ${address.sessionId}\n\n(${count} new message${plural})`;
}

function isPrimaryActionSession(address: SessionAddress): boolean {
  return areSessionAddressesEqual(
    resolveEffectiveVoiceTargetState(address).primaryActionSessionAddress,
    address,
  );
}

function filterMessagesForVoiceUpdate(messages: Message[], policy: VoiceSessionUpdatePolicy): Message[] {
  if (!Array.isArray(messages) || messages.length === 0 || policy.snippetsMaxMessages <= 0) return [];
  const filtered: Message[] = [];
  let alreadyOrdered = true;
  let lastCreatedAt = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (!m || typeof m !== 'object') continue;
    if (!policy.includeUserMessagesInSnippets && m.kind === 'user-text') continue;
    if (m.createdAt < lastCreatedAt) alreadyOrdered = false;
    lastCreatedAt = m.createdAt;
    filtered.push(m);
  }
  if (!alreadyOrdered) filtered.sort((a, b) => a.createdAt - b.createdAt);
  return filtered.length > policy.snippetsMaxMessages
    ? filtered.slice(filtered.length - policy.snippetsMaxMessages)
    : filtered;
}

/** The two ways a Session hears that its Run ended: the result of its own call, or the Run's report. */
function tellsRunEnded(message: Message, runId: string): boolean {
  if (message.kind === 'tool-call') return message.tool.state !== 'running' && readExecutionRunIdFromToolPayload(message.tool) === runId;
  return message.kind === 'agent-event' && message.event.type === 'worker-update'
    && message.event.update.workerKind === 'execution_run' && message.event.update.workerId === runId;
}

/** Whether a watch speaks for the Session's current work, after these new messages. */
function isToldByWatch(address: SessionAddress, messages: readonly Message[], alreadyThere = false): boolean {
  const key = voiceSessionStateKey(address);
  const state = voiceAttemptSessions.get(key);
  if (!state) return false;
  const hasNewInput = !alreadyThere && messages.some(message => message.kind === 'user-text');
  if (state.replies?.answered && hasNewInput) state.replies.answered = false;

  const watch = state.watch;
  if (watch) {
    if (hasNewInput) watch.told = false;
    // The Session answers the end of each watched Run next.
    for (const runId of watch.runs) {
      if (messages.some(message => tellsRunEnded(message, runId))) {
        watch.runs.delete(runId);
        watch.told = true;
      }
    }
  }
  forgetEmptySessionState(key, state);
  return !!(watch?.session || watch?.told);
}

function voiceSessionStateKey(address: SessionAddress): string {
  return sessionAddressKey({ ...address, serverId: resolveServerProfileScopeIdForIdentifier(address.serverId) });
}

function trackSessionState(key: string): VoiceSessionState {
  const state = voiceAttemptSessions.get(key);
  if (state) return state;
  const created: VoiceSessionState = {};
  voiceAttemptSessions.set(key, created);
  return created;
}

function readOrTrackSessionReplies(key: string): SessionReplies {
  return trackSessionState(key).replies ??= { awaiting: new Set(), owed: new Map(), answered: false };
}

function forgetEmptySessionState(key: string, state: VoiceSessionState): void {
  if (state.watch && !state.watch.session && !state.watch.runs.size && !state.watch.told) delete state.watch;
  if (state.replies && !state.replies.awaiting.size && !state.replies.owed.size && !state.replies.answered) delete state.replies;
  if (!state.watch && !state.replies) voiceAttemptSessions.delete(key);
}

function consumeDeliveredSessionAnswer(key: string): boolean {
  const state = voiceAttemptSessions.get(key);
  const replies = state?.replies;
  if (!state || !replies) return false;
  const consumed = replies.answered || replies.awaiting.size > 0;
  replies.answered = false;
  for (const awaiting of replies.awaiting) awaiting.ready = true;
  forgetEmptySessionState(key, state);
  return consumed;
}

async function reportOwedSessionAnswers(address: SessionAddress, key: string, replies: SessionReplies): Promise<boolean> {
  const requested = [...replies.owed.values()];
  let reported = false;
  // Ready and a late timeout can overlap. Let the active batch publish before checking what is still owed.
  while (replies.reporting) {
    reported = await replies.reporting || reported;
    if (!requested.some(owed => replies.owed.get(owed.localId) === owed)) return reported;
  }
  if (!requested.length) return false;
  const reporting = readAndReportOwedSessionAnswers(address, key, replies);
  replies.reporting = reporting;
  try {
    return await reporting || reported;
  } finally {
    delete replies.reporting;
  }
}

async function readAndReportOwedSessionAnswers(address: SessionAddress, key: string, replies: SessionReplies): Promise<boolean> {
  const state = voiceAttemptSessions.get(key);
  if (!state || state.replies !== replies) return true;
  const isCurrentAttempt = () => voiceAttemptSessions.get(key) === state && state.replies === replies;
  const forget = (owed: OwedSessionAnswer) => {
    replies.owed.delete(owed.localId);
    forgetEmptySessionState(key, state);
  };
  const canRead = () => readVoicePrivacySettings(storage.getState().settings).shareRecentMessages;
  type Row = { text: string; messageId?: string };
  type Answer = { owed: OwedSessionAnswer; text: string; finalMessageId?: string; rows: Map<number, Row> };
  const turns = new Map<string | OwedSessionAnswer, Answer[]>();
  let reported = false;
  for (const owed of replies.owed.values()) {
    if (!isCurrentAttempt()) return true;
    if (owed.stopSignal?.aborted) {
      forget(owed);
      reported = true;
      continue;
    }
    if (VOICE_CONFIG.DISABLE_READY_EVENTS || !owed.account.isCurrent() || !canRead()) continue;
    const rows = new Map<number, Row>();
    const result = await readSessionInputResultForAction({
      sessionId: address.sessionId, localId: owed.localId, signal: owed.stopSignal,
      onTurnAnswer: (seq, text, messageId) => { rows.set(seq, { text, messageId }); },
    }, owed.account.scope);
    if (!isCurrentAttempt()) return true;
    if (replies.owed.get(owed.localId) !== owed || !owed.account.isCurrent()) {
      reported = true;
      continue;
    }
    if (owed.stopSignal?.aborted) {
      forget(owed);
      reported = true;
      continue;
    }
    if (!result.ok || !('result' in result)) continue;
    if (result.result.kind === 'pending') {
      const turn = result.turnStartWitnessId ?? result.acceptedTurnId;
      if (turn && owed.reportedTurns) {
        const matching = owed.reportedTurns.get(turn);
        owed.reportedTurns = matching ? new Map([[turn, matching]]) : undefined;
      }
      continue;
    }
    if (result.result.kind !== 'final_text') {
      forget(owed);
      continue;
    }
    const turn = result.turnStartWitnessId ?? result.acceptedTurnId ?? owed;
    const answer = { owed, text: result.result.text, finalMessageId: result.result.messageRef?.messageId, rows };
    const group = turns.get(turn);
    if (group) group.push(answer);
    else turns.set(turn, [answer]);
  }

  for (const [turn, group] of turns) {
    if (!isCurrentAttempt()) return true;
    const current = group.filter(({ owed }) => {
      if (replies.owed.get(owed.localId) !== owed || !owed.account.isCurrent()) {
        reported = true;
        return false;
      }
      if (!owed.stopSignal?.aborted) return true;
      forget(owed);
      reported = true;
      return false;
    });
    const first = current[0];
    if (!first) continue;
    const sink = getVoiceContextSinkForSession(address.sessionId);
    if (!sink || !sinkAcceptsHostAuthoredContext(sink, 'session_context') || !canRead()) continue;
    const turnId = typeof turn === 'string' ? turn : undefined;
    const previous = turnId ? current.map(({ owed }) => owed.reportedTurns?.get(turnId)).find(Boolean) : undefined;
    for (const entry of current) forget(entry.owed);
    const otherSends = turnId ? [...replies.awaiting, ...replies.owed.values()] : [];
    let text = first.text;
    if (previous || current.length > 1 || otherSends.length) {
      const rows = new Map<number, Row>();
      for (const answer of current) {
        for (const [seq, row] of answer.rows) rows.set(seq, row);
      }
      const unread = [...rows].filter(([seq, row]) => !previous?.positions.has(seq)
        && (!previous?.fallbackMessageId || row.messageId !== previous.fallbackMessageId));
      text = unread.sort(([left], [right]) => left - right).map(([, row]) => row.text).join('\n')
        || (previous ? '' : first.text);
      if (turnId && (previous || otherSends.length)) {
        const published = previous ?? { positions: new Set<number>(), fallbackMessageId: unread.length ? undefined : first.finalMessageId };
        for (const [seq] of unread) published.positions.add(seq);
        if (!previous) {
          // Share the positions only with work that already overlaps this answer.
          // The last such send or owed result releases them.
          for (const pending of otherSends) (pending.reportedTurns ??= new Map()).set(turnId, published);
        }
      }
    }
    reported = true;
    if (!text) continue;
    const prefs = getVoiceRequestedPrefs();
    const answer = prefs.voiceShareFilePaths ? text : redactVoicePathLikeString(text);
    const admit = () => current.every(({ owed }) => !owed.stopSignal?.aborted);
    if (sink.announceAssistantText) {
      // This answer comes long after the question, and others may be due too: it says whose it is.
      const name = resolveVoiceSessionLabel(address, prefs, { fallbackLabel: '' });
      sink.announceAssistantText(address.sessionId, name ? `${name}: ${answer}` : answer, admit, { address, localId: first.owed.localId });
    } else reportAnnouncedSessionUpdate(sink, address.sessionId, formatReadyAnswer(address, answer, prefs), admit);
  }
  return reported;
}

function canInterruptForAssistantReply(
  address: SessionAddress,
  policy: VoiceSessionUpdatePolicy,
  shareRecentMessages: boolean,
): boolean {
  if (!shareRecentMessages) return false;
  if (!isPrimaryActionSession(address)) return false;
  if (policy.level !== 'summaries' && policy.level !== 'snippets') return false;
  return true;
}

/** On a closed transcript there is no user input to clear a completed Watch. */
function readTurnEndWatch(key: string, messages?: readonly Message[]): boolean {
  const state = voiceAttemptSessions.get(key);
  const watch = state?.watch;
  if (!watch) return false;
  const toldByWatch = watch.session || watch.told;
  if (watch.told && !watch.session && !watch.runs.size && !messages?.length) {
    watch.told = false;
    forgetEmptySessionState(key, state);
  }
  return toldByWatch;
}

/** Where the end of a turn is said by itself. */
async function admitTurnEnd(address: SessionAddress, isOwed?: () => boolean) {
  if (VOICE_CONFIG.DISABLE_READY_EVENTS) return null;
  const admitted = await admitSessionUpdate(address);
  if (!admitted || isOwed?.() === false) return null;
  const { sink, policy } = admitted;

  reportSession(sink, address, policy.level);
  const speaksReply = canInterruptForAssistantReply(address, policy, readVoicePrivacySettings(storage.getState().settings).shareRecentMessages);
  return sink.announceAssistantText && !speaksReply ? null : { sink, speaksReply };
}

export const voiceHooks = {
  onCurrentUiContextChanged(
    sessionId: string,
    snapshot: VoiceCurrentUiContext | null,
    automaticUpdateProjector: CurrentUiContextAutomaticUpdateProjector,
  ) {
    if (!isAmbientCurrentUiDisclosureEnabled()) return;
    const sink = getVoiceContextSinkForSession(sessionId);
    if (!sink) return;
    const update = automaticUpdateProjector.project(snapshot);
    if (!update) return;
    // Remember it only once a sink took it, so an update composed while no
    // context channel is attached does not suppress the next real transition.
    if (!reportContextualUpdate(sink, sessionId, update, 'current_ui')) return;
    automaticUpdateProjector.markDelivered(update);
  },

  onSessionFocus(addressInput: SessionAddress, _metadata?: SessionMetadata) {
    const address = normalizeLifecycleAddress(addressInput);
    if (!address) return;
    // Focus is a local target signal first: it selects this device's voice
    // target and does not override an explicit active target. That selection
    // never leaves the device, so no disclosure setting governs it.
    useVoiceTargetStore.getState().setLastFocusedSessionAddress(address);

    // The CurrentUiContextProvider observes the same foreground transition
    // and is the sole automatic delivery owner. Do not turn a focus callback
    // into a second path that serializes session summaries, transcripts, paths,
    // or machine identity to a provider.
  },

  async onAgentRequest(addressInput: SessionAddress, requestId: string, requestKind: AgentRequestKind, toolName: string, toolArgs: any, turnId?: string, requestCreatedAt?: number) {
    const address = normalizeLifecycleAddress(addressInput);
    if (!address) return;
    if (VOICE_CONFIG.DISABLE_PERMISSION_REQUESTS) return;
    const sessionId = address.sessionId;
    const snapshot = getVoiceSessionSnapshot();
    if (requestKind === 'user_action' && snapshot.adapterId === 'local_conversation' && snapshot.sessionId
      && readNativeVoiceRequestAddresses(snapshot.sessionId).some(bound => areSessionAddressesEqual(address, bound))
      && buildAgentRequestSemanticSummary({ kind: requestKind, toolName, toolInput: toolArgs }).questions.length > 0) return;
    const admitted = await admitSessionUpdate(address);
    if (!admitted) return;
    const { sink } = admitted;
    if (!readVoicePrivacySettings(storage.getState().settings).sharePermissionRequests) return;

    if (requestKind === 'permission') {
      const announcementKey = pendingRequestOccurrenceKey({ ...address, requestId, turnId, requestCreatedAt });
      if (voiceAttemptAnnouncedPermissionRequests.has(announcementKey)) return;
      voiceAttemptAnnouncedPermissionRequests.add(announcementKey);
    }
    // Only a reply that starts after Voice got the words can have read them out.
    const observe = () => {
      const key = requestKind === 'user_action'
        ? resolveVoiceSpokenDecisionRequestKey(SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, {
          sessionId, requestId, turnId, requestCreatedAt,
        }, address.serverId)
        : `permission:${sessionId}:${requestId}`;
      if (key) recordActiveVoiceSpokenRequestObserved(key);
      return true;
    };
    if (sink.announceAssistantText) observe();
    // An announcement waits for a quiet moment; the person may have answered by then.
    const isStillPending = () => {
      const state = storage.getState();
      const session = resolveVoiceContextSessionFromState(address, state);
      const pending = !session || listPendingSessionRequests(session, readStoredSessionMessagesForAddress(state, address))
        .some(request => matchesPendingRequestOccurrence({ ...address, requestId, turnId, requestCreatedAt },
          { ...address, requestId: request.id, ...pendingRequestOccurrenceFacts(request) }));
      return pending;
    };
    const prefs = getVoiceContextPrefs(address);
    announceAssistantText(
      sink,
      sessionId,
      summarizeAgentRequestForVoiceHuman(requestKind, requestId, toolName, toolArgs, prefs,
        resolveVoiceSessionLabel(address, prefs, { fallbackLabel: '' })),
      isStillPending,
    );
    reportAnnouncedSessionUpdate(
      sink,
      sessionId,
      requestKind === 'user_action'
        ? formatUserActionRequest(address, requestId, toolName, toolArgs, prefs)
        : formatPermissionRequest(address, requestId, toolName, toolArgs, prefs),
      observe,
    );
  },

  /** Explicit Brief gesture; only the established context channel may disclose its projection. */
  onBriefRequested(controlSessionId: string, inbox: VoiceBriefSource, admit?: () => boolean): boolean {
    const snapshot = getVoiceSessionSnapshot();
    if (snapshot.status !== 'connected' || snapshot.sessionId !== controlSessionId) return false;
    const sink = getVoiceContextSinkForSession(controlSessionId);
    if (!sink || !sinkAcceptsHostAuthoredContext(sink, 'session_context')) return false;
    // Re-project at the explicit gesture, so a privacy change since rendering
    // cannot disclose a stale, previously authorized Brief context.
    const brief = buildVoiceBrief({ inbox, settings: storage.getState().settings });
    // The explicit request owns the visible user turn; its privacy-projected
    // snapshot is provider context, never the person's words or a Follow update.
    const attemptId = getVoiceSessionAttemptId();
    const needsYouScope = inbox.needsYouShelf === undefined ? 'the Account Inbox' : 'the displayed sidebar';
    const text = t('voiceMoments.briefMe');
    sink.sendTextMessage(controlSessionId, () => ({ text, continuesPersonTurn: false }), `INBOX BRIEF\n\n${brief.context}\n\nBrief me on needs-you work from ${needsYouScope}, then known Inbox failures and ready work, regardless of the bound Session. Answer directly from this snapshot without discovery or more reads. counts.needs_you is the total for ${needsYouScope}. A null count means that scope is unavailable. When naming an item, explain its supplied reason or request when present. Grouped entries use the Session labels shown in the app, within the sharing policy. For each category, remaining is the exact number not represented in those groups: use the plain remainder phrase "and N more". Do not describe those items as unnamed or invent titles, requests or reasons. Failure and ready counts cover the known projected Inbox entries. Use the supplied totals even when individual details are unavailable. Lead with the known outcome, in the words of a colleague: what waits for the person, what failed, what is ready. Never speak of a sidebar, count, scope, snapshot, projection or coverage. When incomplete is true, add in a few plain words that there may be more in the Inbox. Do not claim caught up unless caughtUp is true. Follow the approval guidance in this Brief.`,
      () => getVoiceSessionAttemptId() === attemptId && admit?.() !== false);
    return true;
  },

  /** Follow each Run's effect on its Session's general notices independently. */
  onSessionWatch(address: SessionAddress, runId: string | undefined, state: 'watching' | 'told' | null): void {
    const key = voiceSessionStateKey(address);
    const sessionState = state === null ? voiceAttemptSessions.get(key) : trackSessionState(key);
    if (!sessionState || (state === null && !sessionState.watch)) return;
    const watch = sessionState.watch ??= { runs: new Set(), session: false, told: false };
    if (runId === undefined) watch.session = state === 'watching';
    else if (state === 'watching') watch.runs.add(runId);
    else watch.runs.delete(runId);
    if (state === 'told') watch.told = true;
    forgetEmptySessionState(key, sessionState);
  },

  trackSessionMessageSend(address: SessionAddress, account: ServerAccountScopeLifetime, stopSignal?: AbortSignal) {
    const attemptId = getVoiceSessionAttemptId();
    return (result: unknown) => {
      if (!attemptId || attemptId !== getVoiceSessionAttemptId() || !account.isCurrent()) return;
      const admission = readSessionReplyTimeoutFailureDetailsV1(result)?.admission ?? SessionMessageSendResultV1Schema.safeParse(result).data;
      if (admission?.status !== 'accepted') return;
      const replies = readOrTrackSessionReplies(voiceSessionStateKey(address));
      let reportedTurns: OwedSessionAnswer['reportedTurns'];
      for (const awaiting of replies.awaiting) {
        for (const [turn, rows] of awaiting.reportedTurns ?? []) (reportedTurns ??= new Map()).set(turn, rows);
      }
      replies.owed.set(admission.localId, { localId: admission.localId, account, stopSignal, reportedTurns });
    };
  },

  onSessionReplyAwaited(address: SessionAddress): (result: unknown) => void {
    const key = voiceSessionStateKey(address);
    const replies = readOrTrackSessionReplies(key);
    const awaiting: AwaitingSessionAnswer = { ready: false };
    replies.awaiting.add(awaiting);
    return result => {
      const state = voiceAttemptSessions.get(key);
      if (state?.replies !== replies || !replies.awaiting.delete(awaiting)) return;
      const delivered = readDeliveredAnswerSessionAddress(result);
      const hasAnswer = delivered?.sessionId === address.sessionId
        && areServerProfileIdentifiersEquivalent(delivered.serverId, address.serverId);
      if (hasAnswer && !awaiting.ready) replies.answered = true;
      if (awaiting.ready && replies.owed.size) fireAndForget(reportOwedSessionAnswers(address, key, replies),
        { tag: 'voice.owedSessionAnswer', logError: false });
      forgetEmptySessionState(key, state);
    };
  },

  onSessionAnswerDelivered(address: SessionAddress): void {
    const replies = readOrTrackSessionReplies(voiceSessionStateKey(address));
    if (!replies.awaiting.size) replies.answered = true;
  },

  /** Whether the Session is in the middle of a turn, as its Home last said. */
  isSessionWorking(address: SessionAddress): boolean {
    return resolveVoiceContextSessionFromState(address, storage.getState())?.latestTurnStatus === 'in_progress';
  },

  /** The Session's name as far as the person shares names with Voice. */
  readSessionName(address: SessionAddress, disclosure: 'update' | 'requested' = 'update'): string {
    const prefs = disclosure === 'requested' ? getVoiceRequestedPrefs() : getVoiceContextPrefs(address);
    return resolveVoiceSessionLabel(address, prefs, { fallbackLabel: t('voicePresence.sessionWatch.unnamed') });
  },

  /**
   * Says what a watch in this call found, or how a request that waited for the person's tap ended; false when Voice
   * can't, so the screen announces it instead. A request is told to the model, which asked for it and may go on; its
   * words are written when they go out.
   */
  onWatchReport(message: string | VoiceHostTextNow, isWanted: () => boolean, continuing?: boolean): boolean {
    const snapshot = getVoiceSessionSnapshot();
    if (snapshot.status !== 'connected' || !snapshot.sessionId) return false;
    const sink = getVoiceContextSinkForSession(snapshot.sessionId);
    if (!sink || !sinkAcceptsHostAuthoredContext(sink, 'session_context')) return false;
    if (typeof message === 'function') sink.sendTextMessage(snapshot.sessionId, message, undefined, isWanted);
    else if (sink.announceAssistantText) sink.announceAssistantText(snapshot.sessionId, message, isWanted);
    else sink.sendTextMessage(snapshot.sessionId, formatWatchReport(message, continuing), undefined, isWanted);
    return true;
  },

  /** `alreadyThere`: what a Session held when it opened. Voice gets it as context and announces none of it. */
  async onMessages(addressInput: SessionAddress, messages: Message[], { alreadyThere = false }: Readonly<{ alreadyThere?: boolean }> = {}) {
    const address = normalizeLifecycleAddress(addressInput);
    if (!address) return;
    // This is the incumbent newly-applied sync channel, not a transcript scan.
    // Local microphone retirement is lifecycle, independent of provider disclosure toggles.
    getVoiceSessionLifecycleController()?.observeSyncedConversationMessages(address, messages);
    // Voice writes into the attached Session too. Its own transcript is not a
    // coding update: republishing it here asks the provider to answer itself.
    messages = messages.filter(message => isAgentThreadTextConversationTurnMeta('meta' in message ? message.meta : undefined));
    if (messages.length === 0) return;
    const sessionId = address.sessionId;
    const toldByWatch = isToldByWatch(address, messages, alreadyThere);
    if (VOICE_CONFIG.DISABLE_MESSAGES) return;
    const admitted = await admitSessionUpdate(address);
    if (!admitted) return;
    const { sink, policy } = admitted;
    const level = policy.level;

    // Assistant text is spoken at one point: the Ready observation. A reply in the
    // middle of a turn is context. Tool-result announcements keep their immediate path.
    if (sink.announceAssistantText) {
      messages = messages.filter(message => message.kind !== 'agent-text');
      if (messages.length === 0) return;
    }

    // "shareRecentMessages" gates transcript/snippet sharing; activity updates remain allowed.
    const shareRecentMessages = readVoicePrivacySettings(storage.getState().settings).shareRecentMessages;

    if (level === 'activity') {
      reportContextualUpdate(sink, sessionId, formatNewMessagesActivity(address, messages), 'session_context');
      return;
    }

    reportSession(sink, address, level);
    if (canInterruptForAssistantReply(address, policy, shareRecentMessages)) {
      const filtered = filterMessagesForVoiceUpdate(messages, policy);
      const summary = summarizeMessagesForVoiceHuman(filtered, getVoiceContextPrefs(address));
      if (summary) {
        const update = formatNewMessages(address, filtered, getVoiceContextPrefs(address), resolveVoiceContextSessionFromState(address, storage.getState())?.ownerAccountId);
        if (alreadyThere || toldByWatch || filtered.some(message => message.kind === 'agent-text')) {
          reportContextualUpdate(sink, sessionId, update, 'session_context');
          return;
        }
        announceAssistantText(sink, sessionId, summary);
        reportAnnouncedSessionUpdate(sink, sessionId, update);
        return;
      }
    }

    if (level === 'summaries') {
      reportContextualUpdate(sink, sessionId, formatNewMessagesActivity(address, messages), 'session_context');
      return;
    }

    if (!shareRecentMessages) {
      reportContextualUpdate(sink, sessionId, formatNewMessagesActivity(address, messages), 'session_context');
      return;
    }

    const filtered = filterMessagesForVoiceUpdate(messages, policy);

    if (filtered.length === 0) {
      reportContextualUpdate(sink, sessionId, formatNewMessagesActivity(address, messages), 'session_context');
      return;
    }

    reportContextualUpdate(sink, sessionId, formatNewMessages(address, filtered, getVoiceContextPrefs(address),
      resolveVoiceContextSessionFromState(address, storage.getState())?.ownerAccountId), 'session_context');
  },

  /**
   * Composes the host-authored startup context for a beginning Voice attempt.
   * A `current_ui_only` provider attaches to an Agent session whose runtime
   * already owns the authoritative startup prompt, so this contributes no
   * bootstrap item there; the attempt-scoped seen state is still reset because
   * that is ordinary attempt lifecycle, not context disclosure.
   */
  onVoiceStarted(sessionId: string, scope: VoiceHostAuthoredContextScope): string {
    emitVoiceDebugDiagnostic('voice_session_started', { sessionId });
    voiceAttemptShownSessionAddresses.clear();
    voiceAttemptAnnouncedPermissionRequests.clear();
    voiceAttemptSessions.clear();
    const resolution = resolveVoiceInitialContext(sessionId, { scope });
    if (resolution.kind === 'session') {
      voiceAttemptShownSessionAddresses.add(sessionAddressKey(resolution.sessionAddress));
    }
    return resolution.initialContext;
  },

  async onReady(addressInput: SessionAddress, messages?: Message[]) {
    const address = normalizeLifecycleAddress(addressInput);
    if (!address) return;
    const sessionId = address.sessionId;
    const key = voiceSessionStateKey(address);
    // Ready can queue while the tool is still waiting for the answer.
    const admit = () => !consumeDeliveredSessionAnswer(key);
    let reported = !admit();
    const toldByWatch = readTurnEndWatch(key, messages);
    const replies = voiceAttemptSessions.get(key)?.replies;
    if (replies?.owed.size && await reportOwedSessionAnswers(address, key, replies)) reported = true;
    if (reported || toldByWatch) return;
    const admitted = await admitTurnEnd(address, admit);
    if (!admitted) return;
    const { sink, speaksReply } = admitted;
    const storedMessages = readStoredSessionMessagesForAddress(storage.getState(), address, {
      activeServerId: address.serverId,
    });
    const recentMessages = [...storedMessages, ...(messages ?? [])];
    const formatterPrefs = getVoiceContextPrefs(address);
    if (sink.announceAssistantText) {
      // Ready may carry only its event, with the completed response already
      // materialized by an earlier Messages batch. Speak that known response;
      // never ask the target to execute a confirmation check.
      const completion = summarizeAssistantMessagesForVoiceHuman(recentMessages, formatterPrefs);
      announceAssistantText(sink, sessionId, completion);
      return;
    }
    reportAnnouncedSessionUpdate(sink, sessionId, formatReadyEvent(address, recentMessages, {
      ...formatterPrefs,
      // The Session the person works with may speak its reply from Summaries on; any other keeps its update level.
      voiceShareRecentMessages: speaksReply || formatterPrefs.voiceShareRecentMessages,
    }), admit);
  },

  /** A failed turn sends no Ready. It is said where a finished one would be. */
  async onTurnFailed(addressInput: SessionAddress, cause: string | null) {
    const address = normalizeLifecycleAddress(addressInput);
    if (!address) return;
    const key = voiceSessionStateKey(address);
    consumeDeliveredSessionAnswer(key);
    if (readTurnEndWatch(key)) return;
    const sink = (await admitTurnEnd(address))?.sink;
    if (!sink) return;
    const message = t('voicePresence.sessionWatch.failed', { name: voiceHooks.readSessionName(address) });
    announceAssistantText(sink, address.sessionId, message);
    reportAnnouncedSessionUpdate(sink, address.sessionId, formatFailedTurn(message, cause));
  },

  onVoiceStopped() {
    emitVoiceDebugDiagnostic('voice_session_stopped', {});
    voiceAttemptShownSessionAddresses.clear();
    voiceAttemptAnnouncedPermissionRequests.clear();
    voiceAttemptSessions.clear();
    useVoiceTargetStore.getState().setVoiceLiveContextSessionAddresses([]);
  },
};

registerVoiceAgentRequestHook((addressInput, requestId, requestKind, toolName, toolArgs, turnId, requestCreatedAt) => {
  fireAndForget(voiceHooks.onAgentRequest(addressInput, requestId, requestKind, toolName, toolArgs, turnId, requestCreatedAt),
    { tag: 'Voice.foregroundAgentRequest' });
});
