import axios from 'axios';
import { expect, it, vi } from 'vitest';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { createDeploymentVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import * as cloudflare from '../../../../../packages/plugins/deploy-cloudflare/src/index';
import { createPlatformVariablesForHost } from '../targets/platformVariablesForHost';
import { createPrepareDeploymentBindingsForHost } from './prepareDeploymentBindingsForHost';

it('refuses both artifact writes until all selected secrets open and keeps the provider value across successive Saves', async () => {
    const detail = createDeploymentEnvironmentDetailV1();
    const deploymentTarget = { pluginId: cloudflare.manifest.id, localId: 'pages' };
    const action = { pluginId: cloudflare.manifest.id, localId: 'pages-variables-sync' };
    const account = { service: { pluginId: cloudflare.manifest.id, localId: 'cloudflare' }, accountId: 'connected' };
    const link = createDeploymentTargetLinkHeaderV1({ id: 'preview-pages', environmentId: detail.environment.id, role: 'runtime',
        targetKind: 'cloudflare-pages', source: { kind: 'plugin', contribution: deploymentTarget }, machines: [], members: [],
        contentArtifactId: 'pages-link', contentHeaderVersion: 1, contentBodyVersion: 1 });
    const environment = { ...detail.environment, runtimeTargetLinkId: link.id,
        capabilities: { ...detail.environment.capabilities, manageBindings: true } };
    const linkContent = { credentialPrincipal: { kind: 'account', accountId: 'owner',
        purpose: { consumer: action, purpose: 'deploy.manage' }, target: { kind: 'account', account } },
        providerIdentity: { providerAccountId: 'a'.repeat(32), providerResourceId: 'project-exact', providerEnvironment: 'preview' },
        providerEnvironment: { kind: 'native', selection: { kind: 'preview' } }, preparedNative: { projectName: 'my-project' },
        ownedVariables: [{ key: 'KEEP', providerId: 'KEEP', desiredRevision: 1 }] };
    const vendorEnv: Record<string, { type: string; value: string }> = { KEEP: { type: 'plain_text', value: 'their-value' } };
    const requests: string[] = [];
    const http = createPluginHttpFixture({ async request(request) {
        requests.push(request.method);
        if (request.method === 'PATCH') {
            const body = JSON.parse(new TextDecoder().decode(request.body));
            for (const [key, value] of Object.entries(body.deployment_configs.preview.env_vars)) {
                if (value === null) delete vendorEnv[key];
                else vendorEnv[key] = value as { type: string; value: string };
            }
        }
        return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ success: true, errors: [], messages: [],
            result: { id: 'project-exact', name: 'my-project', deployment_configs: { preview: { env_vars: vendorEnv } } } })) };
    } });
    const refusal = new PluginError({ code: 'secret_missing' });
    const open = vi.fn(async () => { throw refusal; });
    const unused = async (): Promise<never> => { throw new Error('Unexpected secret operation'); };
    const kit = await createPluginTestkit({ manifest: cloudflare.manifest, module: cloudflare, services: { http, secrets: {
        readSavedSecret: open, saveShared: unused, get: unused, set: unused, delete: unused, status: unused,
    } } });
    const dto = (kind: string, value: unknown) => ({ revision: { headerVersion: 1, bodyVersion: 1 },
        header: { kind, title: detail.content.name }, body: JSON.stringify(value), storageMode: 'plain' as const });
    const stored = new Map([
        [environment.contentArtifactId, dto(DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, detail.content)],
        [link.contentArtifactId, dto(DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, linkContent)],
    ]);
    const writes: string[] = [];
    const accountArtifacts = {
        async read(id: string) {
            const artifact = stored.get(id);
            if (!artifact) throw new Error('Missing fixture artifact');
            return { artifactId: id, ...artifact };
        },
        async create(req: { header: { kind: string; title: string }; body: string }) {
            const artifactId = `written-${writes.length + 1}`;
            const revision = { headerVersion: 1, bodyVersion: 1 };
            writes.push(artifactId);
            stored.set(artifactId, { ...req, revision, storageMode: 'plain' });
            return { artifactId, revision };
        },
    };
    const metadata = vi.spyOn(axios, 'request').mockImplementation(async () => ({ status: 200,
        data: { ok: true, environment, targetLinks: [link] } }) as never);
    const { ownedVariables: _owned, ...provider } = linkContent;
    const platform = createPlatformVariablesForHost({ readEnvironment: async () => detail,
        withTargetRole: async (_selector, _environment, _role, run) => run({ action, admit: async () => {},
            common: { ...provider, v: 1, serverId: 'home', credentialRef: account,
                environmentId: environment.id, expectedRevision: environment.revision,
                targetLinkId: link.id, expectedTargetLinkRevision: link.revision },
        } as never) });
    const context: ActionExecutorContext = { hostReviewedChild: { invoke: async request => ({ ok: true,
        result: await kit.invokeAction(request.action.localId, request.input) }) } } as ActionExecutorContext;
    const prepare = createPrepareDeploymentBindingsForHost({ credentials: { token: 'test-token', encryption: null },
        accountArtifacts: accountArtifacts as never, serverId: 'home', serverHttpBaseUrl: 'http://127.0.0.1:1', machineId: 'machine-1',
        resolveRequestHeaders: () => ({ Authorization: 'Bearer test-token' }), preparePlatformBindings: platform.sync });
    const mode = (value: string) => createDeploymentVariableBindingV1({ name: 'APP_MODE', phase: 'runtime', source: { kind: 'value', value } });
    const secret = createDeploymentVariableBindingV1({ name: 'APP_TOKEN', phase: 'runtime',
        source: { kind: 'secret', ref: formatSharedSavedSecretRefV1('fixture'), resourceRevision: 1 } });
    const choices = { keepTheirs: ['KEEP'], useOurs: ['APP_MODE'] };
    const save = (set: Array<ReturnType<typeof createDeploymentVariableBindingV1>>, providerVariables = choices) => prepare({
        input: { serverId: 'home', environmentId: environment.id, expectedRevision: environment.revision, set, remove: [], providerVariables },
        context,
    });
    try {
        const refused = await save([mode('first-edit'), secret]);
        expect(writes).toEqual([]);
        expect(requests).toEqual([]);
        expect(open).toHaveBeenCalledTimes(1);
        expect(refused).toMatchObject({ ok: false, errorCode: 'secret_missing', details: { key: 'APP_TOKEN' }, effectAttempted: false });

        const accepted = await save([mode('first-edit')]);
        if (!('targetLinkContent' in accepted) || !accepted.targetLinkContent) throw new Error('Expected prepared Save');
        expect(vendorEnv).toMatchObject({ APP_MODE: { value: 'first-edit' }, KEEP: { value: 'their-value' } });
        // The Home CAS adopts the two artifacts emitted by the first real preparation.
        environment.contentArtifactId = accepted.contentArtifactId;
        environment.revision++;
        link.contentArtifactId = accepted.targetLinkContent.contentArtifactId;
        expect(stored.get(link.contentArtifactId)?.header).toMatchObject({ environmentId: environment.id });
        link.revision++;
        const second = await save([mode('second-edit')], { keepTheirs: [], useOurs: [] });
        expect(second).toHaveProperty('contentArtifactId');
        expect(vendorEnv).toMatchObject({ APP_MODE: { value: 'second-edit' }, KEEP: { value: 'their-value' } });
        expect(open).toHaveBeenCalledTimes(1);
    } finally { metadata.mockRestore(); await kit.dispose(); }
});
