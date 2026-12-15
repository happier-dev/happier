import { DEVIN_CLOUD_UI } from '../../ui/cloud.js';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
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
