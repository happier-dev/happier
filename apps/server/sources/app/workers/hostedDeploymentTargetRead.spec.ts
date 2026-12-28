import { describe, expect, it } from 'vitest';

import { createHostedDeploymentHttp } from './hostedDeploymentTargetRead';
import { readPlatformDeploymentTarget, runPlatformTargetRole } from './platformTargetRole';

const workers = 'happier.deploy.cloudflare/cloudflare-workers';
const servingVersion = '11111111-1111-4111-8111-111111111111';
const account = { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'fixture' };
const running = {
    v: 1, serverId: 'home', environmentId: 'environment', expectedRevision: 1, targetLinkId: 'link',
    expectedTargetLinkRevision: 1, deploymentId: 'receipt', expectedDeploymentRevision: 1, actionOperationId: 'operation',
    operation: 'deploy', providerDeploymentId: 'native-build', credentialRef: account,
    credentialPrincipal: { kind: 'account', accountId: 'owner', purpose: {
        consumer: { pluginId: 'happier.deploy.cloudflare', localId: 'workers-observe' }, purpose: 'deploy.manage' },
        target: { kind: 'account', account } },
    providerIdentity: { providerAccountId: 'account', providerResourceId: 'worker-tag', providerEnvironment: 'script:app' },
    providerEnvironment: { kind: 'native', selection: { kind: 'script', scriptName: 'app' } },
    preparedNative: { projectName: 'app', scriptName: 'app', workerTag: 'worker-tag', triggerUuid: 'trigger' },
};

/** The provider's API and the public site are the only substituted boundary. */
function network(subdomain: Readonly<{ enabled: boolean; url?: string }>, publicStatus = 200) {
    const sent: { url: string; method: string; redirect?: string; authorization: string | null }[] = [];
    const fetchProvider: typeof fetch = async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        sent.push({ url: request.url, method: request.method, redirect: init?.redirect, authorization: request.headers.get('authorization') });
        if (url.origin !== 'https://api.cloudflare.com') return new Response('site', { status: publicStatus });
        return Response.json({ success: true, errors: [], result: url.searchParams.has('version_ids')
            ? { builds: { [servingVersion]: { build_uuid: 'native-build' } } }
            : url.pathname.endsWith('/builds/native-build') ? { build_uuid: 'native-build', status: 'stopped', build_outcome: 'success' }
                : url.pathname.endsWith('/deployments') ? { deployments: [{ versions: [{ version_id: servingVersion, percentage: 100 }] }] }
                    : { id: 'worker-tag', name: 'app', subdomain } });
    };
    const http = createHostedDeploymentHttp(readPlatformDeploymentTarget(workers), 'fixture-bearer', fetchProvider);
    return { sent, http, observe: () => runPlatformTargetRole(workers, 'observe', running, { http, signal: new AbortController().signal, now: () => 42 }) };
}

describe('Home deployment address check', () => {
    it.each([200, 404])('asks the Worker address once without the Cloudflare sign-in (%i)', async status => {
        const { sent, observe } = network({ enabled: true, url: 'https://app.team.workers.dev' }, status);
        await expect(observe()).resolves.toMatchObject(status === 200
            ? { state: 'succeeded', urls: ['https://app.team.workers.dev'] }
            : { state: 'succeeded', publicAddressFailure: { url: 'https://app.team.workers.dev', httpStatus: 404 } });
        expect(sent.filter(request => !request.url.startsWith('https://api.cloudflare.com/'))).toEqual([
            { url: 'https://app.team.workers.dev/', method: 'GET', redirect: 'manual', authorization: null },
        ]);
        expect(sent.filter(request => request.url.startsWith('https://api.cloudflare.com/'))
            .every(request => request.authorization === 'Bearer fixture-bearer')).toBe(true);
    });

    it('asks no address that is switched off', async () => {
        const { sent, observe } = network({ enabled: false });
        await expect(observe()).resolves.toMatchObject({ state: 'succeeded', urls: [] });
        expect(sent.length).toBeGreaterThan(0);
        expect(sent.every(request => request.url.startsWith('https://api.cloudflare.com/'))).toBe(true);
    });

    it.each([
        { url: 'https://workers.dev.example.test/', method: 'GET' },
        { url: 'http://app.team.workers.dev/', method: 'GET' },
        { url: 'https://app.team.workers.dev:8443/', method: 'GET' },
        { url: 'https://app.team.workers.dev/', method: 'POST' },
    ] as const)('refuses any other request without a sign-in ($method $url)', async request => {
        const { sent, http } = network({ enabled: false });
        await expect(http.request({ ...request, redirect: 'manual' })).rejects.toMatchObject({ code: 'deployment_access_denied' });
        expect(sent).toEqual([]);
    });
});
