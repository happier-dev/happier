import { expect, it } from 'vitest';
import { DeploymentDomainContentV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import * as cloudflare from '@happier-dev/plugins-deploy-cloudflare';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { HostReviewedChildInvocationV1 } from '@happier-dev/protocol/actions/executor/types';
import { prepareOwnServerDomainReviewedChildren } from './ownServerDomainActions';
import { disableCloudflareDomainForHost } from './cloudflareDomainPreparation';

it.each([
    { pluginId: 'example.ingress', localId: 'cloudflare', admitted: false },
    { pluginId: 'happier.deploy.cloudflare', localId: 'another-service', admitted: false },
    { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare', admitted: true },
])('admits only the declared ingress supplier during review and removal ($pluginId/$localId)', async ({ pluginId, localId, admitted }) => {
    const environment = createDeploymentEnvironmentDetailV1();
    const link = environment.targetLinks[0]!.targetLink;
    const content = DeploymentDomainContentV1Schema.parse({ hostname: 'app.example.test',
        target: { service: 'web', containerPort: 8080 },
        ingress: { provider: { kind: 'builtin', id: 'cloudflareNamed' },
            config: { hostname: 'app.example.test', controller: { accountId: 'vendor', zoneId: 'zone',
                tunnel: { kind: 'create', name: 'app' }, owned: [], dnsOwnership: [],
                connector: { imageRef: 'connector:1', version: '1' } } },
            credentialRefs: [{ purpose: 'tunnel.manage', credentialRef: { kind: 'connectedAccount',
                account: { service: { pluginId, localId }, accountId: 'profile' } } }] } });
    const unexpected = async (): Promise<never> => { throw new Error('No native effect during review'); };
    const plan = await prepareOwnServerDomainReviewedChildren({ actionId: 'deployments.domains.add', context: {},
        input: { serverId: 'home', environmentId: environment.environment.id, domainId: 'domain',
            expectedRevision: environment.environment.revision, targetLinkId: link.id,
            expectedTargetLinkRevision: link.revision, requestKey: 'review', content } }, {
        readEnvironment: async () => environment, storage: unexpected, open: unexpected,
        dispatch: unexpected, readReceipt: unexpected, readInstallation: unexpected,
    });
    const recovered: HostReviewedChildInvocationV1 = { action: { pluginId, localId: 'cloudflare-named/disable' },
        role: 'disable', input: { accountId: 'vendor', zoneId: 'zone', tunnelName: 'app',
            owned: [{ hostname: 'app.example.test', expectedService: 'http://caddy:8080' }], dnsOwnership: [] } };
    const invoked: HostReviewedChildInvocationV1[] = [];
    const context = { hostReviewedChild: { preparedChildren: [recovered], invoke: async (request: HostReviewedChildInvocationV1) => {
        invoked.push(request);
        return { ok: true as const, result: { kind: 'verified' } };
    } } };
    if (!admitted) {
        expect(plan).toMatchObject({ ok: false, errorCode: 'connected_account_required' });
        await expect(disableCloudflareDomainForHost(content, context, false, undefined))
            .rejects.toMatchObject({ code: 'connected_account_required' });
        expect(invoked).toEqual([]);
        return;
    }
    expect(plan).toMatchObject({ children: [{ action: { pluginId, localId: 'cloudflare-named/configure' }, role: 'configure' }] });
    const wrongAction = { ...recovered, action: { pluginId, localId: 'cloudflare-named/configure' } };
    await expect(disableCloudflareDomainForHost(content, { hostReviewedChild: { ...context.hostReviewedChild,
        preparedChildren: [wrongAction] } }, false, undefined))
        .rejects.toMatchObject({ code: 'required_fact_unavailable', details: { requiredFact: 'reviewed_cloudflare_child' } });
    expect(invoked).toEqual([]);
    await disableCloudflareDomainForHost(content, context, false, undefined);
    expect(invoked).toEqual([recovered]);
    invoked.length = 0;
    await disableCloudflareDomainForHost({ ...content,
        cloudflarePreparation: { tunnelId: 'retained', owned: [], dnsOwnership: [] } }, context, false, undefined);
    expect(invoked).toMatchObject([{ action: { pluginId, localId: 'cloudflare-named/disable' }, role: 'disable',
        input: { tunnelId: 'retained' } }]);
});

it('retires both reviewed unprepared Domains on a shared Cloudflare tunnel', async () => {
    const accountId = 'a'.repeat(32), zoneId = 'b'.repeat(32);
    const tunnelId = '61bc2c65-9253-4917-8f74-05587547bfa2';
    const tunnelName = 'shared';
    const credentialRef = { service: { pluginId: cloudflare.manifest.id, localId: 'cloudflare' }, accountId: 'profile' };
    const service = 'http://caddy:8080';
    const owned = [{ hostname: 'first.example.test', path: '/first' }, { hostname: 'second.example.test', path: '/second' }];
    const unrelated = { hostname: 'other.example.test', service: 'http://other:8080' };
    const fallback = { service: 'http_status:404' };
    let config = { ingress: [...owned.map(route => ({ ...route, service })), unrelated, fallback] };
    const records = new Map([...owned, unrelated].map(({ hostname }) => [hostname,
        { id: hostname, name: hostname, type: 'CNAME', content: `${tunnelId}.cfargotunnel.com`, proxied: true, ttl: 1 }]));
    const tunnel = { id: tunnelId, name: tunnelName, account_tag: accountId, deleted_at: null, config_src: 'cloudflare' };
    const http = createPluginHttpFixture({ async request(request) {
        const url = new URL(request.url);
        const method = request.method ?? 'GET';
        let result: unknown;
        if (method === 'GET' && url.pathname.endsWith('/cfd_tunnel')) result = [tunnel];
        else if (method === 'GET' && url.pathname.endsWith(`/cfd_tunnel/${tunnelId}`)) result = tunnel;
        else if (url.pathname.endsWith('/configurations') && (method === 'GET' || method === 'PUT')) {
            if (method === 'PUT') config = JSON.parse(new TextDecoder().decode(request.body)).config;
            result = { tunnel_id: tunnelId, version: 1, config };
        } else if (method === 'GET' && url.pathname.endsWith('/dns_records')) {
            const name = url.searchParams.get('name');
            result = [...records.values()].filter(record => record.name === name);
        } else if (method === 'DELETE' && url.pathname.includes('/dns_records/')) {
            const id = url.pathname.split('/').at(-1)!;
            records.delete(id);
            result = { id };
        } else throw new Error(`Unexpected Cloudflare request ${method} ${url.pathname}`);
        return { status: 200, finalUrl: request.url, headers: {},
            body: new TextEncoder().encode(JSON.stringify({ success: true, result, result_info: { total_pages: 1 } })) };
    } });
    const kit = await createPluginTestkit({ manifest: cloudflare.manifest, module: cloudflare, services: { http } });
    try {
        const action = { pluginId: cloudflare.manifest.id, localId: 'cloudflare-named/disable' };
        const preparedChildren = owned.map(route => ({ action, role: 'disable',
            input: { credentialRef, accountId, zoneId, tunnelName, owned: [{ ...route, expectedService: service }], dnsOwnership: [] } }));
        const context = { hostReviewedChild: { preparedChildren, async invoke(request: HostReviewedChildInvocationV1) {
            return { ok: true as const, result: await kit.invokeAction(action.localId, request.input) };
        } } };
        for (const { hostname, path } of owned) {
            const content = DeploymentDomainContentV1Schema.parse({ hostname, target: { service: 'web', containerPort: 8080, path },
                ingress: { provider: { kind: 'builtin', id: 'cloudflareNamed' },
                    config: { hostname, controller: { accountId, zoneId, tunnel: { kind: 'create', name: tunnelName },
                        owned: [], dnsOwnership: [], connector: { imageRef: 'connector:1', version: '1' } } },
                    credentialRefs: [{ purpose: 'tunnel.manage', credentialRef: { kind: 'connectedAccount', account: credentialRef } }] } });
            await disableCloudflareDomainForHost(content, context, false, undefined);
        }
        expect(config.ingress).toEqual([unrelated, fallback]);
        expect([...records.keys()]).toEqual([unrelated.hostname]);
    } finally { await kit.dispose(); }
});
