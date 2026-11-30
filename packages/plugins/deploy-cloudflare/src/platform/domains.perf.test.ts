import { expect, it } from 'vitest';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import * as entry from '../index.js';
import { activateAccount } from '../accountRuntime.js';

const account = { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'fixture' };
const input = {
    v: 1, serverId: 'home', environmentId: 'environment', expectedRevision: 1,
    targetLinkId: 'link', expectedTargetLinkRevision: 1, credentialRef: account,
    credentialPrincipal: {
        kind: 'account', accountId: 'owner',
        purpose: { consumer: { pluginId: entry.manifest.id, localId: 'pages-inspect' }, purpose: 'deploy.manage' },
        target: { kind: 'account', account },
    },
    providerIdentity: { providerAccountId: 'a'.repeat(32), providerResourceId: 'project-exact', providerEnvironment: 'production' },
    providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
    preparedNative: { projectName: 'my-project' },
    domainId: 'domain', domain: { hostname: 'app.example.test' },
};

it('preserves project validation precedence when parallel domain GET fails faster (W3-10)', async () => {
    let releaseProject!: () => void;
    const projectGate = new Promise<void>(r => { releaseProject = r; });
    const started: string[] = [];

    const http = createPluginHttpFixture({
        async request(request) {
            const path = new URL(request.url).pathname;
            started.push(path);
            if (path.endsWith('/my-project')) {
                await projectGate;
                // Wrong project id -> must throw provider_response_invalid!
                return {
                    status: 200, headers: {},
                    body: new TextEncoder().encode(JSON.stringify({
                        success: true,
                        result: { id: 'wrong-project-id', name: 'my-project', subdomain: 'my-project.pages.dev' },
                    })),
                };
            }
            // Domain GET fails faster with 404 (deployment_unavailable)
            releaseProject();
            return {
                status: 404, headers: {},
                body: new TextEncoder().encode(JSON.stringify({ success: false, errors: [{ code: 8000007, message: 'Not found' }] })),
            };
        },
    });

    const kit = await createPluginTestkit({ manifest: entry.manifest, module: { ...entry, activateAccount }, services: { http } });
    try {
        await expect(kit.invokeAction('pages-domains-read', input)).rejects.toMatchObject({ code: 'provider_response_invalid' });
        expect(started).toHaveLength(2);
    } finally {
        await kit.dispose();
    }
});
