import { DEVIN_CLOUD_UI } from '../../ui/cloud.js';
import type { AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import { expect, it, vi } from 'vitest';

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

it('lets the person answer in Happier once Devin has replied and waits for them', async () => {
    const signal = new AbortController().signal;
    let detail = 'working';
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
            url: 'https://app.devin.ai/sessions/devin-retained', acus_consumed: 0, pull_requests: [] };
        if (input.method === 'POST') {
            const body = JSON.parse(new TextDecoder().decode(input.body));
            posts.push(body.prompt ?? body.message);
            say('user', posts.at(-1)!, 'api');
            return json(input.url, state);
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
            return { ended: replay.terminalTurn && 'turnId' in replay.terminalTurn ? replay.terminalTurn.turnId : null, text };
        };
        await send('first', 'Which branch?');
        expect((await read()).ended).toBeNull();
        say('devin', 'main');
        detail = 'waiting_for_user';
        const answered = await read();
        expect(answered.ended).toBe('first');
        expect(answered.text).not.toContain('Open Devin to respond');

        // The previous wait is still reported until Devin picks the next message up.
        await send('second', 'And the tag?');
        expect(posts).toEqual(['Which branch?', 'And the tag?']);
        expect((await read()).ended).toBeNull();
        say('devin', 'v1');
        const next = await read();
        expect(next.ended).toBe('second');
        // Both prompts already stand in the transcript as the person's own messages.
        expect(next.text).not.toContain('Which branch?');
        expect(next.text).not.toContain('And the tag?');

        // Only Devin itself takes an approval, so that turn stays open.
        await send('third', 'Push it');
        say('devin', 'May I push?');
        detail = 'waiting_for_approval';
        const approval = await read();
        expect(approval.ended).toBeNull();
        expect(approval.text).toContain('Open Devin to respond');

        // After a restart the Session is opened again, and Devin still repeats every earlier message.
        say('user', 'Typed while closed', 'webapp');
        await session.dispose();
        session = await runtime.sessions!.open({ ...opening, kind: 'resume', providerSessionId: 'devin-retained' }, context);
        cursor = null;
        detail = 'working';
        await send('fourth', 'And now?');
        say('user', 'Typed in Devin', 'webapp');
        say('devin', 'Done');
        detail = 'waiting_for_user';
        const reopened = await read();
        expect(reopened.ended).toBe('fourth');
        expect(reopened.text).toContain('Typed while closed');
        expect(reopened.text).toContain('Typed in Devin');
        for (const prompt of ['Which branch?', 'And the tag?', 'Push it', 'And now?']) expect(reopened.text).not.toContain(prompt);
    } finally {
        vi.useRealTimers();
        await session.dispose();
    }
});
