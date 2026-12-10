import { isPluginError, isRecord, PluginError, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import {
  publishAgentSessionInputCustody,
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
type EventInput<Event = AgentSessionRuntimeEvent> = Event extends AgentSessionRuntimeEvent
  ? Omit<Event, 'sequence' | 'sessionId' | 'emittedAtMs'> : never;
type TerminalTurn = Extract<AgentSessionRuntimeEvent, { kind: 'turn-complete' }>;

function issue(code: string, message: string): PluginDiagnosticData {
  return { code, message, severity: 'error' };
}

function identifier(value: unknown): value is string {
  return readNonBlankOpaqueIdentifier(value) !== null;
}

export const resolveFactoryCloudDescriptor: NonNullable<AgentSessionRuntimeFactory['resolveRetainedSourceDescriptor']> = selection => {
  if (!('source' in selection) || selection.source !== 'cloud') return null;
  if (!('providerSessionId' in selection)) {
    if (selection.savedEnvironmentId === undefined || !readFactoryWorkspace(selection.savedEnvironmentId)) return null;
    return { v: 1, agentId: 'droid', agent: { source: 'cloud', savedEnvironmentId: selection.savedEnvironmentId } };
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
  const selection = request.connectedAccounts?.find(row => row.purpose === FACTORY_CLOUD_PURPOSE);
  if (!selection) {
    throw new PluginError({ code: 'connected_account_required', message: 'Select a Factory Cloud Connected Account.' });
  }
  const key = await context.services.connectedAccounts.materialize(FACTORY_CLOUD_PURPOSE,
    { kind: 'httpHeaders', origin: FACTORY_CLOUD_ORIGIN, headerNames: ['authorization'] },
    { expectedAccount: selection.account, signal: context.signal });
  const authorization = key.kind === 'httpHeaders' ? key.headers.authorization : undefined;
  if (!authorization) throw new PluginError({ code: 'connected_account_materialization_missing', message: 'The selected Factory Cloud key is unavailable.' });
  const headers = { authorization, Accept: 'application/json' };

  const lifetime = new AbortController();
  const signalFor = (signal?: AbortSignal) => AbortSignal.any([lifetime.signal, context.signal, ...(signal ? [signal] : [])]);
  const listeners = new Set<(event: AgentSessionRuntimeEvent) => void>();
  let sequence = 0;
  let sessionId = identifier(retained) ? retained : null;
  let computerId: string | null = null;
  let active: {
    turnId: string; messageId: string; promptTime: number | null; replyTime: number | null; terminalTurn?: TerminalTurn;
  } | null = null;
  let sending = false;
  let custodyUnknown = false;
  const stamp = () => ({ sessionId: request.sessionId, sequence: ++sequence, emittedAtMs: Date.now() });
  const emit = (event: EventInput) => {
    const stamped = { ...event, ...stamp() };
    for (const listener of listeners) listener(stamped);
  };

  async function call(path: string, signal: AbortSignal, payload?: { target: Target; prompt: string }): Promise<unknown> {
    const response = await context.services.http.request({ url: `${FACTORY_CLOUD_ORIGIN}/api/v0${path}`,
      method: payload ? 'POST' : 'GET', redirect: 'error', headers: {
        ...headers, ...(payload ? { 'Content-Type': 'application/json' } : {}),
      }, ...(payload ? { body: new TextEncoder().encode(JSON.stringify(payload)) } : {}) }, { signal });
    if (response.status !== (payload ? 202 : 200)) {
      throw new PluginError({ code: `factory_cloud_http_${response.status}`, message: `Factory returned HTTP ${response.status}.` });
    }
    try { return JSON.parse(new TextDecoder().decode(response.body)); }
    catch { return invalidResponse(); }
  }

  return {
    runtimeDescriptorV1: descriptor,
    nativeGoalControlsSupported: false,
    inFlightSteerSupported: false,
    skillsDelivered: false,
    functionToolsDelivered: false,
    runtimeCapabilities: {
      localControl: null, sessionStorage: null, tools: null, handoff: null,
      executionRun: { supported: false },
      backend: { session: { media: { acceptsImageInput: { supported: false } } } },
      sessionCapabilities: { sessionListing: 'unsupported', sessionFork: { conversation: 'unsupported', fromMessage: 'unsupported' },
        sessionRollback: { conversation: 'unsupported' }, compaction: null, usageReporting: 'unsupported' },
    },
    watch(listener) { listeners.add(listener); return { dispose() { listeners.delete(listener); } }; },
    dispose() { lifetime.abort(); listeners.clear(); },
    async send(input, options) {
      const signal = signalFor(options?.signal);
      const reject = (diagnostic: PluginDiagnosticData) => {
        publishAgentSessionInputCustody(input, { kind: 'rejected', diagnostic, retryable: false }, emit);
        return { status: 'rejected' as const, diagnostic, retryable: false };
      };
      if (signal.aborted || input.delivery.kind === 'steer' || input.input.structuredInput !== undefined || input.input.outputSchema !== undefined || !input.input.text.trim()) {
        return reject(issue('provider_request_rejected', 'Factory Cloud accepts ordinary text between turns.'));
      }
      const intent = input.causalPermissionAuthority?.admittedPermissionCeiling ?? request.configuration?.permissionIntent.value;
      if ((intent && intent !== 'default' && intent !== 'yolo') || input.causalPermissionAuthority?.sourceAuthority
        || (request.machineAllowedPermissionIntents && !request.machineAllowedPermissionIntents.includes('yolo'))) {
        return reject(issue('factory_cloud_permission_unsupported', 'Factory Cloud Execute cannot apply the selected permission policy.'));
      }
      if (custodyUnknown || sending || (active && !active.terminalTurn)) return reject(issue('turn_in_progress', 'Check the current turn in Factory before sending another message.'));
      const target: Target | null = sessionId ? { kind: 'session', sessionId } : workspace?.kind === 'environment'
        ? { kind: 'environment', environmentId: workspace.id }
        : workspace ? { kind: 'computer', computerId: workspace.id } : null;
      if (!target) return reject(issue('factory_cloud_invalid_target', 'A Factory target is required.'));
      sending = true;
      let accepted: { sessionId: string; computerId: string; messageId: string };
      try {
        const receipt = await call('/droid/execute', signal, { target, prompt: input.input.text });
        if (!isRecord(receipt) || !identifier(receipt.sessionId) || !identifier(receipt.computerId) || !identifier(receipt.messageId)
          || (sessionId !== null && receipt.sessionId !== sessionId) || (target.kind === 'computer' && receipt.computerId !== target.computerId)) return invalidResponse();
        accepted = { sessionId: receipt.sessionId, computerId: receipt.computerId, messageId: receipt.messageId };
      } catch (error) {
        const code = isPluginError(error) ? error.code : null;
        if (code && /^factory_cloud_http_(400|401|403|404|409|422|429)$/u.test(code)) {
          return reject(issue(code, 'Factory declined the turn.'));
        }
        custodyUnknown = true;
        publishAgentSessionInputCustody(input, { kind: 'unknown', diagnostic: issue('input_custody_unknown', 'Factory may have received this turn. Check Factory before retrying.') }, emit);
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
      emit({ kind: 'turn-start', turnId: active.turnId, startedBy: 'host' });
      return { status: 'admitted' };
    },
    async readCloudTranscript({ after, signal: demand }) {
      if (!sessionId) return { status: 'unavailable', diagnostic: issue('factory_cloud_session_unknown', 'Factory has not returned a Session ID.') };
      const signal = signalFor(demand);
      const path = `/sessions/${encodeURIComponent(sessionId)}`;
      const query = new URLSearchParams(computerId ? { computerId } : {});
      const turn = active;
      try {
        const status = await call(`${path}?${query}`, signal);
        if (!isRecord(status) || status.sessionId !== sessionId
          || (status.status !== 'idle' && status.status !== 'pending' && status.status !== 'running')) return invalidResponse();
        if (!computerId && identifier(status.computerId)) {
          computerId = status.computerId;
          query.set('computerId', computerId);
        }
        // The API documents 100 as the maximum page size. A later demand resumes the vendor cursor.
        query.set('limit', '100');
        if (after) query.set('cursor', after);
        const { messages, nextCursor } = readMessages(await call(`${path}/messages?${query}`, signal));
        const events: Extract<AgentSessionRuntimeEvent, { kind: 'transcript-message-committed' }>[] = [];
        const append = (messageId: string, text: string) => {
          events.push({ ...stamp(), kind: 'transcript-message-committed', messageId, role: 'assistant', text });
        };
        // Happier already records admitted input. The vendor user row is used to correlate the reply.
        for (const { id, role, text } of messages) if (role === 'assistant' && text) append(id, text);
        for (const result of readFactoryResults(status, sessionId)) append(result.id, result.text);
        const unfinishedTurn = turn && !turn.terminalTurn ? turn : null;
        let held = false;
        if (status.status !== 'idle' || unfinishedTurn) {
          // Elicitations exist only for eligible Factory organizations. The Factory page owns answers.
          const observation = await call(`${path}/elicitations`, signal).catch(error => {
            if (!isPluginError(error) || !/^factory_cloud_http_(403|404)$/u.test(error.code)) throw error;
            return null;
          });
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
            unfinishedTurn.terminalTurn = { ...stamp(), kind: 'turn-complete', turnId: unfinishedTurn.turnId };
          }
        }
        return { status: 'replay', events, nextCursor, ...(turn === active && turn?.terminalTurn ? { terminalTurn: turn.terminalTurn } : {}) };
      } catch (error) {
        return { status: 'unavailable', diagnostic: issue(isPluginError(error) ? error.code : 'factory_cloud_unreachable', 'Factory history is unavailable.') };
      }
    },
  };
}
