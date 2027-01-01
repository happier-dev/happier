import { CURSOR_CLOUD_UI } from '../../ui/cloud.js';
import { describe, expect, it, vi } from 'vitest';
import { createCloudTranscriptObservation, prepareCloudTranscriptProjection } from '../../../../../agent-session-host/src/cloudTranscriptObservation.js';
import type { AgentSessionModesSnapshot, AgentSessionOpenRequest, AgentSessionRuntimeContext, AgentSessionRuntimeEvent, AgentSessionSendRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import type { ConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';

import { createNativeAgentSessionOperations } from '../../../../../agent-session-host/src/nativeSessionOperations.js';
import { createRuntimeTranscriptProjector, type RuntimeTranscriptProjectionSession } from '../../../../../agent-session-host/src/projectRuntimeTranscriptEvent.js';
import { cloudProviderConformance } from '../../../../../plugin-sdk/src/testing/cloudProviderConformance.js';

import { CURSOR_CLOUD_ACCOUNT_SERVICE } from '../cloudIdentity.js';
import { CURSOR_PREFLIGHT_SESSION_CONTROLS } from '../preflight/models.js';
import { createCursorAgentRuntime } from './engine.js';

const origin = 'https://api.cursor.com';
const agentId = 'bc-00000000-0000-0000-0000-000000000001';
const encoder = new TextEncoder();
const json = (body: unknown) => encoder.encode(JSON.stringify(body));
const frame = (type: string, data: unknown, id?: string) =>
  (id ? 'id: ' + id + '\r\n' : '') + 'event: ' + type + '\r\n' + 'data: ' + JSON.stringify(data) + '\r\n\r\n';

describe('Cursor Cloud Session at the HTTPS/SSE boundary', () => {
  it('declares Cloud Resume by ID when the resolver opens a Cloud descriptor for that ID', async () => {
    const runtime = createCursorAgentRuntime({ plugin: { id: 'happier.agent.cursor', version: '0.0.0' },
      agent: { id: 'cursor' }, signal: new AbortController().signal });
    expect(await runtime.sessions?.resolveCloudSourceDescriptor?.({ kind: 'resume', providerSessionId: agentId }))
      .toMatchObject({ agent: { source: 'cloud', providerSessionId: agentId } });
    expect(CURSOR_CLOUD_UI).toHaveProperty('cloudResumeById', true);
  });

  async function openFixture(
    outcome: 'success' | 'tools' | 'stalled' | 'failed-with-stream-error' | 'unfinished' | 'ambiguous' | 'refused' | 'invalid-run' | 'held-stream' | 'reopened-stream' | 'cancel' | 'cancel-raced' | 'cancel-uncertain',
    { modelId, modelCatalogStatus = 200, modeId = null, thinking, inputFiles, submitRefusal, resume, pool, streamWithoutProgress, pullRequests, retainedText = 'Recovered final reply', finalText = 'I will check the project.Tests pass.' }:
      { modelId?: string; modelCatalogStatus?: number; modeId?: string | null; thinking?: string;
        inputFiles?: AgentSessionRuntimeContext['session']['services']['inputFiles'];
        submitRefusal?: { path: string; status?: number; body: unknown; headers: Record<string, string> };
        resume?: boolean; pool?: true; streamWithoutProgress?: true; retainedText?: string; finalText?: string;
        pullRequests?: { first: readonly string[]; second: readonly string[] } } = {},
  ) {
    const git = (urls: readonly string[] | undefined) => urls && {
      branches: urls.map(prUrl => ({ prUrl })),
    };
    const calls: [method: string, path: string, bodyOrCursor: unknown][] = [];
    const submissions: string[] = [];
    const acceptedPrompts: string[] = [];
    const refusedAccounts: string[] = [];
    const accountRefusals: string[] = [];
    const requestKeys: (string | undefined)[] = [];
    let currentAccount: ConnectedAccountRef = { service: CURSOR_CLOUD_ACCOUNT_SERVICE, accountId: 'first' };
    const movePool = () => { currentAccount = { service: CURSOR_CLOUD_ACCOUNT_SERVICE, accountId: 'second' }; };
    let replacementKey: string | undefined;
    const savePoolKey = (key: string) => { replacementKey = key; };
    const cursors: (string | null)[] = [];
    let releaseFirstStream = () => {};
    const firstChunkObserved = new Promise<void>(resolve => { releaseFirstStream = resolve; });
    let observeRun = () => {};
    const firstRunObserved = new Promise<void>(resolve => { observeRun = resolve; });
    let finishCancelStream = () => {};
    const cancelStreamFinished = new Promise<void>(resolve => { finishCancelStream = resolve; });
    const streamWaiting = Promise.withResolvers<void>();
    const firstRunUsage = Promise.withResolvers<void>();
    const cancelPath = '/v1/agents/' + agentId + '/runs/run-one/cancel';
    /** What Cursor answers about the run whose stream ended early. */
    const vendorRun: { status: string; result?: string; cancelConflict?: boolean; otherAccountStatus?: 403 | 404; refusal?: { status: number; headers: Record<string, string>; code?: string } } = { status: 'RUNNING' };
    const http = {
      async request(request) {
        const path = request.url.slice(origin.length);
        const body = request.body ? JSON.parse(new TextDecoder().decode(request.body)) : undefined;
        calls.push([request.method, path, body]);
        requestKeys.push(request.headers?.authorization);
        if (request.headers?.authorization === undefined) {
          expect(request.credentialBinding).toMatchObject({
            kind: 'connectedAccountPurpose', purpose: 'cloud-session', origin,
            method: request.method, headerNames: ['authorization'],
          });
        }
        expect(request.redirect).toBe('error');
        if (pool && outcome === 'success' && (request.headers?.authorization ?? currentAccount.accountId) === 'first') {
          return { status: 401, finalUrl: request.url, headers: {},
            body: json({ error: { code: 'invalid_api_key', message: 'Invalid API key provided.' } }) };
        }
        if (vendorRun.otherAccountStatus && path.startsWith('/v1/agents/' + agentId + '/')
          && (request.headers?.authorization ?? currentAccount.accountId) === 'second') {
          return { status: vendorRun.otherAccountStatus, finalUrl: request.url, headers: {},
            body: json({ error: { code: 'agent_not_found', message: 'Agent not found' } }) };
        }
        if (path === '/v1/models') {
          return { status: modelCatalogStatus, finalUrl: request.url, headers: {},
            body: json({ items: [{ id: 'composer-2', displayName: 'Composer 2', parameters: [
              { id: 'thinking', displayName: 'Thinking', values: [{ value: 'low', displayName: 'Low' }, { value: 'high', displayName: 'High' }] },
            ], variants: [{ params: [], displayName: 'Default', isDefault: true },
              { params: [{ id: 'thinking', value: 'low' }], displayName: 'Low' },
              { params: [{ id: 'thinking', value: 'high' }], displayName: 'High' }],
            }, { id: 'another-hosted-model', displayName: 'Another hosted model' }] }) };
        }
        if (request.method === 'POST' && path === cancelPath) {
          if (pool && vendorRun.refusal && (request.headers?.authorization ?? currentAccount.accountId) === 'first') {
            return { ...vendorRun.refusal, finalUrl: request.url,
              body: json({ error: { code: vendorRun.refusal.code, message: 'Invalid API key provided.' } }) };
          }
          if (outcome === 'cancel-uncertain') throw new Error('Cancel acknowledgement was lost');
          const refused = outcome === 'cancel-raced' || vendorRun.cancelConflict;
          return { status: refused ? 409 : 200, finalUrl: request.url, headers: {},
            body: json(refused ? { error: { code: 'run_not_cancellable' } } : { id: 'run-one' }) };
        }
        if (request.method === 'POST') {
          submissions.push(body.prompt.text);
          if (path === submitRefusal?.path) {
            return { status: submitRefusal.status ?? 400, finalUrl: request.url, headers: submitRefusal.headers, body: json(submitRefusal.body) };
          }
          if (outcome === 'ambiguous' && submissions.length === 1) throw new Error('Connection lost after the vendor received the body');
          if (outcome === 'refused' && submissions.length === 1) throw Object.assign(new Error('connect'), { code: 'ECONNREFUSED' });
          acceptedPrompts.push(body.prompt.text);
        }
        const run = (id: string) => ({ id, agentId, status: 'CREATING' });
        if (outcome === 'unfinished' && path.endsWith('/runs/run-one') && vendorRun.refusal) {
          return { ...vendorRun.refusal, finalUrl: request.url, body: json({ error: { message: 'No answer now', code: vendorRun.refusal.code } }) };
        }
        const payload = path === '/v1/environments/saved-one' ? { id: 'saved-one', name: 'Named environment' }
          : path === '/v1/agents' ? { agent: { id: agentId, url: 'https://cursor.com/agents/fixture' }, run: run(outcome === 'invalid-run' ? '..' : 'run-one') }
          : path === '/v1/agents/' + agentId + '/runs' ? { run: run('run-two') }
          : path.endsWith('/usage?runId=run-one') ? {
            runs: [{ id: 'run-one', usage: { inputTokens: 7, outputTokens: 3, cacheWriteTokens: 0, cacheReadTokens: 0, totalTokens: 10 } }],
          } : path.endsWith('/usage?runId=run-two') ? { runs: [] }
          : path.endsWith('/runs/run-one') && (outcome === 'unfinished' || outcome === 'cancel-raced' || outcome === 'held-stream') ? { ...run('run-one'), status: vendorRun.status, result: vendorRun.result }
          : path.endsWith('/runs/run-one') && outcome === 'failed-with-stream-error' ? { ...run('run-one'), status: 'ERROR' }
          : path.endsWith('/runs/run-one') && outcome === 'stalled' ? { ...run('run-one'), status: 'FINISHED', result: 'Recovered stalled reply' }
          : path.endsWith('/runs/run-two') ? { ...run('run-two'), status: 'FINISHED', result: retainedText, git: git(pullRequests?.second) } : undefined;
        if (!payload) throw new Error('Unexpected public vendor path ' + path);
        return { status: 200, finalUrl: request.url, headers: {}, body: json(payload) };
      },
      async requestStream(request, options) {
        const path = request.url.slice(origin.length);
        const after = request.headers?.['Last-Event-ID'];
        calls.push(['stream', path, after]);
        requestKeys.push(request.headers?.authorization);
        cursors.push(after ?? null);
        if (cursors.length > 2 && (outcome === 'stalled' || outcome === 'unfinished')) throw new Error('Unexpected reconnect after a stalled stream');
        if (request.headers?.authorization === undefined) {
          expect(request.credentialBinding).toMatchObject({ kind: 'connectedAccountPurpose', purpose: 'cloud-session', origin, method: 'GET' });
        }
        const response = { finalUrl: request.url, headers: { 'content-type': 'text/event-stream' }, async dispose() {} };
        if (pool && outcome === 'success' && (request.headers?.authorization ?? currentAccount.accountId) === 'first') {
          return { ...response, status: 401, chunks: [] };
        }
        if (path.endsWith('/run-two/stream')) return { ...response, status: 410, chunks: [] };
        async function* chunks() {
          const status = frame('status', { runId: 'run-one', status: 'RUNNING' });
          if (streamWithoutProgress) {
            yield encoder.encode(status);
            return;
          }
          if (outcome === 'held-stream' || outcome === 'reopened-stream') {
            yield encoder.encode(status + frame('assistant', { text: 'Partial reply' }, 'partial'));
            streamWaiting.resolve();
            const aborted = Promise.withResolvers<void>();
            const onAbort = () => aborted.resolve();
            if (options?.signal?.aborted) onAbort();
            else options?.signal?.addEventListener('abort', onAbort, { once: true });
            try { await Promise.race([cancelStreamFinished, aborted.promise]); }
            finally { options?.signal?.removeEventListener('abort', onAbort); }
            if (outcome === 'reopened-stream' && !options?.signal?.aborted && vendorRun.status !== 'RUNNING') {
              yield encoder.encode(frame('result', { runId: 'run-one', status: vendorRun.status, text: vendorRun.result }, 'end'));
            }
            return;
          }
          if (outcome === 'cancel' || outcome === 'cancel-raced' || outcome === 'cancel-uncertain') {
            yield encoder.encode(status);
            await cancelStreamFinished;
            yield encoder.encode(frame('result', { runId: 'run-one', status: outcome === 'cancel' ? 'CANCELLED' : 'FINISHED' }, 'end'));
            return;
          }
          if (outcome === 'failed-with-stream-error') {
            yield encoder.encode(status + frame('error', { code: 'repository_unavailable', message: 'Cursor lost access to this repository' }, 'run-error') + frame('done', {}));
            return;
          }
          if (outcome === 'tools') {
            const read = { callId: 'read', name: 'read_file', args: { path: 'README.md' } };
            const command = { callId: 'command', name: 'run_terminal_cmd', args: { command: 'npm test' } };
            yield encoder.encode(status
              + frame('thinking', { text: 'I should read the project notes.' }, '1')
              + frame('assistant', { text: 'I will check the project.' }, '2')
              + frame('tool_call', { ...read, status: 'running' }, '3')
              + frame('tool_call', { ...read, status: 'completed', result: { success: { content: '# Notes' } } }, '4')
              + frame('tool_call', { ...command, status: 'completed', result: { success: { exitCode: 0 } } }, '5')
              + frame('assistant', { text: 'Tests pass.' }, '6')
              + frame('result', { runId: 'run-one', status: 'FINISHED', text: finalText }, '7'));
            return;
          }
          const first = frame('assistant', { text: 'Hello 🌍' }, 'opaque~first');
          const remainder = after && outcome !== 'stalled' && outcome !== 'unfinished' ? frame('assistant', { text: ' again' }, 'opaque~second')
            + frame('result', { runId: 'run-one', status: 'FINISHED', text: 'Hello 🌍 again', git: git(pullRequests?.first) }, 'opaque~terminal')
            + frame('done', {}, 'opaque~terminal') : '';
          for (const byte of encoder.encode(status + first + remainder)) yield Uint8Array.of(byte);
          if (!after) await firstChunkObserved;
        }
        return { ...response, status: 200, chunks: chunks() };
      },
    } satisfies Pick<HttpService, 'request' | 'requestStream'>;
    const signal = new AbortController().signal;
    const runtime = createCursorAgentRuntime({ plugin: { id: 'happier.agent.cursor', version: '0.0.0' }, agent: { id: 'cursor' }, signal });
    const descriptor = runtime.sessions.resolveCloudSourceDescriptor?.(resume
      ? { kind: 'resume', providerSessionId: agentId }
      : { kind: 'environment', selection: { savedEnvironmentId: 'saved-one' } });
    expect(descriptor).toMatchObject({ v: 1, agentId: 'cursor', agent: { source: 'cloud' } });
    const configuration = modelId === undefined && modeId === null && thinking === undefined ? undefined : {
      model: { value: modelId ?? null, updatedAtMs: 1, selectionSource: 'explicit' },
      mode: { value: modeId, updatedAtMs: 1 },
      permissionIntent: { value: null, updatedAtMs: 1 },
      options: thinking === undefined ? {} : { thinking: { value: thinking, updatedAtMs: 1 } },
    } satisfies AgentSessionOpenRequest['configuration'];
    const observedModes: AgentSessionModesSnapshot[] = [];
    const modes: AgentSessionRuntimeContext['session']['services']['modes'] = {
      bind(source) {
        observedModes.push(source.read());
        return source.subscribe(snapshot => observedModes.push(snapshot));
      },
    };
    const open = (reopen: boolean, retainedId = agentId) => runtime.sessions.open({
      ...(reopen ? { kind: 'resume', providerSessionId: retainedId } : { kind: 'create' }),
      sessionId: 'session', cwd: '/fixture',
      ...(pool ? {} : { connectedAccounts: [{ purpose: 'cloud-session', account: currentAccount }] }),
      runtimeDescriptorV1: reopen ? runtime.sessions.resolveCloudSourceDescriptor?.({ kind: 'resume', providerSessionId: retainedId }) : descriptor!,
      configuration,
    }, {
      signal,
      services: { http, connectedAccounts: {
        async getBinding(purpose: string) {
          return { purpose, service: CURSOR_CLOUD_ACCOUNT_SERVICE, account: currentAccount,
            target: { kind: 'group', displayName: 'Pool' }, credentialRevision: 'test-revision',
            group: { groupId: 'pool', generation: 1 } };
        },
        async materialize(_purpose: string, _request: unknown, options: { expectedAccount: ConnectedAccountRef }) {
          expect(options.expectedAccount).toEqual(currentAccount);
          return { kind: 'httpHeaders', headers: { authorization: replacementKey ?? currentAccount.accountId } };
        },
      } },
      session: { id: 'session', services: { modes, inputFiles, observesTurnUsage: true, ...(pool ? { auth: { services: {
        async refreshRuntimeAuth({ classification }: { classification: { profileId: string; kind: string } }) {
          refusedAccounts.push(classification.profileId);
          accountRefusals.push(classification.kind);
          movePool();
        },
      } } } : {}) } },
    } as AgentSessionRuntimeContext);
    const session = await open(resume ?? false);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch(event => {
      events.push(event);
      if (event.kind === 'message-delta') releaseFirstStream();
      if (event.kind === 'turn-start') observeRun();
      if (event.kind === 'usage-observed' && event.turnId === 'first') firstRunUsage.resolve();
    });
    expect(calls).toEqual([]);

    const send = (turnId: string, text: string, structuredInput?: AgentSessionSendRequest['input']['structuredInput']) => session.send({
      inputIds: [turnId], input: { text, ...(structuredInput === undefined ? {} : { structuredInput }) }, delivery: { kind: 'newTurn', turnId },
    });
    return { session, reopen: (retainedId?: string) => open(true, retainedId), calls, submissions, acceptedPrompts, refusedAccounts, accountRefusals, requestKeys, cursors, events, send, signal, http, firstRunObserved, finishCancelStream, streamWaiting: streamWaiting.promise, firstRunUsage: firstRunUsage.promise, cancelPath, observedModes, vendorRun, movePool, savePoolKey };
  }

  it.each([
    ['equal', 'Tests pass.', 'Tests pass.'],
    ['cumulative', 'I will check the project.Tests pass.', 'Tests pass.'],
    ['final-only', 'Nothing else to report.', 'Tests pass.\n\nNothing else to report.'],
    ['expanded-final', 'Tests pass. No changes.', 'Tests pass. No changes.'],
  ])('reconciles Cursor %s text after thinking, a file read and a command', async (_case, finalText, reply) => {
    const { session, send, events } = await openFixture('tools', { finalText });
    try {
      await expect(send('first', 'Check this project')).resolves.toEqual({ status: 'admitted' });
      await vi.waitFor(() => cloudProviderConformance.terminal(events, 'first', 'turn-complete'));
      expect(events.filter(event => 'turnId' in event && event.turnId === 'first' && (event.kind === 'message-delta'
        || event.kind === 'tool-call' || event.kind === 'tool-result' || event.kind === 'transcript-message-committed'))).toEqual([
        expect.objectContaining({ kind: 'message-delta', channel: 'reasoning', text: 'I should read the project notes.' }),
        expect.objectContaining({ kind: 'message-delta', channel: 'assistant', text: 'I will check the project.' }),
        expect.objectContaining({ kind: 'tool-call', toolName: 'read_file', input: { path: 'README.md' } }),
        expect.objectContaining({ kind: 'tool-result', output: { content: '# Notes' } }),
        expect.objectContaining({ kind: 'tool-call', toolName: 'Bash', input: { command: 'npm test' } }),
        expect.objectContaining({ kind: 'tool-result', output: { exitCode: 0 } }),
        expect.objectContaining({ kind: 'message-delta', channel: 'assistant', text: 'Tests pass.' }),
        expect.objectContaining({ kind: 'transcript-message-committed', messageId: 'run-one', text: reply }),
      ]);
    } finally { await session.dispose(); }
  });

  it('opens the Cloud runtime with the retained qualified Cursor identity', async () => {
    const signal = new AbortController().signal;
    const runtime = createCursorAgentRuntime({ plugin: { id: 'happier.agent.cursor', version: '0.0.0' }, agent: { id: 'cursor' }, signal });
    const descriptor = { v: 1, agentId: 'happier.agent.cursor/cursor', agent: { source: 'cloud' } } as const;
    const session = await runtime.sessions.open({ kind: 'resume', sessionId: 'session', cwd: '/fixture',
      providerSessionId: agentId, runtimeDescriptorV1: descriptor }, {
      signal, services: { http: {} },
      session: { id: 'session', services: { modes: { bind: () => ({ dispose() {} }) } } },
    } as AgentSessionRuntimeContext);
    try {
      expect(session.readCloudTranscript).toBeTypeOf('function');
    } finally { await session.dispose(); }
  });

  it.each([undefined, 'composer-2'])('leaves a refused pool member before submitting the next prompt (model: %s)', async modelId => {
    const fixture = await openFixture('success', { pool: true, modelId });
    try {
      await expect(fixture.send('first', 'Refused prompt')).resolves.toMatchObject({ status: 'rejected',
        diagnostic: { code: 'provider_endpoint_auth_required' } });
      await expect(fixture.send('second', 'Accepted prompt')).resolves.toMatchObject({ status: 'admitted' });
      expect(fixture.refusedAccounts).toEqual(['first']);
      expect(fixture.submissions).toEqual(['Accepted prompt']);
      expect(fixture.acceptedPrompts).toEqual(['Accepted prompt']);
      expect(fixture.requestKeys).toEqual(['first', ...fixture.calls.slice(1).map(() => 'second')]);
    } finally { await fixture.session.dispose(); }
  });

  it.each([
    [401, 'invalid_api_key', 'auth_expired', 'connected_account_refused'],
    [429, 'insufficient_quota', 'usage_limit', 'connected_account_refused'],
  ] as const)('reports HTTP %s when reading a running turn with the current pool member', async (status, code, reason, diagnosticCode) => {
    const { session, send, signal, vendorRun, refusedAccounts, accountRefusals } = await openFixture('unfinished', { pool: true });
    try {
      await expect(send('first', 'Start here')).resolves.toEqual({ status: 'admitted' });
      vendorRun.refusal = { status, code, headers: {} };
      await expect(session.readCloudTranscript!({ after: null, signal })).resolves.toMatchObject({
        status: 'unavailable', diagnostic: { code: diagnosticCode },
      });
      expect(refusedAccounts).toEqual(['first']);
      expect(accountRefusals).toEqual([reason]);
      vendorRun.refusal = undefined;
      vendorRun.status = 'FINISHED';
      await expect(session.readCloudTranscript!({ after: null, signal })).resolves.toMatchObject({ status: 'replay' });
    } finally { await session.dispose(); }
  });

  it.each([
    [403, 'cloud_task_not_allowed'],
    [404, 'cloud_task_gone'],
  ] as const)('reports HTTP %s from the account that reached the running task', async (status, code) => {
    const { session, send, signal, vendorRun, events } = await openFixture('unfinished', { pool: true });
    try {
      await expect(send('first', 'Start here')).resolves.toEqual({ status: 'admitted' });
      vendorRun.refusal = { status, headers: {} };
      await expect(session.readCloudTranscript!({ after: null, signal })).resolves.toMatchObject({
        status: 'unavailable', diagnostic: { code },
      });
      expect(events.at(-1)).toMatchObject({ kind: 'turn-failed', turnId: 'first', diagnostic: { code } });
    } finally { await session.dispose(); }
  });

  it.each([403, 404] as const)('explains HTTP %s after the pool moves away from the task account', async status => {
    const { session, send, signal, vendorRun, events, movePool, calls, cancelPath } = await openFixture('unfinished', { pool: true });
    try {
      await expect(send('first', 'Start here')).resolves.toEqual({ status: 'admitted' });
      vendorRun.otherAccountStatus = status;
      movePool();

      const diagnostic = {
        code: 'AGENT_RESUME_PROVIDER_STATE_MISSING',
        message: expect.stringMatching(/pool's current account.*account that started it.*answer.*Cursor.*Start a new Session/),
      };
      await expect(session.readCloudTranscript!({ after: null, signal })).resolves.toMatchObject({
        status: 'unavailable', diagnostic,
      });
      expect(events.at(-1)).toMatchObject({ kind: 'turn-failed', turnId: 'first', diagnostic });
      await expect(session.cancel!({ turnId: 'first', reason: 'user' })).resolves.toMatchObject({ status: 'unavailable', diagnostic });
      expect(calls.some(([method, path]) => method === 'POST' && path === cancelPath)).toBe(false);
      await expect(send('second', 'Continue here')).resolves.toMatchObject({ status: 'rejected', diagnostic });
      expect(vendorRun.status).toBe('RUNNING');
    } finally { await session.dispose(); }
  });

  it('publishes the final answer in the background when the stream and first run read have no answer', async () => {
    const { session, calls, send, vendorRun, events } = await openFixture('unfinished', { streamWithoutProgress: true });
    const lifetime = new AbortController();
    const runPath = '/v1/agents/' + agentId + '/runs/run-one';
    const runReads = () => calls.filter(([method, path]) => method === 'GET' && path === runPath);
    const observation = createCloudTranscriptObservation({
      lifetime: lifetime.signal,
      committedLocalIds: new Set(),
      projectReplayEvent: async () => true,
      observeTerminalTurn: () => {},
      readCloudTranscript: params => session.readCloudTranscript!(params),
    });
    let following: Promise<void> | undefined;
    vi.useFakeTimers();
    try {
      await expect(send('first', 'Start here')).resolves.toEqual({ status: 'admitted' });
      expect(runReads()).toHaveLength(1);
      expect(events.some(event => event.kind === 'turn-complete')).toBe(false);
      const interval = session.cloudTranscriptReadingIntervalMs;
      expect(interval).toBeDefined();
      following = observation.followTurn(interval!, lifetime.signal, error => { throw error; });

      vendorRun.refusal = { status: 503, headers: {} };
      await vi.advanceTimersByTimeAsync(interval!);
      expect(runReads()).toHaveLength(2);
      vendorRun.refusal = { status: 401, headers: {} };
      await vi.advanceTimersByTimeAsync(interval! * 2);
      expect(runReads()).toHaveLength(3);

      delete vendorRun.refusal;
      Object.assign(vendorRun, { status: 'FINISHED', result: 'The answer arrived without a viewer' });
      await vi.advanceTimersByTimeAsync(interval! * 4);
      cloudProviderConformance.terminal(events, 'first', 'turn-complete');
      expect(events.filter(event => event.kind === 'transcript-message-committed' && event.messageId === 'run-one'))
        .toEqual([expect.objectContaining({ text: vendorRun.result })]);
    } finally {
      lifetime.abort();
      await following;
      vi.useRealTimers();
      await session.dispose();
    }
  });

  it('keeps following a running task after the pool leaves a refused key', async () => {
    const { session, send, events, vendorRun, refusedAccounts, requestKeys } = await openFixture('unfinished', { pool: true });
    const lifetime = new AbortController();
    const reportFailure = vi.fn();
    const observation = createCloudTranscriptObservation({
      lifetime: lifetime.signal,
      committedLocalIds: new Set(),
      projectReplayEvent: async () => true,
      observeTerminalTurn: () => {},
      readCloudTranscript: params => session.readCloudTranscript!(params),
    });
    let following: Promise<void> | undefined;
    try {
      await expect(send('first', 'Start here')).resolves.toEqual({ status: 'admitted' });
      vendorRun.refusal = { status: 401, headers: {} };
      const interval = session.cloudTranscriptReadingIntervalMs!;
      vi.useFakeTimers();
      following = observation.followTurn(interval, lifetime.signal, reportFailure);
      await vi.advanceTimersByTimeAsync(interval);
      expect(refusedAccounts).toEqual(['first']);

      delete vendorRun.refusal;
      vendorRun.status = 'FINISHED';
      vendorRun.result = 'Reply found by the next reading';
      await vi.advanceTimersByTimeAsync(2 * interval);
      expect(requestKeys.at(-1)).toBe('second');
      expect(events).toContainEqual(expect.objectContaining({
        kind: 'transcript-message-committed', text: `Hello 🌍\n\n${vendorRun.result}`,
      }));
      expect(reportFailure).not.toHaveBeenCalled();
    } finally {
      lifetime.abort();
      await following;
      vi.useRealTimers();
      await session.dispose();
    }
  });

  it('reads with the saved key for the same pool member after a stream closes', async () => {
    const { session, calls, events, requestKeys, send, vendorRun, savePoolKey, streamWaiting, firstRunUsage, finishCancelStream } =
      await openFixture('held-stream', { pool: true });
    const sending = send('first', 'Prompt');
    try {
      await streamWaiting;
      expect(requestKeys).toEqual(['first', 'first', 'first']);
      savePoolKey('first-replacement');
      const readStart = requestKeys.length;
      vendorRun.status = 'FINISHED';
      vendorRun.result = 'Reply recovered with the saved key';
      finishCancelStream();
      await expect(sending).resolves.toEqual({ status: 'admitted' });
      expect(events).toContainEqual(expect.objectContaining({ kind: 'transcript-message-committed', text: `Partial reply\n\n${vendorRun.result}` }));
      await firstRunUsage;
      expect(calls.slice(readStart)).toContainEqual(['GET', '/v1/agents/' + agentId + '/usage?runId=run-one', undefined]);
      expect(calls.slice(readStart)).toContainEqual(['GET', '/v1/agents/' + agentId + '/runs/run-one', undefined]);
      expect(calls.slice(readStart)).toContainEqual(['stream', '/v1/agents/' + agentId + '/runs/run-one/stream', 'partial']);
      expect(requestKeys.slice(readStart).every(key => key === 'first-replacement')).toBe(true);
      expect(calls.filter(([method]) => method === 'POST')).toHaveLength(1);
    } finally {
      finishCancelStream();
      await sending;
      await session.dispose();
    }
  });

  it('offers a new Session when Cursor has deleted the retained Agent', async () => {
    const { session, send } = await openFixture('success', { resume: true, submitRefusal: {
      path: '/v1/agents/' + agentId + '/runs', status: 404, headers: {},
      body: { error: { code: 'agent_not_found', message: 'Agent not found' } },
    } });
    try {
      await expect(send('next', 'Continue')).resolves.toMatchObject({
        status: 'rejected', retryable: false, diagnostic: { code: 'AGENT_RESUME_PROVIDER_STATE_MISSING' },
      });
    } finally { await session.dispose(); }
  });

  it('leaves a refused key when recovering a retained reply', async () => {
    const { session, signal, refusedAccounts, requestKeys } = await openFixture('success', { pool: true, resume: true });
    const demand = { after: null, signal, retainedTurn: { turnId: 'earlier', agentTurnId: 'run-two' } };
    try {
      await expect(session.readCloudTranscript!(demand)).resolves.toMatchObject({
        status: 'unavailable', diagnostic: { code: 'connected_account_refused' },
      });
      expect(refusedAccounts).toEqual(['first']);
      await expect(session.readCloudTranscript!(demand)).resolves.toMatchObject({
        status: 'replay', events: [{ kind: 'transcript-message-committed', text: 'Recovered final reply' }],
      });
      expect(requestKeys).toEqual(['first', 'second']);
    } finally { await session.dispose(); }
  });

  it('recovers a finished run whose only result is its pull requests, and still refuses an empty one', async () => {
    const first = 'https://github.com/acme/project/pull/1';
    const second = 'https://github.com/acme/project/pull/2';
    for (const [urls, retainedText, expected] of [
      [[first, second], '', [first, second].map(url => [
        expect.stringMatching(/^cursor-pull-request:.+:run-two$/), `Agent pull requests\n${url}`,
      ] as const)],
      [[first], 'Done', [['run-two', 'Done'],
        [expect.stringMatching(/^cursor-pull-request:/), `Agent pull requests\n${first}`]]],
      [[], '', undefined],
    ] as const) {
      const { session, signal } = await openFixture('success', { resume: true, retainedText, pullRequests: { first: [], second: urls } });
      const demand = { after: null, signal, retainedTurn: { turnId: 'earlier', agentTurnId: 'run-two' } };
      try {
        const read = await session.readCloudTranscript!(demand);
        if (expected === undefined) {
          expect(read.status).toBe('unavailable');
          continue;
        }
        expect(read).toMatchObject({ status: 'replay', events: expected.map(([messageId, text]) => ({
          kind: 'transcript-message-committed', role: 'assistant', messageId, text,
        })) });
        // Each read names the same rows, so the host stores them once.
        const again = await session.readCloudTranscript!(demand);
        const ids = (value: typeof read) => value.status === 'replay'
          ? value.events.map(event => 'messageId' in event ? event.messageId : null) : null;
        expect(ids(again)).toEqual(ids(read));
      } finally { await session.dispose(); }
    }
  });

  it('leaves a refused key when checking a model update', async () => {
    const { session, refusedAccounts } = await openFixture('success', { pool: true });
    const update = {
      model: { value: 'another-hosted-model', updatedAtMs: 2, selectionSource: 'explicit' as const },
      mode: { value: null, updatedAtMs: 1 },
      permissionIntent: { value: null, updatedAtMs: 1 },
      options: {},
    };
    try {
      await expect(session.updateConfiguration!(update)).resolves.toMatchObject({
        status: 'unavailable', diagnostic: { code: 'provider_endpoint_auth_required' },
      });
      expect(refusedAccounts).toEqual(['first']);
      await expect(session.updateConfiguration!(update)).resolves.toMatchObject({ status: 'applied', changed: ['model'] });
    } finally { await session.dispose(); }
  });

  it('leaves a pool member in place when submission custody is unknown', async () => {
    const fixture = await openFixture('ambiguous', { pool: true });
    try {
      await fixture.send('first', 'Uncertain prompt');
      expect(fixture.events).toContainEqual(expect.objectContaining({ kind: 'input-custody-unknown' }));
      expect(fixture.refusedAccounts).toEqual([]);
      expect(fixture.submissions).toEqual(['Uncertain prompt']);
    } finally { await fixture.session.dispose(); }
  });

  it('uses the selected hosted model in both vendor submissions after one catalog read', async () => {
    const { session, calls, send } = await openFixture('success', { modelId: 'composer-2' });
    try {
      await expect(send('first', 'Start here')).resolves.toMatchObject({ status: 'admitted' });
      await expect(send('second', 'Continue here')).resolves.toMatchObject({ status: 'admitted' });
      expect(calls.filter(([method]) => method === 'POST')).toEqual([
        ['POST', '/v1/agents', { prompt: { text: 'Start here' }, env: { type: 'cloud', name: 'Named environment' }, model: { id: 'composer-2' } }],
        ['POST', '/v1/agents/' + agentId + '/runs', { prompt: { text: 'Continue here' }, model: { id: 'composer-2' } }],
      ]);
      expect(calls.filter(([, path]) => path === '/v1/models')).toEqual([['GET', '/v1/models', undefined]]);
    } finally {
      await session.dispose();
    }
  });

  it('offers hosted model parameters and sends the selected values on the exact Agent runs', async () => {
    const { session, calls, http, send, signal } = await openFixture('success', { modelId: 'composer-2', thinking: 'low' });
    const thinking = (value: string) => ({
      model: { value: 'composer-2', updatedAtMs: 1, selectionSource: 'explicit' as const },
      mode: { value: null, updatedAtMs: 1 }, permissionIntent: { value: null, updatedAtMs: 1 },
      options: { thinking: { value, updatedAtMs: 2 } },
    });
    try {
      await expect(CURSOR_PREFLIGHT_SESSION_CONTROLS.cloudModels.read({ http, signal })).resolves.toMatchObject([
        { id: 'composer-2', modelOptions: [{ id: 'thinking', name: 'Thinking', type: 'select',
          options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }] },
        { id: 'another-hosted-model' },
      ]);
      await expect(send('first', 'Start here')).resolves.toMatchObject({ status: 'admitted' });
      await expect(session.updateConfiguration?.({ ...thinking('high'), allowedTools: ['one-tool'] })).resolves
        .toMatchObject({ status: 'unsupported', diagnostic: { code: 'cloud_permission_policy_unsupported' } });
      await expect(session.updateConfiguration?.(thinking('high'))).resolves.toMatchObject({ status: 'applied' });
      await expect(session.updateConfiguration?.(thinking('unavailable'))).resolves.toMatchObject({
        status: 'rejected', diagnostic: { code: 'cursor_cloud_model_unavailable' },
      });
      await expect(send('second', 'Continue here')).resolves.toMatchObject({ status: 'admitted' });
      expect(calls.filter(([method]) => method === 'POST')).toEqual([
        ['POST', '/v1/agents', { prompt: { text: 'Start here' }, env: { type: 'cloud', name: 'Named environment' },
          model: { id: 'composer-2', params: [{ id: 'thinking', value: 'low' }] } }],
        ['POST', `/v1/agents/${agentId}/runs`, { prompt: { text: 'Continue here' },
          model: { id: 'composer-2', params: [{ id: 'thinking', value: 'high' }] } }],
      ]);
    } finally {
      await session.dispose();
    }
  });

  it('refuses an unavailable hosted parameter before submitting a request', async () => {
    const { session, calls, send } = await openFixture('success', { modelId: 'composer-2', thinking: 'unavailable' });
    try {
      await expect(send('first', 'Start here')).resolves.toMatchObject({
        status: 'rejected', diagnostic: { code: 'cursor_cloud_model_unavailable' },
      });
      expect(calls).toEqual([['GET', '/v1/models', undefined]]);
    } finally {
      await session.dispose();
    }
  });

  it('sends host-verified image bytes with create and ordinary follow-up', async () => {
    const image = { id: 'one', kind: 'localImage', path: 'image.png', mimeType: 'image/png' };
    const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a+5kAAAAASUVORK5CYII=';
    const { session, calls, send } = await openFixture('success', { inputFiles: {
      async readVerifiedImage(input) {
        return input.path === image.path ? { url: `data:image/png;base64,${data}`, mimeType: image.mimeType } : null;
      },
    } });
    try {
      const input = { v: 1, imageInputs: [image] };
      await expect(send('first', 'Describe the image', input)).resolves.toMatchObject({ status: 'admitted' });
      await expect(send('second', 'Describe it again', input)).resolves.toMatchObject({ status: 'admitted' });
      const images = [{ data, mimeType: 'image/png' }];
      expect(calls.filter(([method]) => method === 'POST')).toEqual([
        ['POST', '/v1/agents', { prompt: { text: 'Describe the image', images }, env: { type: 'cloud', name: 'Named environment' } }],
        ['POST', `/v1/agents/${agentId}/runs`, { prompt: { text: 'Describe it again', images } }],
      ]);
    } finally {
      await session.dispose();
    }
  });

  it('refuses an unverified image batch before it calls Cursor', async () => {
    const { session, calls, send } = await openFixture('success');
    try {
      await expect(send('first', 'Describe the image', { v: 1, imageInputs: [
        { id: 'one', kind: 'localImage', path: 'image.png', mimeType: 'image/png' },
      ] })).resolves.toMatchObject({ status: 'rejected', diagnostic: { code: 'browser_media_unavailable' } });
      expect(calls).toEqual([]);
    } finally {
      await session.dispose();
    }
  });

  it('creates a hosted Plan run and switches the next run to Agent on the same vendor Session', async () => {
    const { session, calls, send, observedModes } = await openFixture('success', { modeId: 'plan' });
    const mode = (value: string) => ({
      model: { value: null, updatedAtMs: 1 },
      mode: { value, updatedAtMs: 2 }, permissionIntent: { value: null, updatedAtMs: 1 }, options: {},
    });
    try {
      await expect(send('first', 'Draft a plan')).resolves.toMatchObject({ status: 'admitted' });
      expect(calls.find(([method]) => method === 'POST')?.[2]).toMatchObject({ mode: 'plan' });
      expect(observedModes[0]).toEqual({ modes: [{ id: 'agent', name: 'Agent' }, { id: 'plan', name: 'Plan' }] });
      expect(observedModes.at(-1)?.currentModeId).toBe('plan');
      await expect(session.updateConfiguration?.(mode('agent'))).resolves.toEqual({ status: 'applied', changed: ['mode'] });
      expect(observedModes.at(-1)?.currentModeId).toBe('plan');
      await expect(session.updateConfiguration?.(mode('native-only'))).resolves.toMatchObject({
        status: 'rejected', diagnostic: { code: 'cursor_cloud_mode_unavailable' },
      });
      await expect(send('second', 'Continue here')).resolves.toMatchObject({ status: 'admitted' });
      expect(observedModes.at(-1)?.currentModeId).toBe('agent');
      expect(calls.filter(([method]) => method === 'POST')).toEqual([
        ['POST', '/v1/agents', { prompt: { text: 'Draft a plan' }, env: { type: 'cloud', name: 'Named environment' }, mode: 'plan' }],
        ['POST', '/v1/agents/' + agentId + '/runs', { prompt: { text: 'Continue here' }, mode: 'agent' }],
      ]);
    } finally {
      await session.dispose();
    }
  });

  it('rejects a native-only mode before any hosted launch effect', async () => {
    await expect(openFixture('success', { modeId: 'native-only' })).rejects.toMatchObject({
      code: 'cursor_cloud_mode_unavailable', data: { effectAttempted: false },
    });
  });

  it('defers a model update during a hosted run opened without a configuration snapshot', async () => {
    const { session, send, firstRunObserved, finishCancelStream } = await openFixture('cancel-raced');
    const turn = send('first', 'Start here');
    try {
      await firstRunObserved;
      const update = {
        model: { value: 'another-hosted-model', updatedAtMs: 2, selectionSource: 'explicit' as const },
        mode: { value: null, updatedAtMs: 2 }, permissionIntent: { value: null, updatedAtMs: 2 }, options: {},
      };
      await expect(session.updateConfiguration?.({ ...update, allowedTools: ['read-file'] })).resolves.toMatchObject({
        status: 'unsupported', diagnostic: { code: 'cloud_permission_policy_unsupported' },
      });
      await expect(session.updateConfiguration?.(update)).resolves.toEqual({ status: 'deferred', changed: ['model'] });
    } finally {
      finishCancelStream();
      await turn;
      await session.dispose();
    }
  });

  it.each([
    { modelCatalogStatus: 200, code: 'cursor_cloud_model_unavailable' },
    { modelCatalogStatus: 403, code: 'provider_endpoint_auth_required' },
  ])('refuses a hosted model whose catalog denies selection ($modelCatalogStatus)', async ({ modelCatalogStatus, code }) => {
    const { session, calls, send } = await openFixture('success', { modelId: 'native-only', modelCatalogStatus });
    try {
      await expect(send('first', 'Start here')).resolves.toMatchObject({ status: 'rejected', diagnostic: { code } });
      expect(calls).toEqual([['GET', '/v1/models', undefined]]);
    } finally {
      await session.dispose();
    }
  });

  it('updates the next Cloud run model and preserves the admitted choice on refusal', async () => {
    const { session, calls, send } = await openFixture('success', { modelId: 'composer-2' });
    const model = (value: string, updatedAtMs: number) => ({
      model: { value, updatedAtMs, selectionSource: 'explicit' as const },
      mode: { value: null, updatedAtMs: 1 }, permissionIntent: { value: null, updatedAtMs: 1 }, options: {},
    });
    try {
      await expect(send('first', 'Start here')).resolves.toMatchObject({ status: 'admitted' });
      await expect(session.updateConfiguration?.(model('another-hosted-model', 2))).resolves.toMatchObject({ status: 'applied', changed: ['model'] });
      await expect(session.updateConfiguration?.(model('native-only', 3))).resolves.toMatchObject({ status: 'rejected', diagnostic: { code: 'cursor_cloud_model_unavailable' } });
      await expect(send('second', 'Continue here')).resolves.toMatchObject({ status: 'admitted' });
      expect(calls.filter(([method]) => method === 'POST').map(([, , body]) => body)).toMatchObject([
        { model: { id: 'composer-2' } }, { model: { id: 'another-hosted-model' } },
      ]);
    } finally {
      await session.dispose();
    }
  });

  it('resumes a run with its opaque cursor and continues on the same Agent without submitting twice', async () => {
    const { session, calls, submissions, events, send, firstRunUsage } = await openFixture('success');
    await expect(send('first', 'Start here')).resolves.toEqual({ status: 'admitted' });
    await expect(send('second', 'Continue here')).resolves.toEqual({ status: 'admitted' });
    await firstRunUsage;
    expect(calls).toEqual([
      ['GET', '/v1/environments/saved-one', undefined],
      ['POST', '/v1/agents', { prompt: { text: 'Start here' }, env: { type: 'cloud', name: 'Named environment' } }],
      ['stream', '/v1/agents/' + agentId + '/runs/run-one/stream', undefined],
      ['stream', '/v1/agents/' + agentId + '/runs/run-one/stream', 'opaque~first'],
      ['GET', '/v1/agents/' + agentId + '/usage?runId=run-one', undefined],
      ['POST', '/v1/agents/' + agentId + '/runs', { prompt: { text: 'Continue here' } }],
      ['stream', '/v1/agents/' + agentId + '/runs/run-two/stream', undefined],
      ['GET', '/v1/agents/' + agentId + '/runs/run-two', undefined],
      ['GET', '/v1/agents/' + agentId + '/usage?runId=run-two', undefined],
    ]);
    cloudProviderConformance.providerThread(events, agentId);
    cloudProviderConformance.admittedPrompt(events, submissions, 'first', 'Start here');
    cloudProviderConformance.admittedPrompt(events, submissions, 'second', 'Continue here');
    cloudProviderConformance.noPromptEcho(events, 'Start here');
    expect(events.filter(event => event.kind === 'message-delta')).toMatchObject([{ text: 'Hello 🌍' }, { text: ' again' }]);
    const messages = events.filter(event => event.kind === 'transcript-message-committed');
    expect(messages).toMatchObject([
      { text: 'https://cursor.com/agents/fixture' },
      { turnId: 'first', text: 'Hello 🌍 again' }, { turnId: 'second', text: 'Recovered final reply' },
    ]);
    expect(messages[0]).not.toHaveProperty('turnId');
    cloudProviderConformance.terminal(events, 'first', 'turn-complete');
    cloudProviderConformance.terminal(events, 'second', 'turn-complete');
    expect(events.filter(event => event.kind === 'usage-observed')).toMatchObject([{ turnId: 'first' }]);
    await session.dispose();
  });
  it('reconnects after progress and asks for the run when the stream ends without its result', async () => {
    const { session, cursors, events, send } = await openFixture('stalled');
    try {
      await expect(send('first', 'Start here')).resolves.toEqual({ status: 'admitted' });
      cloudProviderConformance.reconnectAfterProgress(cursors, 'opaque~first');
      cloudProviderConformance.terminal(events, 'first', 'turn-complete');
      expect(events.filter(event => event.kind === 'transcript-message-committed' && event.messageId === 'run-one'))
        .toMatchObject([{ turnId: 'first', text: 'Hello 🌍\n\nRecovered stalled reply' }]);
    } finally {
      await session.dispose();
    }
  });

  it.each(['same publisher', 'reopened publisher', 'cold read'])('shows each pull request once (%s)', async publisher => {
    const firstUrl = 'https://github.com/example/project/pull/12';
    const newUrl = 'https://github.com/example/project/pull/27';
    const cold = publisher === 'cold read';
    const fixture = await openFixture('success', {
      pullRequests: { first: cold ? [] : [firstUrl], second: [firstUrl, newUrl] },
      ...(cold ? { retainedText: '' } : {}),
    });
    const rows = new Map<string, { sequence: number; text: string }>();
    const lookedUpLocalIds: string[] = [];
    const openTranscript = () => {
      const transcript: RuntimeTranscriptProjectionSession = {
        sessionId: 'session',
        async readCommittedCloudReplySequence(localId) {
          lookedUpLocalIds.push(localId);
          return rows.get(localId)?.sequence;
        },
        async enqueueAgentMessageCommitted(_provider, body, { localId }) {
          if (body.type !== 'message') throw new Error('Expected assistant text');
          if (rows.has(localId)) throw new Error('An existing ID cannot be rewritten with a new observation time');
          const sequence = rows.size + 1;
          rows.set(localId, { sequence, text: body.message });
          return { persisted: true, delivered: true, committedSequence: sequence };
        },
      };
      prepareCloudTranscriptProjection({ session: transcript, provider: 'cursor' });
      return transcript;
    };
    let transcript = openTranscript();
    let project = createRuntimeTranscriptProjector();
    const commit = async (events: readonly AgentSessionRuntimeEvent[]) => {
      for (const event of events) {
        if (event.kind === 'transcript-message-committed') {
          await project({ session: transcript, provider: 'cursor', event, admission: { signal: fixture.signal, requireDelivery: true } });
        }
      }
    };
    const shownLinks = () => [...rows.values()].flatMap(({ text }) => text.split('\n').filter(line => line.startsWith('https://github.com/')));
    try {
      await expect(fixture.send('first', 'Open a pull request')).resolves.toEqual({ status: 'admitted' });
      cloudProviderConformance.terminal(fixture.events, 'first', 'turn-complete');
      await commit(fixture.events);
      expect(shownLinks()).toEqual(cold ? [] : [firstUrl]);

      if (cold) {
        const previous = fixture.events.length;
        await expect(fixture.send('second', 'Open two pull requests')).resolves.toEqual({ status: 'admitted' });
        cloudProviderConformance.terminal(fixture.events, 'second', 'turn-complete');
        const live = fixture.events.slice(previous);
        const firstLink = live.find(event => event.kind === 'transcript-message-committed' && event.text.includes(firstUrl));
        const started = live.find(event => event.kind === 'turn-start');
        const identity = fixture.events.find(event => event.kind === 'provider-session-id');
        if (!firstLink || !started?.agentTurnId || !identity) throw new Error('Expected the accepted run and its first link');
        await commit([firstLink]);
        expect(shownLinks()).toEqual([firstUrl]);
        await fixture.session.dispose();
        const reopened = await fixture.reopen(identity.providerSessionId);
        transcript = openTranscript();
        project = createRuntimeTranscriptProjector();
        try {
          const demand = { after: null, signal: fixture.signal, retainedTurn: { turnId: started.turnId, agentTurnId: started.agentTurnId } };
          const read = await reopened.readCloudTranscript!(demand);
          if (read.status !== 'replay') throw new Error('Expected a retained result');
          await commit(read.events);
        } finally { await reopened.dispose(); }
      } else if (publisher === 'reopened publisher') {
        const observedIdentity = fixture.events.find(event => event.kind === 'provider-session-id');
        if (!observedIdentity) throw new Error('Expected the accepted Cursor Agent identity');
        await fixture.session.dispose();
        const reopened = await fixture.reopen(observedIdentity.providerSessionId);
        transcript = openTranscript();
        project = createRuntimeTranscriptProjector();
        const events: AgentSessionRuntimeEvent[] = [];
        const subscription = reopened.watch(event => events.push(event));
        try {
          await expect(reopened.send({ inputIds: ['second'], input: { text: 'Open another pull request' },
            delivery: { kind: 'newTurn', turnId: 'second' } })).resolves.toEqual({ status: 'admitted' });
          cloudProviderConformance.terminal(events, 'second', 'turn-complete');
          await commit(events);
        } finally {
          subscription.dispose();
          await reopened.dispose();
        }
      } else {
        const previous = fixture.events.length;
        await expect(fixture.send('second', 'Open another pull request')).resolves.toEqual({ status: 'admitted' });
        cloudProviderConformance.terminal(fixture.events, 'second', 'turn-complete');
        await commit(fixture.events.slice(previous));
      }
      expect(shownLinks()).toEqual([firstUrl, newUrl]);
      expect(lookedUpLocalIds).not.toContain('run-one');
      expect(lookedUpLocalIds).not.toContain('run-two');
    } finally { await fixture.session.dispose(); }
  });

  it('takes up the accepted run on a reopened session and receives its answer through the stream', async () => {
    const fixture = await openFixture('reopened-stream');
    const original = fixture.send('first', 'Start here');
    try {
      await fixture.streamWaiting;
      const accepted = fixture.events.find(event => event.kind === 'turn-start');
      const thread = fixture.events.find(event => event.kind === 'provider-session-id');
      if (!accepted?.turnId || !accepted.agentTurnId || !thread?.providerSessionId) {
        throw new Error('Expected the vendor acceptance to produce the Agent and both turn IDs');
      }
      await fixture.session.dispose();
      await original;

      const reopened = await fixture.reopen(thread.providerSessionId);
      const events: AgentSessionRuntimeEvent[] = [];
      const unsubscribe = reopened.watch(event => events.push(event));
      try {
        reopened.takeUpCloudTurn!({ turnId: accepted.turnId, agentTurnId: accepted.agentTurnId });
        const runPath = '/v1/agents/' + thread.providerSessionId + '/runs/' + accepted.agentTurnId;
        await vi.waitFor(() => expect(fixture.calls.filter(([method]) => method === 'stream')).toEqual([
          ['stream', runPath + '/stream', undefined], ['stream', runPath + '/stream', undefined],
        ]));
        Object.assign(fixture.vendorRun, { status: 'FINISHED', result: 'Answer after reopening' });
        fixture.finishCancelStream();
        await vi.waitFor(() => cloudProviderConformance.terminal(events, 'first', 'turn-complete'));

        expect(events.filter(event => event.kind === 'transcript-message-committed')).toMatchObject([
          { turnId: 'first', messageId: accepted.agentTurnId, text: 'Partial reply\n\nAnswer after reopening' },
        ]);
        expect(fixture.submissions).toEqual(['Start here']);
        expect(fixture.calls.filter(([method, path]) => method === 'GET' && path === runPath)).toEqual([]);
      } finally {
        unsubscribe.dispose();
        await reopened.dispose();
      }
    } finally {
      await fixture.session.dispose();
      await original;
    }
  });

  it.each([
    ['FINISHED', 'turn-complete'], ['CANCELLED', 'turn-cancelled'], ['ERROR', 'turn-failed'],
  ] as const)('keeps a run open after its stream went quiet and ends it with its own status (%s)', async (status, terminal) => {
    const { session, events, send, signal, vendorRun, calls, firstRunUsage } = await openFixture('unfinished');
    const ends = () => events.filter(event => event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled');
    try {
      await expect(send('first', 'Start here')).resolves.toEqual({ status: 'admitted' });
      expect(session.cloudTranscriptReadingIntervalMs).toBeGreaterThan(0);
      expect(ends()).toEqual([]);
      await expect(send('second', 'Not yet')).resolves.toMatchObject({ status: 'rejected', diagnostic: { code: 'turn_in_progress' } });
      await expect(session.readCloudTranscript!({ after: null, signal })).resolves.toMatchObject({ status: 'replay', events: [] });

      vendorRun.refusal = { status: 429, headers: { 'retry-after': '30' } };
      await expect(session.readCloudTranscript!({ after: null, signal })).resolves.toMatchObject({ status: 'unavailable', retryAfterMs: 30_000 });
      expect(events.at(-1)).toMatchObject({ kind: 'turn-progress', turnId: 'first', retry: { reason: 'rate_limited' } });
      expect(ends()).toEqual([]);

      // A refused key keeps the same run available for another read.
      vendorRun.refusal = { status: 401, headers: {} };
      await expect(session.readCloudTranscript!({ after: null, signal })).resolves.toMatchObject({ status: 'unavailable', diagnostic: { code: 'credential_unavailable' } });
      expect(ends()).toEqual([]);

      delete vendorRun.refusal;
      Object.assign(vendorRun, { status, result: 'The answer after the quiet time' });
      await session.readCloudTranscript!({ after: null, signal });
      await session.readCloudTranscript!({ after: null, signal });
      cloudProviderConformance.terminal(events, 'first', terminal);
      expect(events.filter(event => event.kind === 'transcript-message-committed' && event.messageId === 'run-one'))
        .toMatchObject([{ turnId: 'first', text: 'Hello 🌍\n\nThe answer after the quiet time' }]);
      await firstRunUsage;
      expect(events.filter(event => event.kind === 'usage-observed')).toMatchObject([{ turnId: 'first' }]);
      expect(calls.filter(([method, path]) => method === 'GET' && path.endsWith('/runs/run-one'))).toHaveLength(5);
    } finally {
      await session.dispose();
    }
  });

  it('preserves the stream reason when Cursor confirms the run failed', async () => {
    const { session, events, send } = await openFixture('failed-with-stream-error');
    try {
      await expect(send('first', 'Start here')).resolves.toEqual({ status: 'admitted' });
      cloudProviderConformance.terminal(events, 'first', 'turn-failed');
      expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-failed', turnId: 'first',
        diagnostic: expect.objectContaining({ message: 'Cursor lost access to this repository' }) }));
      expect(events).toContainEqual(expect.objectContaining({ kind: 'transcript-message-committed', turnId: 'first',
        role: 'assistant', text: 'Cursor lost access to this repository' }));
    } finally {
      await session.dispose();
    }
  });

  it('uses the next pool account on the next Stop after Cursor refuses the key', async () => {
    const { session, send, vendorRun, refusedAccounts, calls, requestKeys, cancelPath } =
      await openFixture('unfinished', { pool: true });
    const cancelKeys = () => calls.flatMap(([method, path], index) =>
      method === 'POST' && path === cancelPath ? [requestKeys[index]] : []);
    try {
      await expect(send('first', 'Start here')).resolves.toEqual({ status: 'admitted' });
      vendorRun.refusal = { status: 401, code: 'invalid_api_key', headers: {} };

      await expect(session.cancel!({ turnId: 'first', reason: 'user' })).resolves.toMatchObject({
        status: 'unavailable', diagnostic: { code: 'provider_endpoint_auth_required' },
      });
      expect(cancelKeys()).toHaveLength(1);
      expect(refusedAccounts).toEqual(['first']);

      await expect(session.cancel!({ turnId: 'first', reason: 'user' })).resolves.toMatchObject({
        status: 'requested', providerStopAccepted: true,
      });
      expect(cancelKeys()).toEqual(['first', 'second']);
    } finally {
      await session.dispose();
    }
  });

  it('still stops a run after its stream went quiet', async () => {
    const { session, events, send, signal, vendorRun, calls, cancelPath } = await openFixture('unfinished');
    try {
      await expect(send('first', 'Start here')).resolves.toEqual({ status: 'admitted' });
      await expect(session.cancel!({ turnId: 'first', reason: 'user' })).resolves.toEqual({ status: 'requested', turnId: 'first', providerStopAccepted: true });
      expect(calls.filter(([method, path]) => method === 'POST' && path === cancelPath)).toHaveLength(1);
      vendorRun.status = 'CANCELLED';
      await session.readCloudTranscript!({ after: null, signal });
      cloudProviderConformance.terminal(events, 'first', 'turn-cancelled');
    } finally {
      await session.dispose();
    }
  });

  it('ends a run that Cursor no longer knows', async () => {
    const { session, events, send, signal, vendorRun } = await openFixture('unfinished');
    try {
      await expect(send('first', 'Start here')).resolves.toEqual({ status: 'admitted' });
      vendorRun.refusal = { status: 404, headers: {} };
      await session.readCloudTranscript!({ after: null, signal });
      cloudProviderConformance.terminal(events, 'first', 'turn-failed');
    } finally {
      await session.dispose();
    }
  });

  it('goes on with a run that was open when Home restarted', async () => {
    const { session, events, signal, vendorRun } = await openFixture('unfinished', { resume: true });
    try {
      session.takeUpCloudTurn!({ turnId: 'first', agentTurnId: 'run-one' });
      expect(events).toMatchObject([{ kind: 'turn-start', startedBy: 'provider', turnId: 'first', agentTurnId: 'run-one' }]);
      await session.readCloudTranscript!({ after: null, signal });
      expect(events).toHaveLength(1);
      Object.assign(vendorRun, { status: 'FINISHED', result: 'The answer after the restart' });
      await vi.waitFor(async () => {
        await session.readCloudTranscript!({ after: null, signal });
        cloudProviderConformance.terminal(events, 'first', 'turn-complete');
      });
      expect(events).toContainEqual(expect.objectContaining({ kind: 'transcript-message-committed', messageId: 'run-one', text: 'The answer after the restart' }));
    } finally {
      await session.dispose();
    }
  });

  it.each([
    { path: '/v1/agents', followUp: false },
    { path: '/v1/agents/' + agentId + '/runs', followUp: true },
  ])('preserves a typed Cursor refusal at $path without copying credentials', async ({ path, followUp }) => {
    const { session, calls, send } = await openFixture('success', { submitRefusal: {
      path,
      body: { error: { code: 'validation_error', message: '[invalid_argument] Error\nAuthorization: Bearer synthetic-credential', context: 'private' } },
      headers: { 'x-request-id': 'req-cloud-123', authorization: 'Bearer another-synthetic-credential' },
    } });
    try {
      if (followUp) await expect(send('first', 'Start here')).resolves.toEqual({ status: 'admitted' });
      const result = await send('refused', 'Refuse this prompt');
      expect(result).toMatchObject({ status: 'rejected', diagnostic: {
        code: 'provider_request_rejected', severity: 'error',
        details: { httpStatus: 400, requestId: 'req-cloud-123', vendorCode: 'validation_error' },
      } });
      if (result.status !== 'rejected') throw new Error('Expected the prompt submission refusal');
      expect(result.diagnostic.message).toContain('[invalid_argument] Error');
      expect(result.diagnostic.details).toEqual({ httpStatus: 400, requestId: 'req-cloud-123', vendorCode: 'validation_error' });
      expect(JSON.stringify(result)).not.toContain('synthetic-credential');
      expect(calls.filter(([method, target]) => method === 'POST' && target === path)).toHaveLength(1);
    } finally {
      await session.dispose();
    }
  });

  it('says a prompt was not sent when Cursor refuses the connection', async () => {
    const { session, send } = await openFixture('refused');
    try {
      await expect(send('first', 'Start here')).resolves.toMatchObject({ status: 'rejected', diagnostic: { code: 'cloud_agent_unreachable' } });
      await expect(send('second', 'Start here')).resolves.toEqual({ status: 'admitted' });
    } finally {
      await session.dispose();
    }
  });

  it.each(['connection lost', 'upstream unavailable'] as const)('reports an ambiguous POST without resending: %s', async (outcome) => {
    const { session, submissions, events, send, signal } = await openFixture('ambiguous',
      outcome === 'connection lost' ? undefined : { submitRefusal: {
        path: '/v1/agents', status: 503, headers: {},
        body: { error: { code: 'service_unavailable', requestId: 'req-cloud-503', message: 'private upstream message' } },
      } });
    try {
      await expect(send('first', 'Start here')).resolves.toEqual({ status: 'admitted' });
      await session.readCloudTranscript!({ after: null, signal });
      cloudProviderConformance.ambiguousSubmit(events, submissions, 'first', 'Start here');
      if (outcome === 'upstream unavailable') {
        expect(events).toContainEqual(expect.objectContaining({
          kind: 'input-custody-unknown', issue: expect.objectContaining({
            code: 'cursor_cloud_http_failed',
            details: { httpStatus: 503, requestId: 'req-cloud-503', vendorCode: 'service_unavailable', firstConversationMayStillBeRunning: true },
          }),
        }));
        expect(JSON.stringify(events)).not.toContain('private upstream message');
      }
    } finally {
      await session.dispose();
    }
  });

  it.each(['create', 'resume'] as const)('reports the scope of a lost %s receipt before a new send', async (kind) => {
    const { session, calls, submissions, events, send } = await openFixture('ambiguous', { resume: kind === 'resume' });
    try {
      await expect(send('first', 'Start here')).resolves.toEqual({ status: 'admitted' });
      expect(submissions).toEqual(['Start here']);
      const uncertain = events.find(event => event.kind === 'input-custody-unknown');
      expect(uncertain?.issue.message?.includes('second conversation')).toBe(kind === 'create');

      await expect(send('second', 'Different message')).resolves.toEqual({ status: 'admitted' });
      const path = kind === 'create' ? '/v1/agents' : `/v1/agents/${agentId}/runs`;
      expect(calls.filter(([method]) => method === 'POST').map(([, target]) => target)).toEqual([path, path]);
      expect(submissions).toEqual(['Start here', 'Different message']);
    } finally {
      await session.dispose();
    }
  });

  it('reads a finished run in the background when its open stream goes silent', async () => {
    const { session, calls, submissions, events, send, streamWaiting, finishCancelStream, vendorRun } = await openFixture('held-stream');
    const runPath = '/v1/agents/' + agentId + '/runs/run-one';
    const lifetime = new AbortController();
    const observation = createCloudTranscriptObservation({
      lifetime: lifetime.signal,
      committedLocalIds: new Set(),
      projectReplayEvent: async () => true,
      observeTerminalTurn: () => {},
      readCloudTranscript: params => session.readCloudTranscript!(params),
    });
    let following: Promise<void> | undefined;
    vi.useFakeTimers();
    const sending = send('first', 'Start here');
    try {
      await streamWaiting;
      const interval = session.cloudTranscriptReadingIntervalMs!;
      following = observation.followTurn(interval, lifetime.signal, error => { throw error; });
      await vi.advanceTimersByTimeAsync(interval);
      expect(calls.filter(([method, path]) => method === 'GET' && path === runPath)).toEqual([]);

      vendorRun.status = 'FINISHED';
      vendorRun.result = 'First answer';
      await vi.advanceTimersByTimeAsync(interval * 2);
      cloudProviderConformance.terminal(events, 'first', 'turn-complete');
      await expect(sending).resolves.toEqual({ status: 'admitted' });
      await expect(send('second', 'Next question')).resolves.toEqual({ status: 'admitted' });
      cloudProviderConformance.terminal(events, 'second', 'turn-complete');
      const replies = events.flatMap(event => event.kind === 'transcript-message-committed'
        && (event.messageId === 'run-one' || event.messageId === 'run-two') ? [event.text] : []);
      expect(replies).toEqual(['Partial reply\n\nFirst answer', 'Recovered final reply']);
      expect(submissions).toEqual(['Start here', 'Next question']);
      expect(calls.filter(([method, path]) => method === 'GET' && path === runPath)).toHaveLength(1);
    } finally {
      lifetime.abort();
      await following;
      vi.useRealTimers();
      finishCancelStream();
      await sending;
      await session.dispose();
    }
  });

  it('refuses to observe or cancel a receipt with a dot-segment run ID', async () => {
    const { session, calls, submissions, events, send } = await openFixture('invalid-run');
    try {
      await expect(send('first', 'Start here')).resolves.toEqual({ status: 'admitted' });
      cloudProviderConformance.ambiguousSubmit(events, submissions, 'first', 'Start here');
      expect(calls.map(([method]) => method)).toEqual(['GET', 'POST']);
    } finally {
      await session.dispose();
    }
  });

  it.each([
    { scenario: 'finished', status: 'FINISHED', terminal: { kind: 'turn-complete' } },
    { scenario: 'failed', status: 'ERROR', terminal: { kind: 'turn-failed' } },
    { scenario: 'cancelled in Cursor', status: 'CANCELLED', terminal: { kind: 'turn-cancelled', cause: 'providerCancelled' } },
    { scenario: 'Home reopened', status: 'FINISHED', terminal: { kind: 'turn-complete' } },
    { scenario: 'overlapping read', status: 'FINISHED', terminal: { kind: 'turn-complete' } },
    { scenario: 'still running', status: 'RUNNING', terminal: { kind: 'turn-complete' } },
    { scenario: 'read failed', status: 'FINISHED', terminal: { kind: 'turn-complete' } },
    { scenario: 'Stop accepted', status: 'RUNNING', terminal: { kind: 'turn-cancelled', cause: 'providerCancelled' } },
  ])('delivers the vendor outcome through the native Session after Stop ($scenario)', async ({ scenario, status, terminal }) => {
    const { session, reopen, vendorRun, signal, calls, cancelPath } = await openFixture('unfinished');
    let active = session;
    const coreEvents: AgentSessionRuntimeEvent[] = [];
    function bindCore() {
      const cursor = active;
      const { operations } = createNativeAgentSessionOperations({
        host: {
          logger: { debug() {}, infoFile() {}, warn() {} },
          classifyRuntimeIssue: ({ emittedAtMs }) => ({
            v: 1, scope: 'primary_session', status: 'failed', code: 'agent_session_error',
            source: 'agent_session_error', occurredAt: emittedAtMs,
          }),
        },
        session: cursor,
        expectedSessionId: 'session',
        conversation: { signal, delivery: ['newTurn'], cancellation: { declared: true, cancel: request => cursor.cancel!(request) } },
      });
      operations.subscribeRuntimeEvents(event => coreEvents.push(event));
      return operations;
    }
    let ops = bindCore();
    const completion = () => ops.waitForTurnCompletion().catch(() => undefined);
    const observe = () => active.readCloudTranscript!({ after: null, signal });
    const first = () => coreEvents.filter(event => 'turnId' in event && event.turnId === 'first');
    const ends = () => first().filter(event => event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled');
    try {
      await ops.sendTurnPrompt('First question', { localId: 'input-one', turnId: 'first' });
      const opened = first().find(event => event.kind === 'turn-start');
      expect(opened).toMatchObject({ agentTurnId: 'run-one' });
      expect(ends()).toEqual([]);
      if (scenario === 'Home reopened') {
        await ops.resetOrDisposeRuntime('runtime_recovery');
        coreEvents.length = 0;
        active = await reopen();
        ops = bindCore();
        // The Home publisher takes up the accepted provider turn before waiting for its end.
        ops.beginTurnLifecycle();
        ops.takeUpCloudTurn!({ turnId: 'first', agentTurnId: opened!.agentTurnId! });
      }
      const ended = completion();
      vendorRun.status = status;
      vendorRun.result = 'First answer';
      vendorRun.cancelConflict = scenario !== 'Stop accepted';
      if (scenario === 'read failed') vendorRun.refusal = { status: 503, headers: {} };
      const stop = ops.cancelTurn('user');
      if (scenario === 'overlapping read') {
        await Promise.all([stop, observe()]);
      } else if (scenario === 'read failed' || scenario === 'still running') {
        await expect(stop).rejects.toMatchObject({ code: scenario === 'read failed'
          ? 'cursor_cloud_http_failed' : 'cursor_cloud_cancel_unconfirmed' });
        expect(ends()).toEqual([]);
        vendorRun.refusal = undefined;
        vendorRun.status = 'FINISHED';
        await observe();
      } else {
        await stop;
      }
      if (scenario === 'Stop accepted') {
        expect(ends()).toEqual([]);
        vendorRun.status = 'CANCELLED';
        await observe();
      }
      expect(ends()).toEqual([expect.objectContaining(terminal)]);
      await ended;
      await ops.cancelTurn('user');
      await observe();
      expect(ends()).toHaveLength(1);
      expect(first().filter(event => event.kind === 'transcript-message-committed' && event.messageId === 'run-one'))
        .toEqual([expect.objectContaining({ text: scenario === 'Home reopened' ? 'First answer' : 'Hello 🌍\n\nFirst answer' })]);
      expect(calls.filter(([method, path]) => method === 'POST' && path === cancelPath)).toHaveLength(1);

      ops.beginTurnLifecycle();
      await ops.sendTurnPrompt('Next question', { localId: 'input-two', turnId: 'second' });
      expect(coreEvents).toContainEqual(expect.objectContaining({
        kind: 'transcript-message-committed', messageId: 'run-two', text: 'Recovered final reply', turnId: 'second',
      }));
    } finally {
      await ops.resetOrDisposeRuntime('runtime_recovery');
    }
  });

  it.each([
    ['cancel', { status: 'requested', turnId: 'first', providerStopAccepted: true }, 'turn-cancelled'],
    ['cancel-raced', { status: 'requested', turnId: 'first' }, 'turn-complete'],
    ['cancel-uncertain', { status: 'unavailable', diagnostic: { code: 'cursor_cloud_cancel_unconfirmed' } }, 'turn-complete'],
  ] as const)('uses only the admitted run for explicit Stop (%s)', async (outcome, result, terminal) => {
    const { session, calls, submissions, events, send, firstRunObserved, finishCancelStream, cancelPath, vendorRun } = await openFixture(outcome);
    let sending: ReturnType<typeof send> | undefined;
    try {
      expect(session.explicitTurnCancellationSupported).toBeUndefined();
      expect(session.cloudStopTargetsRun).toBe(true);
      expect(session.inFlightSteerSupported).toBe(false);
      expect(session.cancel).toBeTypeOf('function');
      const cancel = session.cancel!.bind(session);
      await expect(cancel({ turnId: 'first', reason: 'user' })).resolves.toEqual({ status: 'notRunning' });
      expect(calls).toEqual([]);
      sending = send('first', 'Start here');
      await expect(cancel({ turnId: 'first', reason: 'user' })).resolves.toEqual({ status: 'notRunning' });
      await firstRunObserved;
      await expect(cancel({ turnId: 'another-turn', reason: 'user' })).resolves.toEqual({ status: 'notRunning' });
      await expect(cancel({ turnId: 'first', reason: 'sessionDispose' })).resolves.toEqual({ status: 'unsupported' });
      if (outcome === 'cancel-raced') vendorRun.status = 'FINISHED';
      await expect(cancel({ turnId: 'first', reason: 'user' })).resolves.toMatchObject(result);
      if (outcome !== 'cancel-raced') expect(events.filter(event => event.kind === 'turn-complete' || event.kind === 'turn-cancelled')).toEqual([]);
      finishCancelStream();
      await expect(sending).resolves.toEqual({ status: 'admitted' });
      cloudProviderConformance.terminal(events, 'first', terminal);
      if (terminal === 'turn-cancelled') {
        expect(events.find(event => event.kind === 'turn-cancelled')).toMatchObject({ agentTurnId: 'run-one', cause: 'providerCancelled' });
      }
      await expect(cancel({ turnId: 'first', reason: 'user' })).resolves.toEqual({ status: 'notRunning' });
      await expect(session.send({ inputIds: ['steer'], input: { text: 'Change direction' },
        delivery: { kind: 'steer', turnId: 'first' } })).resolves.toMatchObject({ status: 'rejected' });
      cloudProviderConformance.admittedPrompt(events, submissions, 'first', 'Start here');
      expect(calls).toEqual([
        ['GET', '/v1/environments/saved-one', undefined],
        ['POST', '/v1/agents', { prompt: { text: 'Start here' }, env: { type: 'cloud', name: 'Named environment' } }],
        ['stream', '/v1/agents/' + agentId + '/runs/run-one/stream', undefined],
        ['POST', cancelPath, undefined],
        ...(outcome === 'cancel-raced' ? [['GET', cancelPath.slice(0, -'/cancel'.length), undefined]] : []),
        ['GET', '/v1/agents/' + agentId + '/usage?runId=run-one', undefined],
      ]);
    } finally {
      finishCancelStream();
      await sending;
      await session.dispose();
    }
  });
});
