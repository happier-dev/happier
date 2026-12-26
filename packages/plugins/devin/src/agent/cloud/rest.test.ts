import type { AgentSessionRuntimeContext, AgentSessionRuntimeEvent, AgentSessionSendRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import { afterEach, expect, it, vi } from 'vitest';

import { cloudProviderConformance } from '../../../../../plugin-sdk/src/testing/cloudProviderConformance.js';

import { createDevinCloudRuntime } from './runtime.js';
import { DEVIN_REST_PURPOSE } from './selection.js';

const followUp = {
    inputIds: ['follow-up'],
    input: { text: 'Continue this session' },
    delivery: { kind: 'newTurn', turnId: 'follow-up' },
} satisfies AgentSessionSendRequest;

const promptSubmittedAt = 1700000009;
afterEach(() => {
    vi.useRealTimers();
});

async function createSessionFixture({ echoPrompt = false, outcome }: {
    echoPrompt?: boolean;
    outcome?: 'ambiguous' | 'stalled';
} = {}) {
    const sessionId = 'devin-retained';
    const orgId = 'org-fixture';
    const base = `/v3/organizations/${orgId}/sessions`;
    const prUrl = 'https://github.com/fixture/project/pull/42';
    const session = {
        session_id: sessionId,
        org_id: orgId,
        url: 'https://app.devin.ai/sessions/devin-retained',
        status: 'running',
        tags: [],
        created_at: 1700000000,
        updated_at: 1700000010,
        acus_consumed: 1.25,
        pull_requests: [{ pr_url: prUrl, pr_state: 'open' }],
    };
    let statusDetail = 'finished';
    let failure: 'connection' | Readonly<{ status: number; headers: Record<string, string> }> | null = null;
    const calls: Array<Readonly<{ path: string; method: string; body: unknown }>> = [];
    const submissions: string[] = [];
    const historyCursors: (string | null)[] = [];
    const http = createPluginHttpFixture({
        async request(request) {
            const url = new URL(request.url);
            const path = url.pathname + url.search;
            const body = request.body ? JSON.parse(new TextDecoder().decode(request.body)) : undefined;
            calls.push({ path, method: request.method ?? 'GET', body });
            expect(url.origin).toBe('https://api.devin.ai');
            expect(request.redirect).toBe('error');
            expect(request.headers).toHaveProperty('authorization', 'Bearer fixture');
            let value: unknown;
            if (failure === 'connection') throw new TypeError('fetch failed');
            if (failure) return { ...failure, body: new Uint8Array(), finalUrl: request.url };
            if (request.method === 'POST' && path === base) {
                if (typeof body?.prompt === 'string') submissions.push(body.prompt);
                if (outcome === 'ambiguous') throw new Error('Connection lost after request body');
                value = { ...session, status: 'new' };
            } else if (request.method === 'POST' && path === `${base}/${sessionId}/messages`) {
                value = session;
            } else if (request.method === 'GET' && path === `${base}/${sessionId}`) {
                value = { ...session, status_detail: statusDetail };
            } else if (request.method === 'GET' && url.pathname === `${base}/${sessionId}/messages` && outcome === 'stalled') {
                historyCursors.push(url.searchParams.get('after'));
                if (historyCursors.length > 2) throw new Error('Unexpected request after a repeated cursor');
                value = { items: [], end_cursor: 'vendor-page', has_next_page: true };
            } else if (request.method === 'GET' && path === `${base}/${sessionId}/messages`) {
                value = { items: [], end_cursor: 'previous+cursor', has_next_page: false };
            } else if (request.method === 'GET' && path === `${base}/${sessionId}/messages?after=previous%2Bcursor`) {
                value = {
                    items: [
                        ...(echoPrompt ? [
                            { event_id: 'older-prompt', source: 'user', message: followUp.input.text, created_at: promptSubmittedAt - 1, origin: 'webapp' },
                        ] : []),
                        { event_id: 'event-1', source: 'user', message: followUp.input.text, created_at: promptSubmittedAt, origin: 'api' },
                        ...(echoPrompt ? [
                            { event_id: 'vendor-reply', source: 'user', message: 'Please use the staging branch', created_at: promptSubmittedAt + 1 },
                        ] : []),
                        { event_id: 'event-2', source: 'devin', message: 'PR ready', created_at: 1700000010 },
                    ],
                    end_cursor: 'next/cursor',
                    has_next_page: false,
                };
            } else if (request.method === 'GET' && path === `${base}/${sessionId}/messages?after=next%2Fcursor`) {
                value = { items: [], has_next_page: false };
            } else {
                throw new Error(`Unexpected request: ${request.method} ${path}`);
            }
            return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(value)) };
        },
    });

    const signal = new AbortController().signal;
    const runtime = await createDevinCloudRuntime({ plugin: { id: 'happier.agent.devin', version: '0.0.0' }, agent: { id: 'devin' }, signal });
    const context = {
        signal, session: { id: 'happier-session', services: {} },
        services: { http, connectedAccounts: { async materialize() {
            return { kind: 'httpHeaders', headers: { authorization: 'Bearer fixture' }, facts: { organizationId: orgId } };
        } } },
    } as unknown as AgentSessionRuntimeContext;
    const request = {
        sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed',
        runtimeDescriptorV1: { v: 1, agentId: 'devin', agent: { source: 'cloud', organizationId: orgId, repo: 'fixture/project' } },
        connectedAccounts: [{ purpose: DEVIN_REST_PURPOSE, account: {
            service: { pluginId: 'happier.agent.devin', localId: 'devin-cloud-account' }, accountId: 'fixture-service-user',
        } }],
    } as const;
    return {
        runtime, context, request, signal, sessionId, orgId, base, calls, submissions, historyCursors,
        setStatusDetail(value: string) { statusDetail = value; },
        setFailure(value: typeof failure) { failure = value; },
    };
}

it('continues the exact retained Devin session and reads its terminal result and history', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(promptSubmittedAt * 1000);
    const { runtime, context, request, signal, sessionId, orgId, base, calls, submissions } = await createSessionFixture();
    const started = await runtime.sessions!.open({ ...request, kind: 'create' }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    started.watch(event => events.push(event));
    await started.send({ inputIds: ['first'], input: { text: 'Start on this repository' }, delivery: { kind: 'newTurn', turnId: 'start' } });
    cloudProviderConformance.admittedPrompt(events, submissions, 'first', 'Start on this repository');
    cloudProviderConformance.providerThread(events, sessionId);
    await started.dispose();

    const resumed = await runtime.sessions!.open({ ...request, kind: 'resume', providerSessionId: sessionId }, context);
    resumed.watch(event => events.push(event));
    await resumed.send(followUp);
    expect(calls).toHaveLength(3);
    const page = await resumed.readCloudTranscript!({ after: 'previous+cursor', signal });
    expect(page).toMatchObject({ status: 'replay', nextCursor: 'next/cursor', terminalTurn: {
        kind: 'turn-complete', turnId: 'follow-up', sessionId: request.sessionId,
    }, events: [
        { messageId: 'event-2', text: 'PR ready' },
        { text: expect.stringMatching(/finished[\s\S]*1\.25 ACUs[\s\S]*https:\/\/github\.com\/fixture\/project\/pull\/42/) },
    ] });
    expect(events).not.toContainEqual(expect.objectContaining({ kind: 'turn-complete' }));
    if (page.status !== 'replay') throw new Error('Expected replay');
    cloudProviderConformance.terminal(page.terminalTurn ? [page.terminalTurn] : [], 'follow-up', 'turn-complete');
    const refreshed = await resumed.readCloudTranscript!({ after: page.nextCursor, signal });
    expect(refreshed).toMatchObject({ status: 'replay', nextCursor: 'next/cursor', events: [expect.objectContaining({
        messageId: expect.stringMatching(/^devin-result:/), text: expect.stringContaining(`${orgId} / ${sessionId}`),
    })] });
    if (refreshed.status !== 'replay') throw new Error('Expected refreshed replay');
    const firstResult = page.events.find(event => event.kind === 'transcript-message-committed' && event.messageId !== 'event-2');
    if (firstResult?.kind !== 'transcript-message-committed') throw new Error('Expected status result');
    cloudProviderConformance.stableReplay(page.events, refreshed.events, firstResult.messageId);
    expect(calls).toEqual([
        { path: base, method: 'POST', body: { prompt: 'Start on this repository', repos: ['fixture/project'] } },
        { path: `${base}/${sessionId}/messages`, method: 'GET', body: undefined },
        { path: `${base}/${sessionId}/messages`, method: 'POST', body: { message: 'Continue this session' } },
        { path: `${base}/${sessionId}`, method: 'GET', body: undefined },
        { path: `${base}/${sessionId}/messages?after=previous%2Bcursor`, method: 'GET', body: undefined },
        { path: `${base}/${sessionId}`, method: 'GET', body: undefined },
        { path: `${base}/${sessionId}/messages?after=next%2Fcursor`, method: 'GET', body: undefined },
    ]);
});

it('keeps the turn open while Devin waits for approval and omits only the prompt Happier sent', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(promptSubmittedAt * 1000);
    const { runtime, context, request, signal, sessionId, setStatusDetail } = await createSessionFixture({ echoPrompt: true });
    const resumed = await runtime.sessions!.open({ ...request, kind: 'resume', providerSessionId: sessionId }, context);
    await resumed.send(followUp);
    setStatusDetail('waiting_for_approval');

    const held = await resumed.readCloudTranscript!({ after: 'previous+cursor', signal });
    if (held.status !== 'replay') throw new Error('Expected replay');
    expect(held.terminalTurn).toBeUndefined();
    cloudProviderConformance.actionNeeded(held.events, { text: /waiting for approval[\s\S]*Open Devin to respond/ });
    expect(held.nextCursor).toBe('next/cursor');
    expect(held.events.filter(event => event.kind === 'transcript-message-committed' && !event.messageId.startsWith('devin-result:'))).toMatchObject([
        { messageId: 'older-prompt', role: 'user', text: followUp.input.text },
        { messageId: 'vendor-reply', role: 'user', text: 'Please use the staging branch' },
        { messageId: 'event-2', role: 'assistant', text: 'PR ready' },
    ]);

    setStatusDetail('finished');
    const finished = await resumed.readCloudTranscript!({ after: held.nextCursor, signal });
    expect(finished).toMatchObject({ status: 'replay', terminalTurn: { kind: 'turn-complete', turnId: followUp.delivery.turnId } });
});

it('keeps an ambiguous Devin submit in uncertain custody without another POST', async () => {
    const { runtime, context, request, signal, submissions } = await createSessionFixture({ outcome: 'ambiguous' });
    const session = await runtime.sessions!.open({ ...request, kind: 'create' }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch(event => events.push(event));
    try {
        await expect(session.send(followUp)).resolves.toEqual({ status: 'admitted' });
        await session.readCloudTranscript!({ after: null, signal });
        cloudProviderConformance.ambiguousSubmit(events, submissions, 'follow-up', followUp.input.text);
    } finally {
        await session.dispose();
    }
});

it('settles a stalled Devin history page without requesting a third page', async () => {
    const { runtime, context, request, signal, historyCursors } = await createSessionFixture({ outcome: 'stalled' });
    const session = await runtime.sessions!.open({ ...request, kind: 'create' }, context);
    try {
        await expect(session.send(followUp)).resolves.toEqual({ status: 'admitted' });
        await expect(session.readCloudTranscript!({ after: null, signal })).resolves.toMatchObject({
            status: 'unavailable', diagnostic: { code: 'devin_cloud_cursor_stalled' },
        });
        cloudProviderConformance.reconnectAfterProgress(historyCursors, 'vendor-page');
    } finally {
        await session.dispose();
    }
});

it('says once that Devin can\'t be reached, passes on how long Devin asks to wait, and clears both with the next answer', async () => {
    const { runtime, context, request, signal, sessionId, setStatusDetail, setFailure } = await createSessionFixture();
    const session = await runtime.sessions!.open({ ...request, kind: 'resume', providerSessionId: sessionId }, context);
    const progress: unknown[] = [];
    session.watch(event => { if (event.kind === 'turn-progress') progress.push({ turnId: event.turnId, retry: event.retry }); });
    setStatusDetail('working');
    await session.send(followUp);
    const read = () => session.readCloudTranscript!({ after: 'next/cursor', signal });

    setFailure('connection');
    expect(await read()).toMatchObject({ status: 'unavailable' });
    expect(await read()).not.toHaveProperty('retryAfterMs');
    setFailure({ status: 503, headers: {} });
    expect(await read()).not.toHaveProperty('retryAfterMs');
    setFailure({ status: 429, headers: { 'retry-after': '90' } });
    expect(await read()).toMatchObject({ status: 'unavailable', retryAfterMs: 90_000 });
    setFailure({ status: 429, headers: {} });
    expect(await read()).toMatchObject({ status: 'unavailable', retryAfterMs: null });
    setFailure(null);
    // Nothing new is in this answer.
    expect(await read()).toMatchObject({ status: 'replay', events: [] });
    await read();
    expect(progress).toEqual([
        { turnId: 'follow-up', retry: { reason: 'connection_failed' } },
        { turnId: 'follow-up', retry: { reason: 'server_error' } },
        { turnId: 'follow-up', retry: { reason: 'rate_limited' } },
        { turnId: 'follow-up', retry: undefined },
    ]);
    // A look when no turn runs has nothing to say about a turn.
    await session.dispose();
});
