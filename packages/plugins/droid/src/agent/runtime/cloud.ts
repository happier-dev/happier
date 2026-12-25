import { isPluginError, isRecord, PluginError, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import {
  AGENT_STARTUP_FAILURE_PREVIEWS,
  buildAgentProviderAuthDiagnostic,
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

import { FACTORY_CLOUD_ORIGIN, FACTORY_CLOUD_PURPOSE, readFactoryWorkspace } from '../../connectedAccounts/cloudIdentity.js';

type Target = { kind: 'environment'; environmentId: string } | { kind: 'computer'; computerId: string } | { kind: 'session'; sessionId: string };
type TerminalTurn = Extract<AgentSessionRuntimeEvent, { kind: 'turn-complete' }>;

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

function readFactoryResults(value: Record<string, unknown>, sessionId: string): Array<{ id: string; text: string }> {
  const results: Array<{ id: string; text: string }> = [];
  if (Array.isArray(value.artifacts)) {
    for (const artifact of value.artifacts) {
      if (!isRecord(artifact) || artifact.kind !== 'pull_request' || !identifier(artifact.id) || !identifier(artifact.url)) continue;
      const url = URL.parse(artifact.url);
      if (url?.protocol !== 'https:' || url.username || url.password) continue;
      results.push({ id: `factory-review:${artifact.id}`, text: `Factory reported a pull request: <${url.href}>` });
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
    return authorization;
  }
  await acquireAuthorization(context.signal);

  const { emit, stamp, signalFor } = cloudTurn;
  const modelSelection = request.configuration?.model;
  const explicitModel = modelSelection?.selectionSource === 'explicit'
    ? readNonBlankOpaqueIdentifier(modelSelection.value)
    : null;
  let sessionId = identifier(retained) ? retained : null;
  let computerId: string | null = null;
  let active: {
    turnId: string; messageId: string; promptTime: number | null; replyTime: number | null; terminalTurn?: TerminalTurn;
  } | null = null;
  let sending = false;

  async function call(authorization: string, path: string, signal: AbortSignal,
    payload?: { target: Target; prompt: string; model?: string }): Promise<unknown> {
    const response = await context.services.http.request({ url: `${FACTORY_CLOUD_ORIGIN}/api/v0${path}`,
      method: payload ? 'POST' : 'GET', redirect: 'error', headers: {
        authorization, Accept: 'application/json', ...(payload ? { 'Content-Type': 'application/json' } : {}),
      }, ...(payload ? { body: new TextEncoder().encode(JSON.stringify(payload)) } : {}) }, { signal });
    if (response.status !== (payload ? 202 : 200)) {
      throw new PluginError({ code: `factory_cloud_http_${response.status}`, message: `Factory returned HTTP ${response.status}.`,
        details: { status: response.status, retryAfter: response.headers['retry-after'] ?? null } });
    }
    try { return JSON.parse(new TextDecoder().decode(response.body)); }
    catch { return invalidResponse(); }
  }

  return {
    runtimeDescriptorV1: descriptor,
    ...cloudTurn.runtime,
    // Factory's own polling example: docs.factory.com/droid-exec/execute-api.
    cloudTranscriptReadingIntervalMs: 5_000,
    // Factory documents 100 requests a minute and a reading takes three.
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
      try {
        const authorization = await acquireAuthorization(signal);
        const receipt = await call(authorization, '/droid/execute', signal, {
          target,
          prompt: input.input.text,
          ...(target.kind !== 'session' && explicitModel !== null ? { model: explicitModel } : {}),
        });
        if (!isRecord(receipt) || !identifier(receipt.sessionId) || !identifier(receipt.computerId) || !identifier(receipt.messageId)
          || (sessionId !== null && receipt.sessionId !== sessionId) || (target.kind === 'computer' && receipt.computerId !== target.computerId)) return invalidResponse();
        accepted = { sessionId: receipt.sessionId, computerId: receipt.computerId, messageId: receipt.messageId };
      } catch (error) {
        const unsent = cloudTurn.readUnsentPrompt(error);
        if (unsent) return reject(unsent);
        const code = isPluginError(error) ? error.code : null;
        if (isPluginError(error) && error.data.effectAttempted === false) return reject(issue(error.code, error.message));
        if (code && /^factory_cloud_http_(400|401|403|404|409|422|429)$/u.test(code)) {
          if (code.endsWith('_401')) return reject(buildAgentProviderAuthDiagnostic('Factory declined the selected key.'));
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
      active = { turnId: input.delivery.turnId, messageId: accepted.messageId, promptTime: null, replyTime: null };
      if (sessionId === null) {
        sessionId = accepted.sessionId;
        emit({ kind: 'provider-session-id', providerSessionId: sessionId });
      }
      publishAgentSessionInputCustody(input, { kind: 'accepted' }, emit);
      emit({ kind: 'turn-start', turnId: active.turnId, agentTurnId: active.messageId, startedBy: 'host' });
      return { status: 'admitted' };
    },
    takeUpCloudTurn({ turnId, agentTurnId }) {
      active = { turnId, messageId: agentTurnId, promptTime: null, replyTime: null };
      emit({ kind: 'turn-start', turnId, agentTurnId, startedBy: 'provider' });
    },
    async readCloudTranscript({ after, signal: demand }) {
      if (!sessionId) return { status: 'unavailable', diagnostic: issue('factory_cloud_session_unknown', 'Factory has not returned a Session ID.') };
      const signal = signalFor(demand);
      const path = `/sessions/${encodeURIComponent(sessionId)}`;
      const query = new URLSearchParams(computerId ? { computerId } : {});
      const turn = active;
      try {
        const authorization = await acquireAuthorization(signal);
        const status = await call(authorization, `${path}?${query}`, signal);
        if (!isRecord(status) || status.sessionId !== sessionId
          || (status.status !== 'idle' && status.status !== 'pending' && status.status !== 'running')) return invalidResponse();
        if (!computerId && identifier(status.computerId)) {
          computerId = status.computerId;
          query.set('computerId', computerId);
        }
        // The API documents 100 as the maximum page size. A later demand resumes the vendor cursor.
        query.set('limit', '100');
        if (after) query.set('cursor', after);
        const pendingMessages = call(authorization, `${path}/messages?${query}`, signal);
        // Elicitations exist only for eligible Factory organizations. The Factory page owns answers.
        const pendingElicitations = status.status !== 'idle' || (turn && !turn.terminalTurn)
          ? call(authorization, `${path}/elicitations`, signal).catch(error => {
            if (!isPluginError(error) || !/^factory_cloud_http_(403|404)$/u.test(error.code)) throw error;
            return null;
          })
          : null;
        // History errors take precedence when both reads fail.
        void pendingElicitations?.catch(() => {});
        const { messages, nextCursor } = readMessages(await pendingMessages);
        cloudTurn.readingAnswered();
        const events: Extract<AgentSessionRuntimeEvent, { kind: 'transcript-message-committed' }>[] = [];
        const append = (messageId: string, text: string) => {
          events.push(stamp({ kind: 'transcript-message-committed', messageId, role: 'assistant', text } as const));
        };
        // Happier already records admitted input. The vendor user row is used to correlate the reply.
        for (const { id, role, text } of messages) if (role === 'assistant' && text) append(id, text);
        for (const result of readFactoryResults(status, sessionId)) append(result.id, result.text);
        const unfinishedTurn = turn && !turn.terminalTurn ? turn : null;
        let held = false;
        if (status.status !== 'idle' || unfinishedTurn) {
          const observation = await pendingElicitations;
          if (observation !== null) {
            if (!isRecord(observation) || !Array.isArray(observation.elicitations)) return invalidResponse();
            held = observation.elicitations.length > 0;
            for (const prompt of observation.elicitations) {
              if (!isRecord(prompt) || !identifier(prompt.requestId)) continue;
              append(`factory-input:${prompt.requestId}`, 'Factory is waiting for input. Open Factory to respond.');
            }
          }
        }
        if (!held && status.status !== 'idle') {
          append(`factory-status:${turn?.messageId ?? sessionId}:${status.status}`,
            status.status === 'pending' ? 'Factory queued this turn.' : 'Factory is running this turn.');
        }
        if (unfinishedTurn && active === unfinishedTurn) {
          // Message history is paged. Use the vendor's creation timestamps to prove order across pages.
          let promptTime = after === null ? null : unfinishedTurn.promptTime;
          let replyTime = after === null ? null : unfinishedTurn.replyTime;
          for (const message of messages) {
            if (message.role === 'user' && message.id === unfinishedTurn.messageId) promptTime = message.createdAt;
            if (message.role === 'assistant' && (replyTime === null || message.createdAt > replyTime)) replyTime = message.createdAt;
          }
          unfinishedTurn.promptTime = promptTime;
          unfinishedTurn.replyTime = replyTime;
          if (!held && status.status === 'idle' && promptTime !== null && replyTime !== null && replyTime > promptTime) {
            // Keep the proof available if the host retries required durable transcript publication.
            unfinishedTurn.terminalTurn = stamp({ kind: 'turn-complete', turnId: unfinishedTurn.turnId } as const);
          }
        }
        return { status: 'replay', events, nextCursor, ...(turn === active && turn?.terminalTurn ? { terminalTurn: turn.terminalTurn } : {}) };
      } catch (error) {
        return cloudTurn.readingFailed(error,
          issue(!isPluginError(error) ? 'factory_cloud_unreachable'
            : error.code === 'factory_cloud_http_401' ? 'credential_unavailable' : error.code, 'Factory history is unavailable.'),
          turn && !turn.terminalTurn ? turn.turnId : undefined, signal);
      }
    },
  };
}
