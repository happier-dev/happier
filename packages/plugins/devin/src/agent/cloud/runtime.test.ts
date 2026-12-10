import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import { expect, it, vi } from 'vitest';

import { createDevinCloudRuntime } from './runtime.js';

it('refuses a requester whose admitted Cloud credential is for another organization before any Devin request', async () => {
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
    const descriptor = { v: 1, agentId: 'devin', agent: { source: 'cloud', organizationId: 'org-owner', repo: 'fixture/repo' } } as const;

    await expect(runtime.sessions!.open({
        sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed',
        kind: 'resume', providerSessionId: 'devin-retained', runtimeDescriptorV1: descriptor,
        connectedAccounts: [{ purpose: 'devin-rest', account: requesterAccount }],
    }, context)).rejects.toMatchObject({ code: 'devin_cloud_organization_mismatch' });
    expect(materialize).toHaveBeenCalledOnce();
    expect(materialize).toHaveBeenCalledWith('devin-rest', expect.anything(), { expectedAccount: requesterAccount, signal });
    expect(vendorRequest).not.toHaveBeenCalled();
});
