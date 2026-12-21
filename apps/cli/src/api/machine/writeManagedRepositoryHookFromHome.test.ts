import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { AutomationTriggerDefinitionBindingV1Schema, sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { buildSep3415EventSourceInstanceIdV1, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { formatPluginWebhookEndpointIdV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { MANAGED_PLUGIN_WEBHOOK_DAEMON_RPC_METHOD_V1, ManagedPluginWebhookRequestV1Schema } from '@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1';
import { SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS } from '@happier-dev/protocol/rpc';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { buildMcpEventContributionLocalId } from '@/mcp/events/projectMcpEventsToAutomationCatalog';
import { createDeferred } from '@/testkit/async/deferred';

import { registerManagedRepositoryHookFromHome } from './writeManagedRepositoryHookFromHome';

it('settles an authenticated SEP-3415 renewal when its Machine disconnects during catalog hydration', async () => {
    const home = createServer((request, response) => {
        if (request.url !== ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) {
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
    try {
        const address = home.address();
        if (!address || typeof address === 'string') throw new Error('Expected the Home HTTP address');
        const sourceConfig = { serverId: 'publisher', eventName: 'checked', delivery: 'webhook' } as const;
        const sourceInstanceId = buildSep3415EventSourceInstanceIdV1(sourceConfig);
        const binding = AutomationTriggerDefinitionBindingV1Schema.parse({
            v: 1, automationId: 'automation-one', triggerId: 'trigger-one', triggerRevision: 1,
            triggerKind: 'pluginEvent',
            eventRef: { pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
                localId: buildMcpEventContributionLocalId(sourceConfig.serverId, sourceConfig.eventName) },
            sourceSelectorId: '11111111-1111-4111-8111-111111111111',
        });
        const request = ManagedPluginWebhookRequestV1Schema.parse({
            kind: 'subscribeSep3415', endpointId: formatPluginWebhookEndpointIdV1(new Uint8Array(16).fill(1)),
            operationId: 'renewal-one', materializationId: 'materialization-one', publicUrl: 'https://home.example.test/callback',
            signingSecret: 'fixture-verifier', sourceInstanceId, binding,
            storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: 'plain', binding, definition: { v: 1, sourceInstanceId, sourceConfig,
                    displayLabel: 'Publisher event', filter: null, maximumObservationAgeMs: null },
            }),
        });
        const controller = new AbortController();
        const entered = createDeferred<'waiting'>();
        const hydration = createDeferred();
        const connectMcpEventServer = vi.fn(async () => null);
        const registered = createDeferred<(context: RpcHandlerContext) => unknown>();
        const rpc: RpcHandlerRegistrar = {
            registerHandler: (method, handler) => {
                expect(method).toBe(MANAGED_PLUGIN_WEBHOOK_DAEMON_RPC_METHOD_V1);
                registered.resolve(context => Reflect.apply(handler, undefined, [request, context]));
            },
        };
        // Keep the extra dependency in a variable so the same test compiles on RED.
        const dependencies = {
            rpc, readCredentials: async () => ({ token: 'fixture-token', encryption: null }),
            connectMcpEventServer,
            awaitMcpEventSourcesReady: () => { entered.resolve('waiting'); return hydration.promise; },
        };
        registerManagedRepositoryHookFromHome(dependencies);
        const handle = await registered.promise;
        const pending = runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, async () => await handle({
            authorization: { kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.MANAGED_PLUGIN_WEBHOOK_SERVER_ORIGIN,
                accountId: 'account-one', machineId: 'machine-one' },
            signal: controller.signal,
        }));
        try {
            expect(await Promise.race([entered.promise, pending.then(() => 'settled')])).toBe('waiting');
            controller.abort(new Error('Machine disconnected'));
            await expect(pending).resolves.toEqual({ kind: 'unavailable', code: 'target_unavailable' });
            expect(connectMcpEventServer).not.toHaveBeenCalled();
        } finally {
            hydration.resolve();
        }
    } finally {
        await new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve()));
    }
});
