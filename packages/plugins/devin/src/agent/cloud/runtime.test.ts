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
