import { pendingRequestOccurrenceFacts, pendingRequestOccurrenceKey } from '@happier-dev/session-core/pending';
import { t } from '@/text';
import { SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { buildAgentRequestSemanticSummary } from '@happier-dev/protocol/activity/agentRequestSummary';
import { resolveAgentIdForPermissionUi } from '@/agents/catalog/resolve';
import { randomUUID } from '@/platform/randomUUID';
import { areSessionAddressesEqual, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { storage } from '@/sync/domains/state/storage';
import { subscribeRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { readStoredSessionMessagesForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { listPendingSessionRequests, type SessionPendingRequest } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { mayVoiceApproveBySpokenConsent, readLocalVoiceSpokenDecisionLedger, resolveVoiceSpokenDecisionRequestKey } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { resolveSessionPermissionBehavior } from '@/sync/ops/sessionPermissionAnswers';
import { buildSessionPermissionChoiceActionAnswer, getSessionPermissionChoiceKind, resolveSessionPermissionChoices, resolveSessionPermissionChoiceShortLabels, selectSessionPermissionChoiceForDecision, type SessionPermissionChoice } from '@/sync/ops/sessionPermissionChoices';
import { resolveSpokenPermissionDecision } from '@/sync/domains/permissions/resolveSpokenPermissionDecision';
import { resolveVoiceContextSessionFromState } from '@/voice/context/resolveVoiceContextSession';
import { getVoiceContextFormatterPrefs } from '@/voice/context/voiceContextPrefs';
import { formatUserActionRequest, summarizeAgentRequestForVoiceHuman } from '@/voice/context/contextFormatters';
import { redactVoicePathLikeString } from '@/voice/shared/redactVoicePathLikeData';
import { resolveVoiceSessionLabel } from '@/voice/context/resolveVoiceSessionLabel';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { readNativeVoiceRequestAddresses, voiceConversationBindingResolver } from '@/voice/binding/VoiceConversationBindingResolver';
import { voiceSessionBindingStore } from '@/voice/binding/voiceConversationBindingStore';
import { VOICE_CONFIG } from '@/voice/runtime/voiceConfig';
import type { VoiceAgentHandle } from '@/voice/agent/types';

type NativePermissionDecision = 'approved' | 'denied' | 'abort';
type SettledPermission = Readonly<{ ok: true; decision: NativePermissionDecision; acknowledgement?: string }>;

export type NativeVoicePermissionInput = Readonly<{
  canAccept(): boolean;
  recognizesAnswer(text: string): boolean;
  readQuestionContext(): string | undefined;
  beginTurn(): void;
  waitForPendingReadout(): Promise<boolean>;
  resumeReadout(): Promise<boolean>;
  interruptReadout(): Promise<void> | null;
  captureResponse(speechTurnSeq?: number): ((text: string) => Promise<boolean>) | null;
  waitForResponseSettlement(): Promise<NativePermissionDecision | null>;
  dispose(): void;
}>;

type NativePermissionPrompt = { address: SessionAddress; request: SessionPendingRequest; ready: boolean; needsReadout: boolean };

/** Present bound Session requests through Local playback. Permissions also own direct spoken input. */
export function createNativeVoicePermissionInput(params: Readonly<{
  controlSessionId: string;
  signal: AbortSignal;
  readVoiceAgentHandle: () => VoiceAgentHandle | undefined;
  isConversationTurnPending: () => boolean;
  readOut: (text: string, listen: boolean, isCurrent: () => boolean, onStarted: () => void, onTextOnly: () => void, onCompleted: () => void, waitForQuiet?: true) => Promise<void>;
  commitTranscript: (text: string, localId: string) => Promise<void>;
  onResponding: () => void;
  onResponseSettled: (result: SettledPermission | Readonly<{ ok: false; error: unknown }>) => Promise<void>;
}>): NativeVoicePermissionInput {
  const ledger = readLocalVoiceSpokenDecisionLedger(params)!;
  const execute = createFrontDoorActionExecute(undefined, {
    admittedVoiceBinding: {
      readInvocation: () => params.readVoiceAgentHandle()?.actionInvocation,
      sessionAddress: async () => voiceConversationBindingResolver.resolveByControlSessionId({
        controlSessionId: params.controlSessionId,
      })?.targetSessionAddress ?? null,
    },
  });
  const readCanApproveRequests = () => mayVoiceApproveBySpokenConsent(
    storage.getState().settings.voice.canApproveRequests,
    params.readVoiceAgentHandle()?.actionInvocation?.authority,
  );
  let disposed = false;
  let prompt: NativePermissionPrompt | null = null;
  let promptAtTurnStart: NativePermissionPrompt | null = null;
  let reading: Promise<void> | null = null;
  let responseSettlement: Promise<NativePermissionDecision | null> = Promise.resolve(null);
  const answeredRequests = new Set<string>();
  const accountIdFor = (address: SessionAddress) => {
    const scope = params.readVoiceAgentHandle()?.accountLifetime.scope;
    return scope && areServerProfileIdentifiersEquivalent(scope.serverId, address.serverId) ? scope.accountId : undefined;
  };
  const requestKey = (address: SessionAddress, request: SessionPendingRequest) =>
    pendingRequestOccurrenceKey({ ...address, accountId: accountIdFor(address), requestId: request.id, ...pendingRequestOccurrenceFacts(request) });
  const readAddresses = () => readNativeVoiceRequestAddresses(params.controlSessionId);
  let addresses = readAddresses();
  const readPrefs = (address: SessionAddress) => getVoiceContextFormatterPrefs({
    settings: storage.getState().settings, sessionAddress: address, sessionId: address.sessionId, isCurrentAttemptTarget: true,
  });
  const readQuestionKey = ({ address, request }: NativePermissionPrompt) => resolveVoiceSpokenDecisionRequestKey(
    SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, { sessionId: address.sessionId, requestId: request.id, ...pendingRequestOccurrenceFacts(request) },
    { serverId: address.serverId, accountId: accountIdFor(address) },
  );
  const resolveChoices = ({ address, request }: NativePermissionPrompt) => {
    const input = {
      toolName: request.tool, toolInput: request.arguments, source: request.source,
      nativeChoices: request.nativeChoices, nativeChoiceAvailability: request.nativeChoiceAvailability,
      suggestions: request.permissionSuggestions, mcpTool: request.mcpTool,
    };
    if (request.nativeChoices !== undefined) return resolveSessionPermissionChoices(input);
    const session = resolveVoiceContextSessionFromState(address, storage.getState());
    const metadata = session ? readSessionOwnerMetadataView(session) : null;
    const scope = params.readVoiceAgentHandle()?.accountLifetime.scope;
    const accountScope = scope && areServerProfileIdentifiersEquivalent(scope.serverId, address.serverId) ? scope : null;
    const permissionBehavior = resolveSessionPermissionBehavior({
      agentId: resolveAgentIdForPermissionUi({ metadata, flavor: metadata?.flavor, toolName: request.tool }),
      metadata, accountScope,
    });
    // Retained MCP catalog grants use a separate Account write owned by the card.
    // Only the native Action can apply a producer-offered catalog follow-up here.
    return resolveSessionPermissionChoices({ ...input, permissionBehavior });
  };
  const interpretAnswer = (text: string, choices: readonly SessionPermissionChoice[]) => {
    const shortLabels = resolveSessionPermissionChoiceShortLabels(choices);
    return resolveSpokenPermissionDecision(text, { yes: t('common.yes'), no: t('common.no'),
      choices: choices.flatMap(choice => {
        const short = shortLabels.get(choice.id);
        return short && short !== choice.label ? [choice, { id: choice.id, label: short }] : [choice];
      }),
    });
  };
  const acknowledgeScope = (choice: SessionPermissionChoice, address: SessionAddress): string | undefined => {
    if (choice.scope !== 'session' && choice.scope !== 'localPersistent') return undefined;
    const prefs = getVoiceContextFormatterPrefs({ settings: storage.getState().settings, sessionAddress: address,
      sessionId: address.sessionId, isCurrentAttemptTarget: true });
    const scope = t(choice.scope === 'session' ? 'voice.readiness.permissionAllowedForSession' : 'voice.readiness.permissionSavedForFuture');
    // Like the question itself, the confirmation names what was approved whatever the argument-sharing choice.
    if (!prefs.voiceSharePermissionRequests || !prefs.voiceShareToolNames) return scope;
    const speak = (text: string) => prefs.voiceShareFilePaths ? text : redactVoicePathLikeString(text);
    const consequence = choice.scope === 'session' && choice.rulePreview ? scope : `${scope} ${speak(choice.label)}.`;
    return choice.rulePreview ? `${consequence} ${t('voice.readiness.permissionRule')} ${speak(choice.rulePreview)}` : consequence;
  };
  const question = () => t('voice.readiness.permissionQuestion', { approve: t('common.yes'), deny: t('common.no') });
  const readPrompt = (selected: NativePermissionPrompt, text: string, listen: boolean): Promise<void> => {
    selected.ready = false;
    selected.needsReadout = true;
    const permission = selected.request.kind === 'permission';
    const key = permission ? requestKey(selected.address, selected.request) : readQuestionKey(selected);
    const played = listen && key ? ledger.reserveReadout(key) : null;
    const presentation = params.readOut(text, listen,
      () => !disposed && !params.signal.aborted && prompt === selected,
      () => { played?.(); selected.ready = listen; if (!permission) selected.needsReadout = false; },
      () => { if (!permission) played?.(); selected.needsReadout = false; },
      () => { selected.needsReadout = false; },
      permission ? undefined : true,
    ).finally(() => {
      if (reading !== presentation) return;
      reading = null;
      if (!disposed) observe();
    });
    // Only permission readout may replace a reply or take over rearming.
    if (permission) reading = presentation;
    return presentation;
  };
  const presentPrompt = async (selected: NativePermissionPrompt): Promise<void> => {
    const prefs = readPrefs(selected.address);
    const request = selected.request;
    const summary = summarizeAgentRequestForVoiceHuman(request.kind, request.id, request.tool, request.arguments, prefs,
      resolveVoiceSessionLabel(selected.address, prefs, { fallbackLabel: '' }), { nativeChoices: request.nativeChoices });
    await readPrompt(selected, request.kind === 'permission'
      ? `${summary} ${readCanApproveRequests() ? question() : t('voice.readiness.permissionTapRequired')}`
      : summary, true);
  };
  const observe = (): void => {
    if (disposed || params.signal.aborted) return;
    const state = storage.getState();
    const requests = addresses.flatMap(address => {
      const session = resolveVoiceContextSessionFromState(address, state);
      return session ? listPendingSessionRequests(session, readStoredSessionMessagesForAddress(state, address))
        .filter(request => request.kind === 'permission'
          ? !answeredRequests.has(requestKey(address, request))
          : !VOICE_CONFIG.DISABLE_PERMISSION_REQUESTS
            && buildAgentRequestSemanticSummary({ kind: request.kind, toolName: request.tool, toolInput: request.arguments }).questions.length > 0)
        .map(request => ({ address, request })) : [];
    });
    const currentPrompt = prompt;
    const permission = requests.find(({ request }) => request.kind === 'permission');
    const entry = permission ?? requests[0];
    if (currentPrompt && entry && requestKey(entry.address, entry.request) === requestKey(currentPrompt.address, currentPrompt.request)) return;
    prompt = null;
    if (reading) return;
    if (!entry) return;
    const { address, request } = entry;
    const prefs = getVoiceContextFormatterPrefs({ settings: state.settings, sessionAddress: address,
      sessionId: address.sessionId, isCurrentAttemptTarget: true });
    if (!prefs.voiceSharePermissionRequests) return;
    const selected = prompt = { address, request, ready: false, needsReadout: true };
    fireAndForget(presentPrompt(selected),
      { tag: 'voice.nativePermission.readOut' });
  };
  const subscribeRequests = () => subscribeRegisteredStorageState(observe, {
    sessions: addresses.map(address => address.sessionId),
    sessionMessages: addresses.map(address => address.sessionId),
  });
  let unsubscribeRequests = subscribeRequests();
  const unsubscribeBinding = voiceSessionBindingStore.subscribe(() => {
    const next = readAddresses();
    if (next.length === addresses.length && next.every((address, index) => areSessionAddressesEqual(address, addresses[index]))) return;
    addresses = next;
    unsubscribeRequests?.();
    unsubscribeRequests = subscribeRequests();
    observe();
  });
  const dispose = () => {
    disposed = true;
    prompt = null;
    unsubscribeRequests?.();
    unsubscribeBinding();
    params.signal.removeEventListener('abort', dispose);
  };
  params.signal.addEventListener('abort', dispose, { once: true });
  observe();
  return {
    canAccept: () => !disposed && !params.signal.aborted && prompt?.request.kind === 'permission' && prompt.ready,
    recognizesAnswer: text => Boolean(prompt?.request.kind === 'permission' && prompt.ready && interpretAnswer(text, resolveChoices(prompt))),
    readQuestionContext() {
      if (disposed || params.signal.aborted || prompt?.request.kind !== 'user_action') return;
      const { address, request } = prompt;
      const prefs = readPrefs(address);
      if (!prefs.voiceSharePermissionRequests) return;
      return formatUserActionRequest(address, request.id, request.tool, request.arguments, prefs, 'answer_current_turn');
    },
    beginTurn: () => {
      responseSettlement = Promise.resolve(null);
      promptAtTurnStart = prompt;
      if (prompt) prompt.ready = false;
    },
    async waitForPendingReadout() {
      if (disposed || params.signal.aborted || prompt?.request.kind !== 'permission') return false;
      // A request from an earlier turn must not replace this turn's reply.
      if (prompt === promptAtTurnStart && !reading && !prompt.needsReadout) return false;
      // The request itself is the spoken acknowledgement. Keep its original
      // synthesis/playback and listening rearm ahead of the model's final reply.
      await reading;
      return prompt?.request.kind === 'permission';
    },
    interruptReadout() {
      if (!reading || prompt?.request.kind !== 'permission' || !prompt.needsReadout) return null;
      prompt.ready = false;
      ledger.reserveReadout(requestKey(prompt.address, prompt.request), true);
      return reading;
    },
    async resumeReadout() {
      if (disposed || params.signal.aborted) return false;
      if (reading) {
        await reading;
        // The caller rearms after a text-only prompt or a prompt retired by a UI answer.
        return prompt?.request.kind === 'permission' && (prompt.ready || prompt.needsReadout);
      }
      if (prompt?.request.kind !== 'permission' || !prompt.needsReadout) return false;
      const prefs = getVoiceContextFormatterPrefs({ settings: storage.getState().settings, sessionAddress: prompt.address,
        sessionId: prompt.address.sessionId, isCurrentAttemptTarget: true });
      if (!prefs.voiceSharePermissionRequests) return false;
      // A genuine playback interruption can still leave the request unheard.
      // Re-present it at the turn's existing settlement.
      await presentPrompt(prompt);
      return prompt?.request.kind === 'permission' && (prompt.ready || prompt.needsReadout);
    },
    captureResponse(speechTurnSeq) {
      const selected = prompt;
      if (disposed || params.signal.aborted || selected?.request.kind !== 'permission' || !selected.ready) return null;
      const key = requestKey(selected.address, selected.request);
      if (!ledger.consumeDecision(key, 'person', speechTurnSeq ?? ledger.beginPersonTurn())) return null;
      selected.ready = false;
      return async (text: string): Promise<boolean> => {
        let settled: SettledPermission;
        try {
          if (disposed || params.signal.aborted || prompt !== selected) return true;
          const request = selected.request;
          const choices = resolveChoices(selected);
          const decision = interpretAnswer(text, choices);
          if (text.trim() && !decision && !params.isConversationTurnPending()) {
            // Conversation has moved on; a later bare Yes must not answer this request.
            return false;
          }
          if (text.trim()) await params.commitTranscript(text, randomUUID());
          if (disposed || params.signal.aborted || prompt !== selected) return true;
          const canApproveRequests = readCanApproveRequests();
          if (!canApproveRequests || !decision) {
            await readPrompt(selected,
              canApproveRequests ? question() : t('voice.readiness.permissionTapRequired'), true);
            return true;
          }
          const choice = selectSessionPermissionChoiceForDecision(choices, decision);
          const plainDecision = decision === 'approved' || decision === 'denied' ? decision : null;
          const response = choice ? buildSessionPermissionChoiceActionAnswer(choice)
            : request.nativeChoices === undefined && plainDecision ? { decision: plainDecision } : null;
          if (!response) {
            await readPrompt(selected, plainDecision ? t('voice.readiness.permissionTapRequired')
              : `${t('voice.readiness.permissionChoiceUnavailable')} ${question()}`, true);
            return true;
          }
          const kind = choice && getSessionPermissionChoiceKind(choice);
          const appliedDecision = kind === 'stop' ? 'abort' : kind === 'deny' || decision === 'denied' ? 'denied' : 'approved';
          params.onResponding();
          // This is the person's answer to the request just read aloud.
          const responding = execute.confirmed('session.permission.respond', {
            sessionId: selected.address.sessionId, requestId: selected.request.id,
            ...pendingRequestOccurrenceFacts(selected.request), ...response,
          }, { surface: 'voice', serverId: selected.address.serverId, signal: params.signal,
            expectedAccountId: params.readVoiceAgentHandle()?.accountLifetime.scope.accountId });
          // The native turn can finish before the permission RPC acknowledges.
          // Report the Action's settled decision to the turn lifecycle owner.
          responseSettlement = responding.then(result => result.ok ? appliedDecision : null, () => null);
          requireActionSuccess(await responding);
          // The native acknowledgement retires this input even while sync still
          // projects it as pending. A later Yes belongs to the next read-out ID.
          answeredRequests.add(key);
          if (prompt === selected) prompt = null;
          observe();
          settled = { ok: true, decision: appliedDecision,
            acknowledgement: choice && appliedDecision === 'approved' ? acknowledgeScope(choice, selected.address) : undefined };
        } catch (error) {
          if (!disposed && !params.signal.aborted) await params.onResponseSettled({ ok: false, error });
          return true;
        }
        if (!disposed && !params.signal.aborted) await params.onResponseSettled(settled);
        return true;
      };
    },
    waitForResponseSettlement: () => responseSettlement,
    dispose,
  };
}
