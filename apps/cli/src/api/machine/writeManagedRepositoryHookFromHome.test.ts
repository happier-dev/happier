import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { AutomationTriggerDefinitionBindingV1Schema, sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { buildSep3415EventSourceInstanceIdV1, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { formatPluginWebhookEndpointIdV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { MANAGED_PLUGIN_WEBHOOK_DAEMON_RPC_METHOD_V1, ManagedPluginWebhookRequestV1Schema } from '@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1';
import { SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS } from '@happier-dev/protocol/rpc';

import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { McpServersSettingsV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { buildMcpEventContributionLocalId } from '@/mcp/events/projectMcpEventsToAutomationCatalog';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { clearActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { MachineMcpEventConnector } from '@/mcp/events/connectMachineMcpEventServer';
import { Client, SdkErrorCode, SdkHttpError, UnauthorizedError } from '@/mcp/sdk/client';
import { createDeferred } from '@/testkit/async/deferred';

import { registerManagedRepositoryHookFromHome } from './writeManagedRepositoryHookFromHome';

type Handle = (signal: AbortSignal) => Promise<unknown>;

/** Registers the real Machine handler and serves the Home's encryption state. */
async function withSep3415Request(input: Readonly<{
    connectMcpEventServer: MachineMcpEventConnector;
    awaitMcpEventSourcesReady?: () => Promise<void>;
    materializationId?: string;
    operation?: 'unsubscribe' | 'unsubscribeWithOtherSource';
}>, run: (handle: Handle) => Promise<void>): Promise<void> {
    const { operation, materializationId = 'materialization-one', ...dependencies } = input;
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
        const sourceConfig = { serverId: 'publisher', eventName: 'checked', input: { team: 'ENG' }, delivery: 'webhook' } as const;
        const sourceInstanceId = buildSep3415EventSourceInstanceIdV1(sourceConfig);
        const binding = AutomationTriggerDefinitionBindingV1Schema.parse({
            v: 1, automationId: 'automation-one', triggerId: 'trigger-one', triggerRevision: 1,
            triggerKind: 'pluginEvent',
            eventRef: { pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
                localId: buildMcpEventContributionLocalId(sourceConfig.serverId, sourceConfig.eventName) },
            sourceSelectorId: '11111111-1111-4111-8111-111111111111',
        });
        const request = ManagedPluginWebhookRequestV1Schema.parse({
            ...(operation ? { kind: 'unsubscribeSep3415' } : { kind: 'subscribeSep3415', signingSecret: 'fixture-verifier' }),
            endpointId: formatPluginWebhookEndpointIdV1(new Uint8Array(16).fill(1)),
            operationId: 'operation-one', materializationId, publicUrl: 'https://home.example.test/callback',
            sourceInstanceId: operation === 'unsubscribeWithOtherSource'
                ? buildSep3415EventSourceInstanceIdV1({ ...sourceConfig, input: { team: 'OPS' } })
                : sourceInstanceId,
            binding,
            storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: 'plain', binding, definition: { v: 1, sourceInstanceId, sourceConfig,
                    displayLabel: 'Publisher event', filter: null, maximumObservationAgeMs: null },
            }),
        });
        const registered = createDeferred<(context: RpcHandlerContext) => unknown>();
        const rpc: RpcHandlerRegistrar = {
            registerHandler: (method, handler) => {
                expect(method).toBe(MANAGED_PLUGIN_WEBHOOK_DAEMON_RPC_METHOD_V1);
                registered.resolve(context => Reflect.apply(handler, undefined, [request, context]));
            },
        };
        registerManagedRepositoryHookFromHome({
            rpc, readCredentials: async () => ({ token: 'fixture-token', encryption: null }), ...dependencies,
        });
        const handle = await registered.promise;
        await run(signal => runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, async () => await handle({
            authorization: { kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.MANAGED_PLUGIN_WEBHOOK_SERVER_ORIGIN,
                accountId: 'account-one', machineId: 'machine-one' },
            signal,
        })));
    } finally {
        await new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve()));
    }
}

it('settles an authenticated SEP-3415 renewal when its Machine disconnects during catalog hydration', async () => {
    const controller = new AbortController();
    const entered = createDeferred<'waiting'>();
    const hydration = createDeferred();
    const connectMcpEventServer = vi.fn(async () => null);
    await withSep3415Request({
        connectMcpEventServer,
        awaitMcpEventSourcesReady: () => { entered.resolve('waiting'); return hydration.promise; },
    }, async handle => {
        const pending = handle(controller.signal);
        try {
            expect(await Promise.race([entered.promise, pending.then(() => 'settled')])).toBe('waiting');
            controller.abort(new Error('Machine disconnected'));
            await expect(pending).resolves.toEqual({ kind: 'unavailable', code: 'target_unavailable' });
            expect(connectMcpEventServer).not.toHaveBeenCalled();
        } finally {
            hydration.resolve();
        }
    });
});

it.each([
    ['a missing sign-in', new UnauthorizedError(), 'mcp_sign_in_required'],
    ['a 401 answer', new SdkHttpError(SdkErrorCode.ClientHttpAuthentication, 'refused', { status: 401 }), 'mcp_sign_in_required'],
    ['a 403 answer', new SdkHttpError(SdkErrorCode.ClientHttpForbidden, 'refused', { status: 403 }), 'mcp_webhook_subscription_forbidden'],
    ['any other failure', new Error('refused'), 'target_unavailable'],
])('names why the MCP server refused the subscription after %s', async (_name, error, code) => {
    await withSep3415Request({
        connectMcpEventServer: async () => null,
        awaitMcpEventSourcesReady: async () => { throw error; },
    }, async handle => {
        await expect(handle(new AbortController().signal)).resolves.toEqual({ kind: 'unavailable', code });
    });
});

it('unsubscribes the exact SEP-3415 callback using the stored event arguments', async () => {
    const close = vi.fn(async () => {});
    const unsubscribeWebhook = vi.fn(async () => {});
    const connectMcpEventServer = vi.fn<MachineMcpEventConnector>(async () => ({
        client: new Client({ name: 'fixture', version: '1.0.0' }),
        close,
        requiresMachineOnlySecret: false,
        homeRenewalUrlFor: () => undefined,
        transport: { unsubscribeWebhook, listEvents: async () => ({ events: [] }), pollEvents: async () => ({ events: [] }) },
    }));
    const signal = new AbortController().signal;
    const machineId = 'machine-one';
    await withConfiguredDaemonTestHome({ prefix: 'managed-mcp-webhook-', machineId }, async () => {
        const { bindings, servers } = McpServersSettingsV1Schema.parse({
            v: 1,
            bindings: [{ id: 'publisher-binding', serverId: 'publisher', target: { t: 'allMachines' },
                enabled: true, createdAt: 1, updatedAt: 1 }],
            servers: [{
                id: 'publisher', name: 'publisher', transport: 'http',
                origin: { kind: 'machine', machineId, agentId: 'codex' },
                remote: { url: 'https://mcp.example.test', headers: {} }, env: {}, createdAt: 1, updatedAt: 2,
                toolsSnapshot: { checkedAt: 2, machineId, tools: [], events: {
                    v: 1, configUpdatedAt: 2, descriptors: [{ name: 'checked', delivery: ['webhook'] }],
                } },
            }],
        });
        setActiveAccountSettingsSnapshot({
            source: 'network', loadedAtMs: 1, settingsVersion: 1, settings: accountSettingsParse({}), settingsSecretsReadKeys: [],
            mcpServerCatalog: { status: 'ready', authority: 'active', revision: 1, diagnostics: [],
                catalog: { v: 1, bindings, servers } },
        });
        try {
            const lease = await pluginReloadController.acquireRuntimeRegistry({
                resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({
                    contributes: createResolvedContributionRegistry({}),
                    pluginIds: [SEP3415_MCP_EVENTS_PLUGIN_ID_V1],
                    resolveCurrentMachineId: () => machineId,
                    resolveAuthenticatedAccountId: async () => 'account-one',
                    connectMcpEventServer,
                }),
            });
            try {
                const materialization = lease.registry.resolveAdmittedPluginMaterializationRef?.(SEP3415_MCP_EVENTS_PLUGIN_ID_V1);
                if (!materialization) throw new Error('Expected the admitted MCP Events materialization');
                await withSep3415Request({
                    operation: 'unsubscribe', materializationId: materialization.materializationId, connectMcpEventServer,
                }, async handle => {
                    await expect(handle(signal)).resolves.toEqual({ kind: 'removed' });
                });
            } finally {
                await lease.release();
            }
        } finally {
            await pluginReloadController.shutdown();
            clearActiveAccountSettingsSnapshot();
        }
    });
    expect(connectMcpEventServer).toHaveBeenCalledExactlyOnceWith('publisher', signal);
    expect(unsubscribeWebhook).toHaveBeenCalledExactlyOnceWith({
        name: 'checked', arguments: { team: 'ENG' }, callbackUrl: 'https://home.example.test/callback',
    }, signal);
    expect(close).toHaveBeenCalledOnce();
});

it('refuses a SEP-3415 unsubscribe for another source before connecting', async () => {
    const connectMcpEventServer = vi.fn(async () => null);
    await withSep3415Request({ operation: 'unsubscribeWithOtherSource', connectMcpEventServer }, async handle => {
        await expect(handle(new AbortController().signal)).resolves.toEqual({
            kind: 'unavailable', code: 'mcp_webhook_source_identity_mismatch',
        });
    });
    expect(connectMcpEventServer).not.toHaveBeenCalled();
});
