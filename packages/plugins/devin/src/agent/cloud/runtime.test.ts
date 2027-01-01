import { DEVIN_CLOUD_UI } from '../../ui/cloud.js';
import type { AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import { expect, it, vi } from 'vitest';

import { createCloudTranscriptObservation } from '../../../../../agent-session-host/src/cloudTranscriptObservation.js';
import { createDevinCloudRuntime } from './runtime.js';

const malformedSelections: ReadonlyArray<Record<string, string | number | null>> = [
    { unknownField: 'org/owner/repo' },
    { savedEnvironmentId: 7 },
    { savedEnvironmentId: null },
];

it.each(malformedSelections)('refuses malformed opaque Devin Cloud selection %j', async (selection) => {
    const runtime = await createDevinCloudRuntime({
        plugin: { id: 'happier.agent.devin', version: '0.0.0' }, agent: { id: 'devin' }, signal: new AbortController().signal,
    });
    expect(await runtime.sessions!.resolveCloudSourceDescriptor!({ kind: 'environment', selection })).toBeNull();
});

it('resolves a valid Devin Cloud environment and refuses an invalid saved ID', async () => {
    const runtime = await createDevinCloudRuntime({
        plugin: { id: 'happier.agent.devin', version: '0.0.0' }, agent: { id: 'devin' }, signal: new AbortController().signal,
    });
    const resolve = runtime.sessions!.resolveCloudSourceDescriptor!;
    expect(await resolve({ kind: 'environment', selection: { savedEnvironmentId: 'org/owner/repo' } })).toEqual({
        v: 1, agentId: 'devin', agent: { source: 'cloud', organizationId: 'org', repo: 'owner/repo' },
    });
    expect(await resolve({ kind: 'environment', selection: { savedEnvironmentId: 'org/repo' } })).toBeNull();
    expect(await resolve({ kind: 'resume', providerSessionId: 'devin-existing' })).toBeNull();
    expect(DEVIN_CLOUD_UI).not.toHaveProperty('cloudResumeById');
});

it.each(['create', 'resume'] as const)('says a %s prompt was not sent when Devin refuses the connection', async (kind) => {
    const signal = new AbortController().signal;
    const request: HttpService['request'] = async () => {
        throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }) });
    };
    const account = { service: { pluginId: 'happier.agent.devin', localId: 'devin-cloud-account' }, accountId: 'fixture' };
    const context = {
        signal,
        services: { http: createPluginHttpFixture({ request }), connectedAccounts: { materialize: async () => ({
            kind: 'httpHeaders', headers: { authorization: 'Bearer fixture' }, facts: { organizationId: 'org' },
        }) } },
        session: { id: 'happier-session', services: {} },
    } as unknown as AgentSessionRuntimeContext;
    const runtime = await createDevinCloudRuntime({
        plugin: { id: 'happier.agent.devin', version: '0.0.0' }, agent: { id: 'devin' }, signal,
    });
    const descriptor = await runtime.sessions!.resolveCloudSourceDescriptor!({
        kind: 'environment', selection: { savedEnvironmentId: 'org/owner/repo' },
    });
    const session = await runtime.sessions!.open({
        ...(kind === 'resume' ? { kind, providerSessionId: 'devin-retained' } : { kind }),
        sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed',
        runtimeDescriptorV1: descriptor!, connectedAccounts: [{ purpose: 'devin-rest', account }],
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));
    try {
        await expect(session.send({ inputIds: ['first'], input: { text: 'Start here' }, delivery: { kind: 'newTurn', turnId: 'first' } }))
            .resolves.toMatchObject({ status: 'rejected', diagnostic: { code: 'cloud_agent_unreachable' } });
        expect(events.map(event => event.kind)).toEqual(['input-rejected']);
    } finally {
        await session.dispose();
    }
});

it.each(['create', 'resume'] as const)('reports the scope of a lost %s receipt before a new send', async (kind) => {
    const signal = new AbortController().signal;
    const posts: Array<{ path: string; text: string }> = [];
    const request: HttpService['request'] = async (input) => {
        if (input.method === 'GET') return { status: 200, headers: {}, finalUrl: input.url,
            body: new TextEncoder().encode(JSON.stringify({ items: [], has_next_page: false })) };
        expect(input.method).toBe('POST');
        const body = JSON.parse(new TextDecoder().decode(input.body));
        posts.push({ path: new URL(input.url).pathname, text: body.prompt ?? body.message });
        if (posts.length === 1) throw new Error('Connection lost after request body');
        return { status: 200, headers: {}, finalUrl: input.url, body: new TextEncoder().encode(JSON.stringify({
            session_id: 'devin-retained', org_id: 'org', status: 'running', url: 'https://app.devin.ai/sessions/devin-retained',
            acus_consumed: 0, pull_requests: [],
        })) };
    };
    const account = { service: { pluginId: 'happier.agent.devin', localId: 'devin-cloud-account' }, accountId: 'fixture' };
    const context = {
        signal,
        services: { http: createPluginHttpFixture({ request }), connectedAccounts: { materialize: async () => ({
            kind: 'httpHeaders', headers: { authorization: 'Bearer fixture' }, facts: { organizationId: 'org' },
        }) } },
        session: { id: 'happier-session', services: {} },
    } as unknown as AgentSessionRuntimeContext;
    const runtime = await createDevinCloudRuntime({
        plugin: { id: 'happier.agent.devin', version: '0.0.0' }, agent: { id: 'devin' }, signal,
    });
    const descriptor = await runtime.sessions!.resolveCloudSourceDescriptor!({
        kind: 'environment', selection: { savedEnvironmentId: 'org/owner/repo' },
    });
    const session = await runtime.sessions!.open({
        ...(kind === 'resume' ? { kind, providerSessionId: 'devin-retained' } : { kind }),
        sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed',
        runtimeDescriptorV1: descriptor!, connectedAccounts: [{ purpose: 'devin-rest', account }],
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));
    try {
        const send = (id: string, text: string) => session.send({
            inputIds: [id], input: { text }, delivery: { kind: 'newTurn', turnId: id },
        });
        await expect(send('first', 'Start here')).resolves.toEqual({ status: 'admitted' });
        expect(posts).toHaveLength(1);
        const uncertain = events.find(event => event.kind === 'input-custody-unknown');
        expect(uncertain?.issue.message?.includes('second conversation')).toBe(kind === 'create');
        await expect(send('second', 'Different message')).resolves.toEqual({ status: 'admitted' });
        const path = '/v3/organizations/org/sessions' + (kind === 'resume' ? '/devin-retained/messages' : '');
        expect(posts).toEqual([{ path, text: 'Start here' }, { path, text: 'Different message' }]);
    } finally {
        await session.dispose();
    }
});

it.each(['devin', 'happier.agent.devin/devin'])(
  'refuses a requester whose admitted %s Cloud credential is for another organization before any Devin request', async agentId => {
    const signal = new AbortController().signal;
    const vendorRequest = vi.fn(async () => ({ status: 200, headers: {}, body: new Uint8Array() }));
    const requesterAccount = { service: { pluginId: 'happier.agent.devin', localId: 'devin-cloud-account' }, accountId: 'requester-service-user' };
    const materialize = vi.fn(async () => ({
        kind: 'httpHeaders', headers: { authorization: 'Bearer fixture-requester' }, facts: { organizationId: 'org-requester' },
    }));
    const context = {
        signal,
        services: { http: createPluginHttpFixture({ request: vendorRequest }), connectedAccounts: { materialize } },
        session: { id: 'happier-session', services: {} },
    } as unknown as AgentSessionRuntimeContext;
    const runtime = await createDevinCloudRuntime({
        plugin: { id: 'happier.agent.devin', version: '0.0.0' }, agent: { id: 'devin' }, signal,
    });
    const descriptor = { v: 1, agentId, agent: { source: 'cloud', organizationId: 'org-owner', repo: 'fixture/repo' } } as const;

    await expect(runtime.sessions!.open({
        sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed',
        kind: 'resume', providerSessionId: 'devin-retained', runtimeDescriptorV1: descriptor,
        connectedAccounts: [{ purpose: 'devin-rest', account: requesterAccount }],
    }, context)).rejects.toMatchObject({ code: 'devin_cloud_organization_mismatch' });
    expect(materialize).toHaveBeenCalledOnce();
    expect(materialize).toHaveBeenCalledWith('devin-rest', expect.anything(), { expectedAccount: requesterAccount, signal });
    expect(vendorRequest).not.toHaveBeenCalled();
});

it('opens with a pool and takes the member it has moved on to for the next turn', async () => {
    const signal = new AbortController().signal;
    let member: string | null = 'first-key';
    const used: string[] = [];
    const request = vi.fn(async () => ({ status: 500, headers: {}, body: new Uint8Array() }));
    const service = { pluginId: 'happier.agent.devin', localId: 'devin-cloud-account' };
    const context = { signal, services: { http: createPluginHttpFixture({ request }), connectedAccounts: {
        getBinding: async (purpose: string) => member
            ? { purpose, service, account: { service, accountId: member }, target: { kind: 'group', displayName: 'Devin keys' } } : null,
        materialize: async (_purpose: string, _request: unknown, options: { expectedAccount: { accountId: string } }) => {
            used.push(options.expectedAccount.accountId);
            return { kind: 'httpHeaders', headers: { authorization: 'Bearer fixture' }, facts: { organizationId: 'org' } };
        },
    } }, session: { id: 'happier-session', services: {} } } as unknown as AgentSessionRuntimeContext;
    const runtime = await createDevinCloudRuntime({
        plugin: { id: 'happier.agent.devin', version: '0.0.0' }, agent: { id: 'devin' }, signal,
    });
    const session = await runtime.sessions!.open({ sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed',
        kind: 'resume', providerSessionId: 'devin-retained', connectedAccounts: [],
        runtimeDescriptorV1: { v: 1, agentId: 'devin', agent: { source: 'cloud', organizationId: 'org', repo: 'fixture/repo' } } }, context);
    try {
        const send = (id: string) => session.send({ inputIds: [id], input: { text: 'Go on' }, delivery: { kind: 'newTurn', turnId: id } });
        member = 'second-key';
        await send('first');
        expect(used).toEqual(['first-key', 'second-key']);
        const calls = request.mock.calls.length;
        member = null;
        await expect(send('second')).resolves.toMatchObject({ status: 'rejected', diagnostic: { code: 'credential_unavailable' } });
        expect(request).toHaveBeenCalledTimes(calls);
    } finally { await session.dispose(); }
});

/** Devin behind a pool of two service-user keys of one organization; both reach the Session. */
async function openOnPool(kind: 'create' | 'resume') {
    const signal = new AbortController().signal;
    let current = 'first-key';
    let generation = 1;
    let refusal: Readonly<{ key: string; status: number }> | null = null;
    let state: Readonly<{ status: string; status_detail?: string }> = { status: 'running' };
    const accepted: string[] = [];
    const sleeps: string[] = [];
    let sleepAnswer: { status: number; body?: unknown } = { status: 200 };
    const history: Array<Record<string, string | number>> = [];
    let deferPrompt = false;
    let paginated = false;
    let pageSize: number | undefined;
    const addMessage = (source: 'devin' | 'user', message: string, origin?: string) => {
        history.push({ event_id: `event-${history.length}`, source, message, created_at: Math.floor(Date.now() / 1000), ...(origin ? { origin } : {}) });
    };
    const request: HttpService['request'] = async (input) => {
        const key = input.headers!.authorization!;
        const reply = (status: number, body: unknown) => ({ status, headers: {}, finalUrl: input.url, body: new TextEncoder().encode(JSON.stringify(body)) });
        if (refusal?.key === key) return reply(refusal.status, {});
        if (input.method === 'POST' && input.url.endsWith('/sessions/devin-retained/sleep')) {
            sleeps.push(key);
            if (sleepAnswer.status !== 200) return reply(sleepAnswer.status, sleepAnswer.body ?? {});
        } else if (input.method === 'POST') {
            accepted.push(key);
            if (!deferPrompt) addMessage('user', 'Go on', 'api');
        }
        if (input.method === 'GET' && input.url.includes('/messages')) {
            const after = new URL(input.url).searchParams.get('after');
            const offset = after ? Number(after.slice('cursor-'.length)) : 0;
            const end = pageSize === undefined ? history.length : Math.min(offset + pageSize, history.length);
            return reply(200, { items: history.slice(offset, end), has_next_page: end < history.length, end_cursor: paginated ? `cursor-${end}` : null });
        }
        return reply(200, {
            session_id: 'devin-retained', org_id: 'org', url: 'https://app.devin.ai/sessions/devin-retained', acus_consumed: 0, pull_requests: [], ...state,
            // Devin fills the detail only when a Session is read, not in its answer to a message.
            ...(input.method === 'POST' ? { status_detail: null } : {}),
        });
    };
    // The Session's own process tells the daemon, which moves the pool.
    const refreshRuntimeAuth = vi.fn(async (_request: unknown) => {
        if (current === 'first-key') { current = 'second-key'; generation += 1; }
        return { status: 'unavailable', reason: 'runtime_auth_adapter_unavailable' };
    });
    const service = { pluginId: 'happier.agent.devin', localId: 'devin-cloud-account' };
    const context = { signal, services: { http: createPluginHttpFixture({ request }), connectedAccounts: {
        getBinding: async (purpose: string, options?: { observation?: true }) => ({ purpose, service, account: { service, accountId: current },
            target: { kind: 'group', displayName: 'Devin keys' },
            ...(options?.observation ? { group: { groupId: 'devin-keys', generation }, credentialRevision: `revision-of-${current}` } : {}) }),
        materialize: async (_purpose: string, _request: unknown, { expectedAccount }: { expectedAccount: { accountId: string } }) => ({
            kind: 'httpHeaders', headers: { authorization: expectedAccount.accountId }, facts: { organizationId: 'org' } }),
    } }, session: { id: 'happier-session', services: { auth: { services: { refreshRuntimeAuth } } } } } as unknown as AgentSessionRuntimeContext;
    const runtime = await createDevinCloudRuntime({
        plugin: { id: 'happier.agent.devin', version: '0.0.0' }, agent: { id: 'devin' }, signal,
    });
    const open = (opening: 'create' | 'resume') => runtime.sessions!.open({ ...(opening === 'resume' ? { kind: opening, providerSessionId: 'devin-retained' } : { kind: opening }),
        sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed', connectedAccounts: [],
        runtimeDescriptorV1: { v: 1, agentId: 'devin', agent: { source: 'cloud', organizationId: 'org', repo: 'fixture/repo' } } }, context);
    const session = await open(kind);
    function observeWithCore(runtimeSession = session) {
        const projected: AgentSessionRuntimeEvent[] = [];
        const terminal: AgentSessionRuntimeEvent[] = [];
        const reader = createCloudTranscriptObservation({
            lifetime: signal, committedLocalIds: new Set(), readCloudTranscript: runtimeSession.readCloudTranscript!,
            projectReplayEvent: async event => { projected.push(event); return true; },
            observeTerminalTurn: event => { terminal.push(event); },
        });
        return { read: () => reader.observe(), projected, terminal };
    }
    return { session, accepted, sleeps, answerSleep: (status: number, body?: unknown) => { sleepAnswer = { status, body }; }, reopen: () => open('resume'), observeWithCore,
        say: (message: string) => addMessage('devin', message),
        askInDevin: () => addMessage('user', 'Asked in Devin', 'webapp'),
        delayPrompt: () => { deferPrompt = true; },
        publishPrompt: () => addMessage('user', 'Go on', 'api'),
        useCursors: (size?: number) => { paginated = true; pageSize = size; },
        refreshRuntimeAuth, setState: (next: typeof state) => { state = next; },
        refuse: (key: string, status: number) => { refusal = { key, status }; },
        send: (id: string) => session.send({ inputIds: [id], input: { text: 'Go on' }, delivery: { kind: 'newTurn', turnId: id } }),
        read: (after: string | null = null) => session.readCloudTranscript!({ after, signal }) };
}

it.each(['user_usage_limit_exceeded', 'org_usage_limit_exceeded'])('ends a follow-up when Devin reports %s while it is still suspended', async detail => {
    const { session, accepted, refreshRuntimeAuth, send, observeWithCore, setState, delayPrompt } = await openOnPool('resume');
    const core = observeWithCore();
    try {
        delayPrompt();
        setState({ status: 'suspended', status_detail: detail });
        await send('depleted');
        expect(await core.read()).toEqual({ status: 'observed' });
        expect(core.terminal).toMatchObject([{ kind: 'turn-failed', turnId: 'depleted', diagnostic: { code: 'provider_usage_limit' } }]);
        if (detail === 'user_usage_limit_exceeded') {
            expect(refreshRuntimeAuth).toHaveBeenCalledTimes(1);
            await send('new-key');
            expect(accepted).toEqual(['first-key', 'second-key']);
            await core.read();
            expect(core.terminal).toHaveLength(1);
            expect(refreshRuntimeAuth).toHaveBeenCalledTimes(1);
            setState({ status: 'running' });
            await core.read();
            setState({ status: 'suspended', status_detail: detail });
            await core.read();
            expect(core.terminal.at(-1)).toMatchObject({ kind: 'turn-failed', turnId: 'new-key' });
            expect(refreshRuntimeAuth).toHaveBeenLastCalledWith(expect.objectContaining({ classification: expect.objectContaining({ profileId: 'second-key' }) }), expect.anything());
        } else {
            expect(refreshRuntimeAuth).not.toHaveBeenCalled();
        }
    } finally { await session.dispose(); }
});

it('ends the turn when the next key of the pool is used up too', async () => {
    const { session, refreshRuntimeAuth, send, observeWithCore, setState, delayPrompt, publishPrompt } = await openOnPool('resume');
    const core = observeWithCore();
    try {
        delayPrompt();
        setState({ status: 'suspended', status_detail: 'user_usage_limit_exceeded' });
        await send('first');
        await core.read();
        await send('second');
        await core.read();
        expect(core.terminal).toMatchObject([{ kind: 'turn-failed', turnId: 'first' }]);
        // Devin lists the message once it has woken for it, so the limit is now that of the second key.
        publishPrompt();
        await core.read();
        expect(core.terminal.at(-1)).toMatchObject({ kind: 'turn-failed', turnId: 'second', diagnostic: { code: 'provider_usage_limit' } });
        expect(refreshRuntimeAuth).toHaveBeenCalledTimes(2);
    } finally { await session.dispose(); }
});

it('ends the first turn with the quota reason when the creation receipt only says suspended', async () => {
    const { session, delayPrompt, refreshRuntimeAuth, send, observeWithCore, setState } = await openOnPool('create');
    const core = observeWithCore();
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch(event => events.push(event));
    try {
        delayPrompt();
        setState({ status: 'suspended', status_detail: 'user_usage_limit_exceeded' });
        await send('first');
        await core.read();
        expect(core.terminal).toMatchObject([{ kind: 'turn-failed', diagnostic: { code: 'provider_usage_limit' } }]);
        expect(events.filter(event => event.kind === 'turn-failed')).toEqual([]);
        expect(refreshRuntimeAuth).toHaveBeenCalledTimes(1);
    } finally { await session.dispose(); }
});

it('uses Devin message order when the follow-up prompt is delayed and an old reply shares its second', async () => {
    const { session, sleeps, say, askInDevin, delayPrompt, publishPrompt, useCursors, send, read, setState, observeWithCore } = await openOnPool('resume');
    const core = observeWithCore();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
        useCursors();
        say('Previous answer');
        await core.read();
        setState({ status: 'suspended', status_detail: 'inactivity' });
        delayPrompt();
        await send('second');
        expect(await read()).not.toHaveProperty('terminalTurn');
        askInDevin();
        say('Answer in Devin');
        await core.read();
        expect(core.projected.slice(-2)).toMatchObject([{ role: 'user', text: 'Asked in Devin' }, { role: 'assistant', text: 'Answer in Devin' }]);
        expect(core.terminal).toEqual([]);
        publishPrompt();
        await core.read();
        expect(core.terminal).toEqual([]);
        say('Current answer');
        await core.read();
        expect(core.projected.at(-1)).toMatchObject({ text: 'Current answer' });
        expect(core.terminal).toMatchObject([{ kind: 'turn-complete', turnId: 'second' }]);
        expect(await session.cancel!({ turnId: 'second', reason: 'user' })).toEqual({
            status: 'requested', turnId: 'second', outcomeReportedByRuntime: true,
        });
        expect(sleeps).toEqual([]);
    } finally {
        vi.useRealTimers();
        await session.dispose();
    }
});

it.each(['create', 'resume'] as const)('moves the pool on when Devin refuses the current key at a %s, and sends the message once', async (kind) => {
    const { session, accepted, refreshRuntimeAuth, refuse, send } = await openOnPool(kind);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch(event => events.push(event));
    try {
        refuse('first-key', 401);
        await expect(send('first')).resolves.toMatchObject({ status: 'rejected', diagnostic: { code: 'credential_unavailable' } });
        expect(events.map(event => event.kind)).toEqual(['input-rejected']);
        expect(refreshRuntimeAuth).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ classification: expect.objectContaining({
            kind: 'auth_expired', serviceId: 'happier.agent.devin/devin-cloud-account', profileId: 'first-key', groupId: 'devin-keys', groupGeneration: 1,
        }) }), expect.anything());
        await expect(send('second')).resolves.toEqual({ status: 'admitted' });
        expect(accepted).toEqual(['second-key']);
    } finally { await session.dispose(); }
});

it('goes on reading a running turn with the next key of the pool', async () => {
    const { session, accepted, refuse, send, read, setState } = await openOnPool('create');
    try {
        await send('first');
        refuse('first-key', 401);
        await expect(read()).resolves.toMatchObject({ status: 'unavailable', diagnostic: { code: 'connected_account_refused' } });
        setState({ status: 'exit' });
        await expect(read()).resolves.toMatchObject({ status: 'replay', terminalTurn: { kind: 'turn-complete', turnId: 'first' } });
        expect(accepted).toEqual(['first-key']);
    } finally { await session.dispose(); }
});

it.each([
    ['user_usage_limit_exceeded', 1, 'second-key'],
    // Every key of the pool belongs to the same organization.
    ['org_usage_limit_exceeded', 0, 'first-key'],
] as const)('ends a turn that Devin paused with %s and leaves only a key that is used up itself', async (detail, moves, next) => {
    const { session, accepted, refreshRuntimeAuth, send, read, setState } = await openOnPool('create');
    try {
        await send('first');
        setState({ status: 'suspended', status_detail: detail });
        const reading = await read();
        // The refusal is the only line; Devin's state isn't repeated as a message.
        expect(reading).toMatchObject({ status: 'replay', events: [], terminalTurn: { kind: 'turn-failed', turnId: 'first', diagnostic: { code: 'provider_usage_limit' } } });
        await read();
        expect(refreshRuntimeAuth).toHaveBeenCalledTimes(moves);
        setState({ status: 'running' });
        await expect(send('second')).resolves.toEqual({ status: 'admitted' });
        expect(accepted).toEqual(['first-key', next]);
    } finally { await session.dispose(); }
});

it.each([
    ['inactivity', 'Devin paused this Session: inactivity.'],
    ['user_request', 'Devin paused this Session: user request.'],
    ['error', 'Devin reported an error. Open Devin to see the Session status.'],
])('ends a turn that Devin suspended with %s and says why', async (detail, message) => {
    const { session, refreshRuntimeAuth, send, read, setState } = await openOnPool('create');
    try {
        await send('first');
        setState({ status: 'suspended', status_detail: detail });
        const reading = await read();
        expect(reading).toMatchObject({ terminalTurn: { kind: 'turn-failed', turnId: 'first', diagnostic: { message } } });
        expect(reading).toMatchObject({ events: detail === 'error' ? [] : [{ text: message }] });
        expect(refreshRuntimeAuth).not.toHaveBeenCalled();
    } finally { await session.dispose(); }
});

it.each([
    ['finished', { status: 'running', status_detail: 'finished' }],
    ['paused', { status: 'suspended', status_detail: 'inactivity' }],
] as const)('ends a follow-up to a %s Session only with its own answer, also after a restart', async (_name, before) => {
    const { session, reopen, say, send, setState, observeWithCore } = await openOnPool('resume');
    vi.useFakeTimers({ toFake: ['Date'] });
    let reopened: typeof session | undefined;
    try {
        say('The first answer');
        const events: AgentSessionRuntimeEvent[] = [];
        session.watch(event => events.push(event));
        setState(before);
        await send('second');
        const start = events.find(event => event.kind === 'turn-start');
        const beforeRestart = observeWithCore();
        await beforeRestart.read();
        expect(beforeRestart.terminal).toEqual([]);
        await session.dispose();

        reopened = await reopen();
        reopened.takeUpCloudTurn!({ turnId: 'second', agentTurnId: start!.agentTurnId! });
        const afterRestart = observeWithCore(reopened);
        // Devin's clock may even predate the clock that wrote the turn ID.
        if (_name === 'finished') vi.setSystemTime(Date.now() - 5_000);
        say('The second answer');
        setState(before);
        expect(await afterRestart.read()).toEqual({ status: 'observed' });
        expect(afterRestart.terminal).toMatchObject([{ kind: 'turn-complete', turnId: 'second' }]);
        expect(afterRestart.projected.filter(event => 'text' in event && event.text === 'The second answer')).toHaveLength(1);
    } finally {
        vi.useRealTimers();
        await session.dispose();
        await reopened?.dispose();
    }
});

it('ends an answered turn as complete when Devin fell asleep before anybody read it', async () => {
    const { session, say, send, read, setState } = await openOnPool('create');
    try {
        await send('first');
        say('Done');
        setState({ status: 'suspended', status_detail: 'inactivity' });
        expect(await read()).toMatchObject({ events: [{ text: 'Done' }], terminalTurn: { kind: 'turn-complete', turnId: 'first' } });
    } finally { await session.dispose(); }
});

it('moves the pool when Devin refuses the key during Stop', async () => {
    const { session, send, answerSleep, sleeps, refreshRuntimeAuth } = await openOnPool('create');
    try {
        await expect(send('turn-one')).resolves.toEqual({ status: 'admitted' });
        answerSleep(401);
        await expect(session.cancel!({ turnId: 'turn-one', reason: 'user' }))
            .resolves.toMatchObject({ status: 'unavailable', diagnostic: { code: 'credential_unavailable' } });
        expect(refreshRuntimeAuth).toHaveBeenCalledWith(expect.objectContaining({
            classification: expect.objectContaining({ kind: 'auth_expired', profileId: 'first-key' }),
        }), expect.anything());
        answerSleep(200);
        await expect(session.cancel!({ turnId: 'turn-one', reason: 'user' }))
            .resolves.toMatchObject({ providerStopAccepted: true });
        expect(sleeps).toEqual(['first-key', 'second-key']);
    } finally { await session.dispose(); }
});

it('offers a new Session when Devin has deleted the retained task', async () => {
    const { session, send, refuse } = await openOnPool('resume');
    try {
        refuse('first-key', 404);
        await expect(send('turn-one')).resolves.toMatchObject({
            status: 'rejected', retryable: false, diagnostic: { code: 'AGENT_RESUME_PROVIDER_STATE_MISSING' },
        });
    } finally { await session.dispose(); }
});

it('stops the turn at Devin and ends it once Devin has paused', async () => {
    const { session, sleeps, say, send, read, setState } = await openOnPool('create');
    try {
        expect(session.explicitTurnCancellationSupported).toBeUndefined();
        await send('turn-one');
        say('A first part of the answer');
        await expect(session.cancel!({ turnId: 'another-turn', reason: 'user' })).resolves.toEqual({ status: 'notRunning' });
        await expect(session.cancel!({ turnId: 'turn-one', reason: 'sessionDispose' })).resolves.toEqual({ status: 'unsupported' });
        expect(sleeps).toEqual([]);
        await expect(session.cancel!({ turnId: 'turn-one', reason: 'user' }))
            .resolves.toEqual({ status: 'requested', turnId: 'turn-one', providerStopAccepted: true });
        expect(sleeps).toEqual(['first-key']);
        await expect(read()).resolves.not.toHaveProperty('terminalTurn');
        setState({ status: 'suspended', status_detail: 'user_request' });
        const ended = await read();
        expect(ended).toMatchObject({ terminalTurn: { kind: 'turn-cancelled', turnId: 'turn-one', cause: 'user' } });
        expect(JSON.stringify(ended)).toContain('A first part of the answer');
        expect(JSON.stringify(ended)).not.toContain('Devin paused');
    } finally { await session.dispose(); }
});

it('ends a follow-up at once when Devin answers the Stop as paused', async () => {
    const { session, send, setState } = await openOnPool('resume');
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch(event => events.push(event));
    try {
        setState({ status: 'suspended', status_detail: 'inactivity' });
        await send('turn-one');
        await expect(session.cancel!({ turnId: 'turn-one', reason: 'user' }))
            .resolves.toEqual({ status: 'requested', turnId: 'turn-one', providerStopAccepted: true });
        expect(events.filter(event => event.kind === 'turn-cancelled')).toMatchObject([{ turnId: 'turn-one', cause: 'user' }]);
    } finally { await session.dispose(); }
});

it.each([403, 503])('returns Devin’s refusal without ending the turn (%i)', async status => {
    const { session, answerSleep, send } = await openOnPool('create');
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch(event => events.push(event));
    try {
        await send('turn-one');
        const reason = 'Only admins can stop this session.';
        answerSleep(status, { detail: reason });
        await expect(session.cancel!({ turnId: 'turn-one', reason: 'user' })).resolves.toMatchObject({
            status: 'unavailable', diagnostic: {
                code: status === 403 ? 'permission_denied' : 'devin_rest_request_rejected',
                ...(status === 403 ? { message: reason } : {}),
                details: { status },
            },
        });
        expect(events.map(event => event.kind)).not.toContain('transcript-message-committed');
        expect(events.map(event => event.kind)).not.toContain('turn-cancelled');
    } finally { await session.dispose(); }
});

it.each(['same page', 'next page'])('completes on its own reply when a later exchange is on the %s', async page => {
    const { session, say, askInDevin, send, read, setState, useCursors } = await openOnPool('create');
    try {
        useCursors();
        await send('first');
        say('Answer in Happier');
        let cursor: string | null = null;
        if (page === 'next page') {
            const first = await read();
            if (first.status !== 'replay') throw new Error('Expected transcript replay');
            expect(first).not.toHaveProperty('terminalTurn');
            expect(first.events).toContainEqual(expect.objectContaining({ text: 'Answer in Happier', turnId: 'first' }));
            expect(first.nextCursor).toEqual(expect.any(String));
            cursor = first.nextCursor;
        }
        askInDevin();
        say('Answer in Devin');
        setState({ status: 'running', status_detail: 'waiting_for_user' });
        const replay = await read(cursor);
        if (replay.status !== 'replay') throw new Error('Expected transcript replay');
        expect(replay.terminalTurn).toMatchObject({ kind: 'turn-complete', turnId: 'first' });
        const laterReply = replay.events.find(event => 'text' in event && event.text === 'Answer in Devin');
        expect(laterReply).toMatchObject({ role: 'assistant' });
        expect(laterReply).not.toHaveProperty('turnId');
        if (page === 'same page') {
            expect(replay.events).toContainEqual(expect.objectContaining({ text: 'Answer in Happier', turnId: 'first' }));
        }
    } finally { await session.dispose(); }
});

it('ends an unanswered turn after a later exchange in the same transcript page', async () => {
    const { session, say, askInDevin, send, read, setState } = await openOnPool('create');
    try {
        await send('first');
        askInDevin();
        say('Answer in Devin');
        setState({ status: 'running', status_detail: 'waiting_for_user' });
        const replay = await read();
        expect(replay).toMatchObject({
            terminalTurn: { kind: 'turn-failed', turnId: 'first', diagnostic: { code: 'devin_cloud_turn_without_answer' } },
        });
        expect(replay).toHaveProperty('events', expect.arrayContaining([expect.objectContaining({ text: 'Answer in Devin' })]));
    } finally { await session.dispose(); }
});

it('keeps scanning a later exchange across pages and ends the unanswered turn when Devin becomes idle', async () => {
    const { session, say, askInDevin, send, read, setState, useCursors } = await openOnPool('create');
    try {
        useCursors(1);
        await send('first');
        askInDevin();
        setState({ status: 'suspended', status_detail: 'inactivity' });
        const question = await read();
        if (question.status !== 'replay') throw new Error('Expected transcript replay');
        expect(question).not.toHaveProperty('terminalTurn');
        expect(question.events).toContainEqual(expect.objectContaining({ role: 'user', text: 'Asked in Devin' }));
        expect(question.nextCursor).toEqual(expect.any(String));

        say('Answer in Devin');
        setState({ status: 'running' });
        const working = await read(question.nextCursor);
        if (working.status !== 'replay') throw new Error('Expected transcript replay');
        expect(working).not.toHaveProperty('terminalTurn');
        const reply = working.events.find(event => 'text' in event && event.text === 'Answer in Devin');
        expect(reply).toMatchObject({ role: 'assistant' });
        expect(reply).not.toHaveProperty('turnId');

        setState({ status: 'suspended', status_detail: 'inactivity' });
        expect(await read(working.nextCursor)).toMatchObject({
            terminalTurn: { kind: 'turn-failed', turnId: 'first', diagnostic: { code: 'devin_cloud_turn_without_answer' } },
        });
    } finally { await session.dispose(); }
});

it('takes up a turn that an earlier version saved', async () => {
    const { session, say, read, setState } = await openOnPool('resume');
    try {
        session.takeUpCloudTurn!({ turnId: 'saved', agentTurnId: String(Math.floor(Date.now() / 1000) - 60) });
        expect(await read()).not.toHaveProperty('terminalTurn');
        say('Done');
        setState({ status: 'running', status_detail: 'waiting_for_user' });
        expect(await read()).toMatchObject({ terminalTurn: { kind: 'turn-complete', turnId: 'saved' } });
    } finally { await session.dispose(); }
});

it('says that a message was refused when Devin answers with an error of the request', async () => {
    const { session, accepted, refuse, send } = await openOnPool('resume');
    try {
        refuse('first-key', 422);
        await expect(send('first')).resolves.toMatchObject({ status: 'rejected', diagnostic: { code: 'devin_rest_request_rejected' } });
        expect(accepted).toEqual([]);
    } finally { await session.dispose(); }
});

it('lets the person answer in Happier once Devin has replied and waits for them', async () => {
    const signal = new AbortController().signal;
    let detail = 'working';
    let acusConsumed = 0;
    const firstPr = 'https://github.com/fixture/project/pull/42';
    const secondPr = 'https://github.com/fixture/project/pull/43';
    const pullRequests: Array<{ pr_url: string; pr_state: string }> = [];
    const history: Array<Record<string, string | number>> = [];
    const posts: string[] = [];
    const json = (url: string, body: unknown) => ({ status: 200, headers: {}, finalUrl: url, body: new TextEncoder().encode(JSON.stringify(body)) });
    // The Devin clock counts whole seconds; every message gets its own.
    vi.useFakeTimers({ toFake: ['Date'] });
    const say = (source: 'devin' | 'user', message: string, origin?: string) => {
        history.push({ event_id: `event-${history.length}`, source, message, created_at: Math.floor(Date.now() / 1000), ...(origin ? { origin } : {}) });
        vi.setSystemTime(Date.now() + 1000);
    };
    const request: HttpService['request'] = async (input) => {
        const url = new URL(input.url);
        const state = { session_id: 'devin-retained', org_id: 'org', status: 'running', status_detail: detail,
            url: 'https://app.devin.ai/sessions/devin-retained', acus_consumed: acusConsumed, pull_requests: pullRequests };
        if (input.method === 'POST') {
            const body = JSON.parse(new TextDecoder().decode(input.body));
            posts.push(body.prompt ?? body.message);
            say('user', posts.at(-1)!, 'api');
            // POST receipts omit the detail returned by the session read.
            return json(input.url, { ...state, status_detail: undefined });
        }
        if (!url.pathname.endsWith('/messages')) return json(input.url, state);
        // Seen live: a later read repeats the earlier messages of the Session.
        return json(input.url, { items: history, end_cursor: null, has_next_page: false });
    };
    const account = { service: { pluginId: 'happier.agent.devin', localId: 'devin-cloud-account' }, accountId: 'fixture' };
    const context = {
        signal,
        services: { http: createPluginHttpFixture({ request }), connectedAccounts: { materialize: async () => ({
            kind: 'httpHeaders', headers: { authorization: 'Bearer fixture' }, facts: { organizationId: 'org' },
        }) } },
        session: { id: 'happier-session', services: {} },
    } as unknown as AgentSessionRuntimeContext;
    const runtime = await createDevinCloudRuntime({
        plugin: { id: 'happier.agent.devin', version: '0.0.0' }, agent: { id: 'devin' }, signal,
    });
    const descriptor = await runtime.sessions!.resolveCloudSourceDescriptor!({
        kind: 'environment', selection: { savedEnvironmentId: 'org/owner/repo' },
    });
    const opening = { sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed' as const,
        runtimeDescriptorV1: descriptor!, connectedAccounts: [{ purpose: 'devin-rest', account }] };
    let session = await runtime.sessions!.open({ ...opening, kind: 'create' }, context);
    try {
        let cursor: string | null = null;
        const send = (id: string, text: string) => session.send({ inputIds: [id], input: { text }, delivery: { kind: 'newTurn', turnId: id } });
        const read = async () => {
            const replay = await session.readCloudTranscript!({ after: cursor, signal });
            if (replay.status !== 'replay') throw new Error(JSON.stringify(replay));
            cursor = replay.nextCursor;
            const text = replay.events.map(event => 'text' in event ? event.text : '').join('\n');
            return { ended: replay.terminalTurn && 'turnId' in replay.terminalTurn ? replay.terminalTurn.turnId : null, terminal: replay.terminalTurn, text };
        };
        await send('first', 'Which branch?');
        expect((await read()).ended).toBeNull();
        say('devin', 'main');
        acusConsumed = 1;
        pullRequests.push({ pr_url: firstPr, pr_state: 'open' });
        detail = 'waiting_for_user';
        const answered = await read();
        expect(answered.ended).toBe('first');
        expect(answered.text).toContain(firstPr);
        expect(answered.text).not.toContain('Open Devin to respond');

        // The previous wait is still reported until Devin picks the next message up.
        await send('second', 'And the tag?');
        expect(posts).toEqual(['Which branch?', 'And the tag?']);
        const pending = await read();
        expect(pending.ended).toBeNull();
        expect(pending.text).not.toContain('Open Devin to respond');
        say('devin', 'v1');
        acusConsumed = 2.5;
        pullRequests.push({ pr_url: secondPr, pr_state: 'open' });
        const next = await read();
        expect(next.ended).toBe('second');
        expect(next.text.split('\n')).toEqual(['main', 'v1', `<${firstPr}>`, `<${secondPr}>`]);

        // Only Devin itself takes an approval, so that turn stays open.
        await send('third', 'Push it');
        say('devin', 'May I push?');
        detail = 'waiting_for_approval';
        const approval = await read();
        expect(approval.ended).toBeNull();
        expect(approval.text.split('\n')).toContain('Devin is waiting for approval. Open Devin to respond.');

        // After a restart the Session is opened again, and Devin still repeats every earlier message.
        say('user', 'Typed while closed', 'webapp');
        await session.dispose();
        session = await runtime.sessions!.open({ ...opening, kind: 'resume', providerSessionId: 'devin-retained' }, context);
        cursor = null;
        const events: AgentSessionRuntimeEvent[] = [];
        session.watch(event => events.push(event));
        detail = 'waiting_for_user';
        await send('fourth', 'And now?');
        const start = events.find(event => event.kind === 'turn-start');
        expect(start?.agentTurnId).toBeTruthy();
        expect((await read()).ended).toBeNull();
        say('user', 'Typed in Devin', 'webapp');
        expect((await read()).ended).toBeNull();
        await session.dispose();
        session = await runtime.sessions!.open({ ...opening, kind: 'resume', providerSessionId: 'devin-retained' }, context);
        session.takeUpCloudTurn!({ turnId: 'fourth', agentTurnId: start!.agentTurnId! });
        expect((await read()).ended).toBeNull();

        say('devin', 'Done');
        const reopened = await read();
        expect(reopened.terminal).toMatchObject({
            kind: 'turn-failed', turnId: 'fourth', diagnostic: { code: 'devin_cloud_turn_without_answer' },
        });
        expect(reopened.text).toContain('Done');
        expect(reopened.text).toContain('Typed while closed');
        expect(reopened.text).toContain('Typed in Devin');
        for (const prompt of ['Which branch?', 'And the tag?', 'Push it', 'And now?']) expect(reopened.text).not.toContain(prompt);
    } finally {
        vi.useRealTimers();
        await session.dispose();
    }
});
