import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import { writeGithubManagedRepositoryWebhook } from '@happier-dev/plugins-scm-github/managed-repository-webhook';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 } from '@happier-dev/protocol/automations/event-setup-result';
import { AutomationTriggerDefinitionBindingV1Schema, sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { formatPluginWebhookEndpointIdV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { MANAGED_PLUGIN_WEBHOOK_DAEMON_RPC_METHOD_V1, ManagedPluginWebhookRequestV1Schema } from '@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1';
import { SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS } from '@happier-dev/protocol/rpc';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createDeferred } from '@/testkit/async/deferred';

import { registerManagedRepositoryHookFromHome } from './writeManagedRepositoryHookFromHome';

it('returns the registered hook ID to Home when the serving runtime fails to retire', async () => {
    const initial = await resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}), pluginIds: [] });
    const replacement = await resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}), pluginIds: [] });
    const service = GITHUB_CONNECTED_ACCOUNT_SERVICE;
    const binding = AutomationTriggerDefinitionBindingV1Schema.parse({
        v: 1, automationId: 'automation-one', triggerId: 'trigger-one', triggerRevision: 1, triggerKind: 'pluginEvent',
        eventRef: { pluginId: service.pluginId, localId: GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 },
        sourceSelectorId: '11111111-1111-4111-8111-111111111111',
    });
    const request = ManagedPluginWebhookRequestV1Schema.parse({
        kind: 'register', endpointId: formatPluginWebhookEndpointIdV1(new Uint8Array(16).fill(1)),
        operationId: 'operation-one', materializationId: 'materialization-one', publicUrl: 'https://home.example.test/callback',
        signingSecret: 'fixture-verifier', repositoryId: '27', binding,
        storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: 'plain', binding, definition: {
                v: 1, sourceInstanceId: 'github:repository:27', displayLabel: 'Fixture repository', filter: null, maximumObservationAgeMs: null,
                sourceConfig: { v: 1, repository: { v: 1, repositoryId: '27', owner: 'fixture', name: 'project', nameWithOwner: 'fixture/project' },
                    credentialRef: { service, accountId: 'connected-account-one' } },
            },
        }),
    });
    const home = createServer((incoming, response) => {
        if (incoming.url !== ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) {
            response.writeHead(404).end();
            return;
        }
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
            mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
            updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
        }));
    });
    home.listen(0, '127.0.0.1');
    await once(home, 'listening');
    const dispose = vi.fn<typeof initial.dispose>()
        .mockRejectedValueOnce(new Error('Runtime cleanup failed'))
        .mockImplementation(options => initial.dispose(options));
    const createHook = vi.fn(async () => {
        await pluginReloadController.adoptPreparedRuntimeRegistry({
            registry: replacement, changedPluginIds: [], durableRevision: 1, runningSessionDisposition: 'retainRunningSessions',
        });
        return { status: 201, headers: {}, body: new TextEncoder().encode(JSON.stringify({ id: 123 })) };
    });
    const http = createPluginHttpFixture({
        async request(incoming) {
            if (incoming.method === 'POST') return await createHook();
            return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
                id: 27, name: 'project', full_name: 'fixture/project', owner: { login: 'fixture' },
            })) };
        },
    });
    const materialize = async () => ({ kind: 'httpHeaders' as const, headers: { Authorization: 'Bearer fixture' } });
    try {
        const lease = await pluginReloadController.acquireRuntimeRegistry({ resolveRuntimeRegistry: async () => ({
            ...initial, dispose, targetActionInvocations: {
                ...initial.targetActionInvocations,
                writeManagedGithubRepositoryHook: ({ request: operation, source, signal }) => {
                    if (operation.kind !== 'register') throw new Error('Expected hook registration');
                    return writeGithubManagedRepositoryWebhook({
                        plugin: { id: service.pluginId, version: '0.0.0' }, invokedAtMs: Date.now(),
                        requestId: operation.operationId, signal,
                        services: { http, connectedAccounts: { getBinding: async () => null, materialize, materializeListedAccount: materialize } },
                    }, { kind: 'register', ...source, publicUrl: operation.publicUrl, signingSecret: operation.signingSecret });
                },
            },
        }) });
        await lease.release();
        const registered = createDeferred<(context: RpcHandlerContext) => unknown>();
        const rpc: RpcHandlerRegistrar = {
            registerHandler: (method, handler) => {
                expect(method).toBe(MANAGED_PLUGIN_WEBHOOK_DAEMON_RPC_METHOD_V1);
                registered.resolve(context => Reflect.apply(handler, undefined, [request, context]));
            },
        };
        registerManagedRepositoryHookFromHome({
            rpc, readCredentials: async () => ({ token: 'fixture-token', encryption: null }),
        });
        const handle = await registered.promise;
        const address = home.address();
        if (!address || typeof address === 'string') throw new Error('Expected the Home HTTP address');
        await expect(runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, async () => await handle({
            authorization: { kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.MANAGED_PLUGIN_WEBHOOK_SERVER_ORIGIN,
                accountId: 'account-one', machineId: 'machine-one' },
            signal: new AbortController().signal,
        }))).resolves.toEqual({ kind: 'registered', hookId: '123' });
        expect(createHook).toHaveBeenCalledOnce();
        expect(dispose).toHaveBeenCalledOnce();
    } finally {
        try {
            await pluginReloadController.shutdown();
        } finally {
            await new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve()));
        }
    }
});
