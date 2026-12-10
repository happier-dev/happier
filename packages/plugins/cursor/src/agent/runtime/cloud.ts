import { isPluginError, isRecord, PluginError, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import {
  publishAgentSessionInputCustody,
  type AgentSessionOpenRequest,
  type AgentSessionRuntime,
  type AgentSessionRuntimeContext,
  type AgentSessionRuntimeEvent,
  type RuntimeDescriptorV1,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';

import { CURSOR_CLOUD_ORIGIN } from '../connectedAccount.js';
import { CURSOR_CLOUD_SESSION_PURPOSE, readCursorCloudAgentId } from '../cloudIdentity.js';
import { AGENT_DEFINITION } from '../definition.js';
import { cursorCloudAgentPath, readCursorCloudRun } from '../externalSessions/cloudApi.js';
import { readCursorCloudFrames } from './cloudStream.js';

type RuntimeEventInput<Event = AgentSessionRuntimeEvent> = Event extends AgentSessionRuntimeEvent
  ? Omit<Event, 'sequence' | 'sessionId' | 'emittedAtMs'> : never;
type TerminalRun = Readonly<{ status: string; text?: string; git?: unknown }>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const agentId = AGENT_DEFINITION.id;
const terminalStatuses = new Set(['FINISHED', 'ERROR', 'CANCELLED', 'EXPIRED']);

function problem(code: string, message: string): PluginDiagnosticData {
  return { code, message, severity: 'error' };
}

function diagnostic(error: unknown, fallback: PluginDiagnosticData): PluginDiagnosticData {
  return isPluginError(error)
    ? { code: error.code, severity: 'error', message: error.message, details: error.details }
    : fallback;
}

function requestBinding(method: 'GET' | 'POST') {
  return { kind: 'connectedAccountPurpose', purpose: CURSOR_CLOUD_SESSION_PURPOSE.purpose,
    origin: CURSOR_CLOUD_ORIGIN, method, headerNames: ['authorization'] } as const;
}

export function buildCursorCloudDescriptor(selection: { savedEnvironmentId: string } | { providerSessionId: string }): RuntimeDescriptorV1 {
  return { v: 1, agentId, agent: { source: 'cloud', ...selection } };
}

export function readCursorCloudDescriptor(descriptor: RuntimeDescriptorV1 | undefined) {
  return descriptor?.agentId === agentId && descriptor.agent.source === 'cloud' ? descriptor.agent : null;
}

function readTerminalRun(status: unknown, text: unknown, git: unknown): TerminalRun | null {
  return typeof status === 'string' && terminalStatuses.has(status)
    ? { status, ...(typeof text === 'string' ? { text } : {}), git } : null;
}

function readUsage(value: unknown, runId: string) {
  const row: unknown = isRecord(value) && Array.isArray(value.runs)
    ? value.runs.find((run: unknown) => isRecord(run) && run.id === runId) : undefined;
  if (!isRecord(row) || !isRecord(row.usage)) return null;
  const { inputTokens: input, outputTokens: output, cacheWriteTokens: cacheWrite, cacheReadTokens: cacheRead, totalTokens: total } = row.usage;
  const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  if (!isCount(input) || !isCount(output) || !isCount(cacheWrite) || !isCount(cacheRead) || !isCount(total) || total === 0) return null;
  return { input, output, cacheWrite, cacheRead, total, reasoning: null };
}

function readVendorLink(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function readPullRequests(git: unknown) {
  if (!isRecord(git) || !Array.isArray(git.branches)) return [];
  return [...new Set(git.branches.flatMap((branch: unknown) => {
    const url = isRecord(branch) ? readVendorLink(branch.prUrl) : null;
    return url ? [url] : [];
  }))];
}

export function openCursorCloudSession(request: AgentSessionOpenRequest, context: AgentSessionRuntimeContext): AgentSessionRuntime {
  const descriptor = readCursorCloudDescriptor(request.runtimeDescriptorV1);
  const savedEnvironmentId = descriptor?.savedEnvironmentId;
  let providerId = request.kind === 'resume' ? readCursorCloudAgentId(request.providerSessionId) : null;
  if ((request.kind === 'resume' && (!providerId || (descriptor?.providerSessionId !== undefined && descriptor.providerSessionId !== providerId)))
    || (request.kind !== 'resume' && (request.kind !== 'create' || typeof savedEnvironmentId !== 'string' || !savedEnvironmentId))) {
    throw new PluginError({ code: 'cursor_cloud_target_invalid', message: 'Select a saved Cursor Cloud environment or an existing Cursor Cloud Agent.' });
  }
  const { http, logger } = context.services;
  const lifetime = new AbortController();
  const listeners = new Set<(event: AgentSessionRuntimeEvent) => void>();
  let sequence = 0;
  let running = false;
  let latestRun: { path: string; id: string; turnId: string; agentId: string; complete: boolean; recovered: boolean } | undefined;

  const stamp = <Event extends RuntimeEventInput>(event: Event) =>
    ({ ...event, sequence: ++sequence, sessionId: request.sessionId, emittedAtMs: Date.now() });
  const emit = (event: RuntimeEventInput) => {
    const published = stamp(event);
    for (const listener of listeners) listener(published);
  };

  async function json(method: 'GET' | 'POST', path: string, signal: AbortSignal, body?: Readonly<Record<string, unknown>>) {
    const input: HttpRequest = { url: CURSOR_CLOUD_ORIGIN + path, method, redirect: 'error', credentialBinding: requestBinding(method),
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: encoder.encode(JSON.stringify(body)) } : {}) };
    const response = await http.request(input, { signal });
    if (response.status < 200 || response.status >= 300) {
      const code = response.status === 401 || response.status === 403 ? 'provider_endpoint_auth_required'
        : response.status === 409 ? 'turn_in_progress'
          : response.status === 404 ? 'cursor_cloud_target_unavailable' : 'cursor_cloud_http_failed';
      throw new PluginError({ code, message: 'Cursor Cloud refused the request.', effectAttempted: response.status >= 500 });
    }
    return JSON.parse(decoder.decode(response.body)) as unknown;
  }

  return {
    ...(request.runtimeDescriptorV1 ? { runtimeDescriptorV1: request.runtimeDescriptorV1 } : {}),
    inFlightSteerSupported: false,
    nativeGoalControlsSupported: false,
    skillsDelivered: false,
    functionToolsDelivered: false,
    runtimeCapabilities: {
      localControl: null, sessionStorage: null, tools: null, handoff: null, executionRun: { supported: false },
      backend: { session: { media: { acceptsImageInput: { supported: false } } } },
      sessionCapabilities: {
        sessionListing: 'unsupported', sessionFork: { conversation: 'unsupported', fromMessage: 'unsupported' },
        sessionRollback: { conversation: 'unsupported' }, compaction: null, usageReporting: 'supported',
      },
    },
    watch(listener) {
      listeners.add(listener);
      return { dispose() { listeners.delete(listener); } };
    },
    dispose() {
      lifetime.abort();
    },
    async readCloudTranscript({ after, signal }) {
      const run = latestRun;
      if (!run || run.complete) return { status: 'replay', events: [], nextCursor: after };
      if (run.recovered) return { status: 'unavailable', diagnostic: problem('cursor_cloud_observation_gap',
        'Some Cursor Cloud updates are unavailable. Open the Agent in Cursor for its full history.') };
      if (running) return { status: 'replay', events: [], nextCursor: after };
      const unavailable = () => ({ status: 'unavailable' as const, diagnostic: problem('cursor_cloud_observation_gap',
        'Some Cursor Cloud updates are unavailable. Open the Agent in Cursor for its full history.') });
      try {
        const raw = await json('GET', run.path, AbortSignal.any([signal, lifetime.signal, context.signal]));
        const current = readCursorCloudRun(raw, run.agentId);
        if (!current || current.id !== run.id || !terminalStatuses.has(current.status)
          || typeof current.result !== 'string' || !current.result) return unavailable();
        // An exact GET recovers the final reply without claiming a vendor replay cursor.
        // Leave the record repeatable for the host's durable, message-ID keyed replay.
        return { status: 'replay', events: [stamp({ kind: 'transcript-message-committed', role: 'assistant',
          messageId: run.id, text: current.result, turnId: run.turnId, agentTurnId: run.id } as const)], nextCursor: after };
      } catch (error) {
        return { status: 'unavailable', diagnostic: diagnostic(error, unavailable().diagnostic) };
      }
    },
    async send(input, options) {
      const signal = AbortSignal.any([context.signal, lifetime.signal, ...(options?.signal ? [options.signal] : [])]);
      const { turnId } = input.delivery;
      const reject = (issue: PluginDiagnosticData) => {
        publishAgentSessionInputCustody(input, { kind: 'rejected', diagnostic: issue, retryable: false }, emit);
        return { status: 'rejected' as const, diagnostic: issue, retryable: false };
      };
      if (running) return reject(problem('turn_in_progress', 'Cursor Cloud is working on the previous turn.'));
      if (signal.aborted || input.delivery.kind === 'steer' || input.causalPermissionAuthority
        || input.input.structuredInput !== undefined || input.input.outputSchema !== undefined || !input.input.text.trim()) {
        return reject(problem('provider_request_rejected', 'Cursor Cloud requires an ordinary text message.'));
      }

      running = true;
      let submitted = false;
      let accepted = false;
      try {
        let path = '/v1/agents';
        let body: Record<string, unknown> = { prompt: { text: input.input.text } };
        if (providerId) {
          path = cursorCloudAgentPath(providerId) + '/runs';
        } else {
          const environment = await json('GET', '/v1/environments/' + encodeURIComponent(String(savedEnvironmentId)), signal);
          if (!isRecord(environment) || environment.id !== savedEnvironmentId || typeof environment.name !== 'string' || !environment.name) {
            return reject(problem('cursor_cloud_target_unavailable', 'The selected Cursor Cloud environment could not be found.'));
          }
          body = { ...body, env: { type: 'cloud', name: environment.name } };
        }
        signal.throwIfAborted();
        submitted = true;
        const receipt = await json('POST', path, signal, body);
        const createdAgent = providerId === null && isRecord(receipt) && isRecord(receipt.agent) ? receipt.agent : undefined;
        const retainedId = providerId ?? readCursorCloudAgentId(createdAgent?.id);
        const run = retainedId && isRecord(receipt) ? readCursorCloudRun(receipt.run, retainedId) : null;
        if (!run || !retainedId) throw new Error('Unverified Cursor Cloud receipt');
        if (!providerId) {
          providerId = retainedId;
          emit({ kind: 'provider-session-id', providerSessionId: providerId });
        }
        const scope = { turnId, agentTurnId: run.id };
        const target = cursorCloudAgentPath(retainedId);
        const runPath = target + '/runs/' + encodeURIComponent(run.id);
        const observation = { path: runPath, id: run.id, turnId, agentId: retainedId, complete: false, recovered: false };
        latestRun = observation;
        accepted = true;
        publishAgentSessionInputCustody(input, { kind: 'accepted' }, emit);
        emit({ kind: 'turn-start', startedBy: 'host', ...scope });
        const vendorLink = readVendorLink(createdAgent?.url);
        if (vendorLink) emit({ kind: 'transcript-message-committed', role: 'assistant',
          messageId: run.id + ':agent-link', text: vendorLink, ...scope });

        let text = '';
        let cursor: string | undefined;
        let terminal: TerminalRun | null = null;
        let historyGap = false;
        const gap = problem('cursor_cloud_observation_gap', 'Some Cursor Cloud updates are unavailable. Open the Agent in Cursor for its full history.');
        while (!terminal && !signal.aborted) {
          const before = cursor;
          let response;
          try {
            response = await http.requestStream({
              url: CURSOR_CLOUD_ORIGIN + runPath + '/stream', method: 'GET', redirect: 'error',
              headers: { Accept: 'text/event-stream', ...(before ? { 'Last-Event-ID': before } : {}) },
              credentialBinding: requestBinding('GET'),
            }, { signal });
            if (response.status === 410) {
              const exact = readCursorCloudRun(await json('GET', runPath, signal), retainedId);
              if (exact?.id === run.id) terminal = readTerminalRun(exact.status, exact.result, exact.git);
              historyGap = true;
              break;
            }
            if (response.status !== 200 || !response.headers['content-type']?.toLowerCase().startsWith('text/event-stream')) break;
            for await (const frame of readCursorCloudFrames(response.chunks)) {
              if (frame.id && frame.id === before && frame.type !== 'result') continue;
              if (frame.id) cursor = frame.id;
              if (frame.type === 'assistant' && typeof frame.payload.text === 'string') {
                text += frame.payload.text;
                emit({ kind: 'message-delta', channel: 'assistant', text: frame.payload.text, messageId: run.id, ...scope });
              } else if (frame.type === 'result' && frame.payload.runId === run.id) {
                terminal = readTerminalRun(frame.payload.status, frame.payload.text, frame.payload.git);
                if (terminal) break;
              } else if (frame.type === 'error' || frame.type === 'done') {
                break;
              }
            }
          } catch (error) {
            if (isPluginError(error) && cursor === before) throw error;
          } finally {
            await response?.dispose().catch(() => logger?.warn('Cursor Cloud observer cleanup failed.'));
          }
          if (cursor === before) break;
        }

        if (!terminal) {
          emit({ kind: 'turn-failed', diagnostic: gap, ...scope });
          return { status: 'admitted' };
        }
        const result = terminal.text ?? text;
        if (result) emit({ kind: 'transcript-message-committed', role: 'assistant', text: result, messageId: run.id, ...scope });
        const pullRequests = readPullRequests(terminal.git);
        if (pullRequests.length) emit({ kind: 'transcript-message-committed', role: 'assistant',
          messageId: run.id + ':pull-requests', text: ['Agent pull requests', ...pullRequests].join('\n'), ...scope });
        observation.complete = !historyGap;
        observation.recovered = historyGap;
        if (historyGap) emit({ kind: 'turn-failed', diagnostic: gap, ...scope });
        else if (terminal.status === 'FINISHED') emit({ kind: 'turn-complete', ...scope });
        else if (terminal.status === 'CANCELLED') emit({ kind: 'turn-cancelled', cause: 'providerCancelled', ...scope });
        else emit({ kind: 'turn-failed', diagnostic: problem('cursor_cloud_run_failed', 'The Cursor Cloud run ended. Open the Agent in Cursor for details.'), ...scope });
        try {
          const tokens = readUsage(await json('GET', target + '/usage?' + new URLSearchParams({ runId: run.id }), signal), run.id);
          if (tokens) emit({ kind: 'usage-observed', source: 'provider', scope: 'turn_delta', observationId: run.id, tokens, turnId,
            accounting: { nativeSessionId: retainedId, inferenceId: run.id, inputIncludesCache: false } });
        } catch {
          if (!signal.aborted) logger?.warn('Cursor Cloud run usage is unavailable.');
        }
      } catch (error) {
        const failure = diagnostic(error, problem('custody_unknown', 'Check the Cursor Cloud Agent before sending this message again.'));
        if (accepted) emit({ kind: 'turn-failed', turnId, diagnostic: failure });
        else if (!submitted || (isPluginError(error) && error.data.effectAttempted === false)) return reject(failure);
        else publishAgentSessionInputCustody(input, { kind: 'unknown', diagnostic: failure }, emit);
      } finally {
        running = false;
      }
      return { status: 'admitted' };
    },
  };
}
