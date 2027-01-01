import { isPluginError, isRecord, PluginError, redactBugReportSensitiveText, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import {
  AGENT_STARTUP_FAILURE_PREVIEWS,
  buildAgentProviderAuthDiagnostic,
  buildAgentProviderLimitDiagnostic,
  createCloudTurnRuntime,
  publishAgentSessionInputCustody,
  describeCloudInputCustodyUnknown,
  readNonBlankOpaqueIdentifier,
  type AgentSessionOpenRequest,
  type AgentSessionRuntime,
  type AgentSessionRuntimeContext,
  type AgentSessionRuntimeEvent,
  type AgentSessionRuntimeFactory,
  type RuntimeDescriptorV1,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { classifyProviderLimitEvidence, parseProviderResetAt, type ConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import type { HttpResponse } from '@happier-dev/plugin-sdk/http';

import { FACTORY_CLOUD_ORIGIN, FACTORY_CLOUD_PURPOSE, readFactoryWorkspace } from '../../connectedAccounts/cloudIdentity.js';

type Target = { kind: 'environment'; environmentId: string } | { kind: 'computer'; computerId: string } | { kind: 'session'; sessionId: string };
type TerminalTurn<Event = Extract<AgentSessionRuntimeEvent, { kind: 'turn-complete' | 'turn-failed' | 'turn-cancelled' }>> =
  Event extends AgentSessionRuntimeEvent ? Omit<Event, 'sequence' | 'sessionId' | 'emittedAtMs'> : never;

function issue(code: string, message: string): PluginDiagnosticData {
  return { code, message, severity: 'error' };
}

function identifier(value: unknown): value is string {
  return readNonBlankOpaqueIdentifier(value) !== null;
}

export const resolveFactoryCloudDescriptor: NonNullable<AgentSessionRuntimeFactory['resolveCloudSourceDescriptor']> = selection => {
  if (selection.kind === 'environment') {
    const environment = selection.selection;
    const savedEnvironmentId = isRecord(environment) && Object.keys(environment).length === 1
      ? environment.savedEnvironmentId : undefined;
    if (!identifier(savedEnvironmentId) || !readFactoryWorkspace(savedEnvironmentId)) return null;
    return { v: 1, agentId: 'droid', agent: { source: 'cloud', savedEnvironmentId } };
  }
  return identifier(selection.providerSessionId)
    ? { v: 1, agentId: 'droid', agent: { source: 'cloud', providerSessionId: selection.providerSessionId } }
    : null;
};

function invalidResponse(): never {
  throw new PluginError({ code: 'factory_cloud_invalid_response', message: 'Factory returned an invalid hosted Session response.' });
}

/** When the account may work again, if Factory refused it because its usage is spent; otherwise undefined. */
function readSpentUsage({ status, headers, body }: HttpResponse) {
  if (status < 400 || status >= 500) return undefined;
  let payload: unknown;
  try { payload = JSON.parse(new TextDecoder().decode(body)); } catch { payload = undefined; }
  if (status !== 402 && classifyProviderLimitEvidence({ ...(isRecord(payload) ? payload : {}), status }).category !== 'usage_limit') return undefined;
  const { resetAtMs, retryAfterMs } = parseProviderResetAt({ body: payload, headers, nowMs: Date.now() });
  return { resetAtMs, retryAfterMs };
}

/** Whether Factory refused the account itself, not this request. */
function readAccountRefusal(error: unknown) {
  if (!isPluginError(error)) return null;
  if (error.code === 'factory_cloud_http_401') return { kind: 'auth_expired' } as const;
  const { spentUsage } = (error.data.details ?? {}) as { spentUsage?: NonNullable<ReturnType<typeof readSpentUsage>> };
  return spentUsage ? { kind: 'usage_limit', ...spentUsage } as const : null;
}

function readMessages(value: unknown) {
  if (!isRecord(value) || !Array.isArray(value.messages) || !isRecord(value.pagination)) return invalidResponse();
  const { hasMore, nextCursor } = value.pagination;
  if (typeof hasMore !== 'boolean' || (hasMore ? !identifier(nextCursor) : nextCursor !== null)) return invalidResponse();
  const messages = value.messages.flatMap((message: unknown) => {
    if (!isRecord(message) || !identifier(message.id) || !Array.isArray(message.content)) return invalidResponse();
    const role = message.role;
    if (role !== 'assistant' && role !== 'user') return [];
    if (typeof message.createdAt !== 'number' || !Number.isFinite(message.createdAt)) return invalidResponse();
    const text = message.content.flatMap((item: unknown) => isRecord(item) && item.type === 'text' && typeof item.text === 'string' ? [item.text] : []).join('\n');
    return [{ id: message.id, role, text, createdAt: message.createdAt }];
  });
  return { messages, nextCursor: typeof nextCursor === 'string' ? nextCursor : null };
}

function readFactoryResults(value: Record<string, unknown>, sessionId: string, turnId?: string) {
  const results: Array<{ id: string; text: string; turnId?: string }> = [];
  if (Array.isArray(value.artifacts)) {
    for (const artifact of value.artifacts) {
      if (!isRecord(artifact) || artifact.kind !== 'pull_request' || !identifier(artifact.id) || !identifier(artifact.url)) continue;
      const url = URL.parse(artifact.url);
      if (url?.protocol !== 'https:' || url.username || url.password) continue;
      results.push({ id: `factory-review:${artifact.id}`, text: `Factory reported a pull request: <${url.href}>`, turnId });
    }
  }
  if (Array.isArray(value.tags) && value.tags.some((tag: unknown) => isRecord(tag) && tag.name === 'mission-v2'
    && isRecord(tag.metadata) && tag.metadata.kind === 'orchestrator' && tag.metadata.missionId === sessionId)) {
    results.push({ id: `factory-workstream:${sessionId}`, text: `Factory workstream: ${sessionId}` });
  }
  return results;
}

export async function openFactoryCloudSession(request: AgentSessionOpenRequest, context: AgentSessionRuntimeContext, descriptor: RuntimeDescriptorV1): Promise<AgentSessionRuntime> {
  const retained = request.kind === 'resume' ? request.providerSessionId : descriptor.agent.providerSessionId;
  const workspace = readFactoryWorkspace(descriptor.agent.savedEnvironmentId);
  if (request.kind === 'fork' || request.sessionDirectoryKind !== 'managed' || (!identifier(retained) && !workspace)) {
    throw new PluginError({ code: 'factory_cloud_invalid_target', message: 'Choose a saved Factory environment or computer.' });
  }
  const cloudTurn = createCloudTurnRuntime(request, context.signal);
  const named = request.connectedAccounts?.find(row => row.purpose === FACTORY_CLOUD_PURPOSE)?.account;
  async function acquireAuthorization(signal: AbortSignal) {
    // The request names no account for a pool, whose current key can change between turns.
    const account = named ?? (await context.services.connectedAccounts.getBinding(FACTORY_CLOUD_PURPOSE, { signal }))?.account;
    if (!account) throw new PluginError({ code: 'connected_account_required',
      message: 'Select a Factory Cloud Connected Account.', effectAttempted: false });
    const key = await context.services.connectedAccounts.materialize(FACTORY_CLOUD_PURPOSE,
      { kind: 'httpHeaders', origin: FACTORY_CLOUD_ORIGIN, headerNames: ['authorization'] },
      { expectedAccount: account, signal });
    const authorization = key.kind === 'httpHeaders' ? key.headers.authorization : undefined;
    if (!authorization) throw new PluginError({ code: 'connected_account_materialization_missing',
      message: 'The selected Factory Cloud key is unavailable.', effectAttempted: false });
    return { authorization, account };
  }
  await acquireAuthorization(context.signal);

  const { emit, stamp, signalFor } = cloudTurn;
  const { explicitTurnCancellationSupported: _, ...runtime } = cloudTurn.runtime;
  const modelSelection = request.configuration?.model;
  const explicitModel = modelSelection?.selectionSource === 'explicit'
    ? readNonBlankOpaqueIdentifier(modelSelection.value)
    : null;
  let sessionId = identifier(retained) ? retained : null;
  /** Factory may answer 404 just after accepting the first turn of a new Session. */
  let mayStillAppear = !retained;
  let computerId: string | null = null;
  // Only non-tail pages are stable. Retain them for a retry of the same host cursor
  // and for turn attribution as a new reply arrives at the tail.
  const messagePages = new Map<string | null, ReturnType<typeof readMessages>>();
  let active: {
    turnId: string; messageId: string; terminalTurn?: TerminalTurn;
    /** Factory was seen working on this turn. Until then an idle status may still be from before it. */
    ran?: boolean;
    stopAccepted?: boolean;
  } | null = null;
  let sending = false;
  /** The account that last reached the Factory Session here. */
  let reachedBy: string | null = null;

  function describeAccountMismatch(error: unknown, account: ConnectedAccountRef | undefined, answerPending: boolean) {
    if (named || sessionId === null) return undefined;
    return cloudTurn.describeCloudTaskAccountMismatch(error, {
      account, reachedBy, vendor: 'Factory', task: 'Factory Session', answerPending,
    });
  }

  async function leaveRefusedAccount(error: unknown, account: ConnectedAccountRef | undefined, signal: AbortSignal, whileReading?: true) {
    const refusal = readAccountRefusal(error);
    const left = !named && account !== undefined && refusal !== null && await cloudTurn.leaveRefusedAccount(context,
      { purpose: FACTORY_CLOUD_PURPOSE, account, refusal, ...(whileReading ? { whileReading } : {}) }, signal);
    return { refusal, left };
  }

  async function call(authorization: string, path: string, signal: AbortSignal,
    payload?: 'interrupt' | { target: Target; prompt: string; model?: string }): Promise<unknown> {
    const body = typeof payload === 'object' ? payload : undefined;
    const response = await context.services.http.request({ url: `${FACTORY_CLOUD_ORIGIN}/api/v0${path}`,
      method: payload ? 'POST' : 'GET', redirect: 'error', headers: {
        authorization, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}),
      }, ...(body ? { body: new TextEncoder().encode(JSON.stringify(body)) } : {}) }, { signal });
    if (response.status !== (body ? 202 : 200)) {
      const spentUsage = readSpentUsage(response);
      let reason: string | undefined;
      if (payload === 'interrupt' && response.status >= 400 && response.status < 500) {
        try {
          const refusal: unknown = JSON.parse(new TextDecoder().decode(response.body));
          if (isRecord(refusal)) {
            const detail = typeof refusal.detail === 'string' ? refusal.detail : refusal.title;
            if (typeof detail === 'string') reason = redactBugReportSensitiveText(detail).trim();
          }
        } catch { /* The vendor may return a response without JSON. */ }
      }
      throw new PluginError({ code: `factory_cloud_http_${response.status}`, message: reason || `Factory returned HTTP ${response.status}.`,
        details: { status: response.status, retryAfter: response.headers['retry-after'] ?? null, ...(spentUsage ? { spentUsage } : {}) } });
    }
    try { return JSON.parse(new TextDecoder().decode(response.body)); }
    catch { return invalidResponse(); }
  }

  async function readHistory(authorization: string, path: string, query: URLSearchParams, after: string | null, signal: AbortSignal) {
    const messages: ReturnType<typeof readMessages>['messages'] = [];
    let cursor = after;
    for (;;) {
      let page = messagePages.get(cursor);
      if (!page) {
        signal.throwIfAborted();
        if (cursor === null) query.delete('cursor');
        else query.set('cursor', cursor);
        page = readMessages(await call(authorization, `${path}/messages?${query}`, signal));
        if (page.nextCursor !== null) {
          if (page.nextCursor === cursor || messagePages.has(page.nextCursor)) return invalidResponse();
          messagePages.set(cursor, page);
        }
      }
      messages.push(...page.messages);
      if (page.nextCursor === null) return { messages, tail: page.messages, nextCursor: cursor };
      cursor = page.nextCursor;
    }
  }

  return {
    runtimeDescriptorV1: descriptor,
    ...runtime,
    // Factory's own polling example: docs.factory.com/droid-exec/execute-api.
    cloudTranscriptReadingIntervalMs: 5_000,
    // Factory documents 100 requests a minute. A tail reading takes up to three.
    cloudTranscriptReadingSpacingMs: 1_800,
    async send(input, options) {
      const signal = signalFor(options?.signal);
      const reject = (diagnostic: PluginDiagnosticData) => cloudTurn.reject(input, diagnostic);
      const refusal = cloudTurn.readTurnRefusal(input, signal,
        issue('provider_request_rejected', 'Factory Cloud accepts ordinary text between turns.'));
      if (refusal) return reject(refusal);
      if (sending || (active && !active.terminalTurn)) return reject(issue('turn_in_progress', 'Check the current turn in Factory before sending another message.'));
      const target: Target | null = sessionId ? { kind: 'session', sessionId } : workspace?.kind === 'environment'
        ? { kind: 'environment', environmentId: workspace.id }
        : workspace ? { kind: 'computer', computerId: workspace.id } : null;
      if (!target) return reject(issue('factory_cloud_invalid_target', 'A Factory target is required.'));
      sending = true;
      let accepted: { sessionId: string; computerId: string; messageId: string };
      let account: ConnectedAccountRef | undefined;
      try {
        const acquired = await acquireAuthorization(signal);
        const { authorization } = acquired;
        account = acquired.account;
        const receipt = await call(authorization, '/droid/execute', signal, {
          target,
          prompt: input.input.text,
          ...(target.kind !== 'session' && explicitModel !== null ? { model: explicitModel } : {}),
        });
        if (!isRecord(receipt) || !identifier(receipt.sessionId) || !identifier(receipt.computerId) || !identifier(receipt.messageId)
          || (sessionId !== null && receipt.sessionId !== sessionId) || (target.kind === 'computer' && receipt.computerId !== target.computerId)) return invalidResponse();
        accepted = { sessionId: receipt.sessionId, computerId: receipt.computerId, messageId: receipt.messageId };
        reachedBy = account.accountId;
      } catch (error) {
        // The acquired account is set before Execute can be called.
        if (account === undefined) {
          return reject(isPluginError(error) ? { ...issue(error.code, error.message), details: error.data.details }
            : issue('credential_unavailable', 'The selected Factory Cloud key is unavailable.'));
        }
        const unsent = cloudTurn.readUnsentPrompt(error);
        if (unsent) return reject(unsent);
        const code = isPluginError(error) ? error.code : null;
        if (isPluginError(error) && error.data.effectAttempted === false) return reject(issue(error.code, error.message));
        if (code && /^factory_cloud_http_(400|401|402|403|404|409|413|422|429|451)$/u.test(code)) {
          const requestRefusal = cloudTurn.readPromptHttpRefusal(error, { paymentRequiredIsUsageLimit: true });
          if (requestRefusal) return reject(requestRefusal);
          const { refusal } = await leaveRefusedAccount(error, account, signal);
          if (refusal?.kind === 'auth_expired') return reject(buildAgentProviderAuthDiagnostic('Factory declined the selected key.'));
          if (refusal) return reject(buildAgentProviderLimitDiagnostic({ ...refusal, limitCategory: 'usage_limit', quotaScope: 'account',
            message: 'Factory declined the turn because this account has used up its allowance.' }));
          const mismatch = describeAccountMismatch(error, account, false);
          if (mismatch) return reject(mismatch);
          const missingTask = target.kind === 'session' ? cloudTurn.readMissingTaskForPrompt(error) : undefined;
          if (missingTask) return reject(missingTask);
          return reject(code.endsWith('_404') && target.kind !== 'session'
            ? issue('cloud_target_not_found', AGENT_STARTUP_FAILURE_PREVIEWS.cloud_target_not_found)
            : issue(code, 'Factory declined the turn.'));
        }
        const diagnostic = describeCloudInputCustodyUnknown(
          issue('input_custody_unknown', 'Factory may have received this turn. Check Factory before retrying.'),
          target.kind === 'session', 'Factory');
        publishAgentSessionInputCustody(input, { kind: 'unknown', diagnostic }, emit);
        return { status: 'admitted' };
      } finally {
        sending = false;
      }
      computerId = accepted.computerId;
      messagePages.clear();
      active = { turnId: input.delivery.turnId, messageId: accepted.messageId };
      if (sessionId === null) {
        sessionId = accepted.sessionId;
        emit({ kind: 'provider-session-id', providerSessionId: sessionId });
      }
      publishAgentSessionInputCustody(input, { kind: 'accepted' }, emit);
      emit({ kind: 'turn-start', turnId: active.turnId, agentTurnId: active.messageId, startedBy: 'host' });
      return { status: 'admitted' };
    },
    async cancel({ turnId, reason }, options) {
      if (reason !== 'user') return { status: 'unsupported' };
      const turn = active;
      if (!turn || turn.terminalTurn || turn.turnId !== turnId || !sessionId) return { status: 'notRunning' };
      mayStillAppear = false;
      const signal = signalFor(options?.signal);
      let account: ConnectedAccountRef | undefined;
      try {
        const { authorization, account: acquiredAccount } = await acquireAuthorization(signal);
        account = acquiredAccount;
        const answer = await call(authorization, `/sessions/${encodeURIComponent(sessionId)}/interrupt`, signal, 'interrupt');
        turn.stopAccepted = true;
        // Otherwise the next reading that finds Factory idle ends the turn.
        if (isRecord(answer) && answer.status === 'idle' && turn === active) {
          active = null;
          emit({ kind: 'turn-cancelled', cause: 'user', turnId });
        }
        return { status: 'requested', turnId, providerStopAccepted: true };
      } catch (error) {
        await leaveRefusedAccount(error, account, signal);
        if (turn !== active || turn.terminalTurn) return { status: 'requested', turnId };
        const diagnostic = isPluginError(error) ? {
          ...issue(error.code, error.message), details: error.details,
        } : issue('outcome_unknown', 'Factory did not confirm the Stop. Open Factory to check this turn.');
        return { status: 'unavailable', diagnostic };
      }
    },
    takeUpCloudTurn({ turnId, agentTurnId, providerStopAccepted }) {
      active = { turnId, messageId: agentTurnId, stopAccepted: providerStopAccepted === true };
      emit({ kind: 'turn-start', turnId, agentTurnId, startedBy: 'provider' });
    },
    async readCloudTranscript({ after, signal: demand }) {
      if (!sessionId) return { status: 'unavailable', diagnostic: issue('factory_cloud_session_unknown', 'Factory has not returned a Session ID.') };
      const signal = signalFor(demand);
      const path = `/sessions/${encodeURIComponent(sessionId)}`;
      const query = new URLSearchParams(computerId ? { computerId } : {});
      const turn = active;
      let account: ConnectedAccountRef | undefined;
      try {
        const acquired = await acquireAuthorization(signal);
        const { authorization } = acquired;
        account = acquired.account;
        const status = await call(authorization, `${path}?${query}`, signal);
        reachedBy = account.accountId;
        if (!isRecord(status) || status.sessionId !== sessionId
          || (status.status !== 'idle' && status.status !== 'pending' && status.status !== 'running')) return invalidResponse();
        if (!computerId && identifier(status.computerId)) {
          computerId = status.computerId;
          query.set('computerId', computerId);
        }
        // A provider terminal can be replayed until the host saves its reply.
        // Keep the accepted prompt's page for attribution until the turn is replaced.
        if (!turn) {
          for (const cursor of messagePages.keys()) {
            if (cursor === after) break;
            messagePages.delete(cursor);
          }
        }
        query.set('limit', '100');
        const pendingMessages = readHistory(authorization, path, query, after, signal);
        // Elicitations exist only for eligible Factory organizations. The Factory page owns answers.
        const pendingElicitations = status.status !== 'idle' || (turn && !turn.terminalTurn)
          ? call(authorization, `${path}/elicitations`, signal).catch(error => {
            if (!isPluginError(error) || !/^factory_cloud_http_(403|404)$/u.test(error.code)) throw error;
            return null;
          })
          : null;
        // History errors take precedence when both reads fail.
        void pendingElicitations?.catch(() => {});
        const { messages, tail, nextCursor } = await pendingMessages;
        cloudTurn.readingAnswered();
        mayStillAppear = false;
        const observation = await pendingElicitations;
        let elicitations: readonly unknown[] = [];
        if (observation !== null) {
          if (!isRecord(observation) || !Array.isArray(observation.elicitations)) return invalidResponse();
          elicitations = observation.elicitations;
        }
        const held = elicitations.length > 0;
        const events: Extract<AgentSessionRuntimeEvent, { kind: 'transcript-message-committed' }>[] = [];
        const append = (messageId: string, text: string, turnId?: string) => {
          events.push(stamp({ kind: 'transcript-message-committed', messageId, role: 'assistant', text,
            ...(turnId ? { turnId } : {}) } as const));
        };
        const observedTurn = turn === active ? turn : null;
        const unfinishedTurn = observedTurn && !observedTurn.terminalTurn ? observedTurn : null;
        // Either prompt can arrive on a later page. Settle the whole window
        // before any reply is durably projected with this turn ID.
        const history = observedTurn ? [...messagePages.values()].flatMap(page => page.messages).concat(tail) : messages;
        const promptTime = observedTurn
          ? history.find(message => message.role === 'user' && message.id === observedTurn.messageId)?.createdAt
          : undefined;
        let nextPromptTime: number | undefined;
        let hasLaterPrompt = false;
        if (observedTurn && promptTime !== undefined) {
          for (const message of history) {
            if (message.role === 'user' && message.id !== observedTurn.messageId && message.createdAt >= promptTime) {
              nextPromptTime = Math.min(nextPromptTime ?? message.createdAt, message.createdAt);
              hasLaterPrompt ||= message.createdAt > promptTime;
            }
          }
        }
        const ownsReply = (createdAt: number) => promptTime !== undefined && createdAt > promptTime
          && (nextPromptTime === undefined || createdAt < nextPromptTime);
        for (const { id, role, text, createdAt } of messages) {
          if (role === 'assistant' && text) append(id, text, ownsReply(createdAt) ? observedTurn?.turnId : undefined);
        }
        for (const result of readFactoryResults(status, sessionId, observedTurn?.turnId)) append(result.id, result.text, result.turnId);
        for (const prompt of elicitations) {
          if (!isRecord(prompt) || !identifier(prompt.requestId)) continue;
          append(`factory-input:${prompt.requestId}`, 'Factory is waiting for input. Open Factory to respond.');
        }
        if (unfinishedTurn) {
          // After an answer given in Factory, its idle status can again be an old one.
          if (held) unfinishedTurn.ran = false;
          else if (status.status !== 'idle') unfinishedTurn.ran = true;
          else if (unfinishedTurn.stopAccepted) {
            unfinishedTurn.terminalTurn = { kind: 'turn-cancelled', cause: 'user', turnId: unfinishedTurn.turnId };
          } else if (history.some(message => message.role === 'assistant' && ownsReply(message.createdAt))) {
            unfinishedTurn.terminalTurn = { kind: 'turn-complete', turnId: unfinishedTurn.turnId };
          } else if (promptTime !== undefined && (
            unfinishedTurn.ran
            // A turn that nobody saw run: Factory notes its end without an answer in a row of its own after the prompt.
            || hasLaterPrompt
          )) {
            const diagnostic = issue('factory_cloud_turn_without_answer', 'Factory ended this turn without an answer. Open Factory to see why.');
            unfinishedTurn.terminalTurn = { kind: 'turn-failed', turnId: unfinishedTurn.turnId,
              diagnostic: { ...diagnostic, details: { failureCause: {
                code: diagnostic.code, phase: 'turn', failureReason: 'unclassified_provider_error',
              } } } };
          }
        }
        // The host may have observed retry progress since the vendor first ended this turn.
        const terminal = observedTurn?.terminalTurn;
        return { status: 'replay', events, nextCursor, ...(terminal ? { terminalTurn: stamp(terminal) } : {}) };
      } catch (error) {
        // Vendor completion still needs a history read until the host keeps the answer.
        const awaitingHistory = turn && (!turn.terminalTurn || turn.terminalTurn.kind === 'turn-complete') ? turn : null;
        const mismatch = describeAccountMismatch(error, account, true);
        if (mismatch && awaitingHistory && awaitingHistory === active) {
          awaitingHistory.terminalTurn = { kind: 'turn-failed', turnId: awaitingHistory.turnId, diagnostic: mismatch };
          return { status: 'replay', events: [], nextCursor: after, terminalTurn: stamp(awaitingHistory.terminalTurn) };
        }
        const { left } = await leaveRefusedAccount(error, account, signal, true);
        return cloudTurn.readingFailed(error, left
          ? issue('connected_account_refused', 'Factory declined this account. The next reading uses the current account of the pool.')
          : issue(!isPluginError(error) ? 'factory_cloud_unreachable'
            : error.code === 'factory_cloud_http_401' ? 'credential_unavailable' : error.code, 'Factory history is unavailable.'),
          awaitingHistory && awaitingHistory === active ? {
            turnId: awaitingHistory.turnId,
            agentTurnId: awaitingHistory.messageId,
            taskMayBePending: mayStillAppear,
            finish: () => { active = null; },
          } : undefined, signal);
      }
    },
  };
}
