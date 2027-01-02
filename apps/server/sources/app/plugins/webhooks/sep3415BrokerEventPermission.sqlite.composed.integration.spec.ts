import type { PluginApi } from "@happier-dev/plugin-sdk";
import { admitAccountWritePolicy } from "@happier-dev/protocol";
import { createAccountScopedCryptoMaterialSnapshotV1 } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { PluginWebhookActionResultV1Schema } from "@happier-dev/protocol/plugins/webhooks/deliveryV1";
import { createActionExecuteFailureError, isActionExecuteFailure } from "@happier-dev/protocol/actions/actionExecutionResult";
import { admitAutomationEventV1 } from "@/app/automations/automationEventAdmissionService";
import { readAutomationEventStoredDefinitionsV1 } from "@/app/automations/automationEventStoredDefinitionService";
import { reportAutomationEventSourceStatusV1 } from "@/app/automations/automationEventSourceStatusService";
import {
    accountEncryptionCurrentnessSelect,
    projectAccountEncryptionCurrentnessFromRow,
} from "@/app/encryption/accountEncryptionCurrentness";
import {
    claimPluginWebhookDeliveryV1,
    completePluginWebhookDeliveryV1,
    failPluginWebhookDeliveryV1,
    renewPluginWebhookDeliveryV1,
} from "./claimStore";
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import {
    enrollInstalledBrokerWebhookVerifier,
    prepareInstalledBrokerWebhookVerifierWithdrawal,
    withdrawInstalledBrokerWebhookVerifier,
} from '../../../../../ui/sources/sync/api/plugins/webhooks/brokerVerifier';
import { withInstalledBrokerJobSigningSeed } from '../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming';
import { plainInstalledBrokerSignerKey } from '../../../../../ui/sources/sync/ops/actions/plainInstalledBrokerSigner';
import { writeDeviceLocalStorageString } from '../../../../../ui/sources/auth/storage/deviceLocalStorage';
import { BROKER_ENTRIES_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BROKER_PERMISSIONS_PATH_V1,
    BrokerPermissionEnrollmentV1Schema,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS } from '@happier-dev/protocol/rpc';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { McpServersSettingsV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { ManagedPluginWebhookRequestV1Schema, ManagedPluginWebhookResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1';
import type { ForwardManagedPluginWebhookOperation } from '@/app/api/socket/managedPluginWebhookDispatcher';
import { renewManagedSep3415WebhooksOnMachineOnline } from './sep3415WebhookIngress';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { createPrivateDeploymentBroker } from '@/app/deployments/privateBroker/privateDeploymentBroker';
import { createBrokerTestDatabase, signBrokerSignerChange } from '@/app/deployments/privateBroker/privateBroker.testFixture';
import { randomBytes, randomUUID } from "node:crypto";
import tweetnacl from "tweetnacl";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
    AutomationTriggerDefinitionBindingV1Schema,
    openAutomationTriggerDefinitionStoredEnvelopeV1,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
} from "@happier-dev/protocol";
import {
    AutomationDefinitionDetailSchema,
    AutomationDefinitionDetailsResponseSchema,
    AutomationDeleteResponseSchema,
} from "@happier-dev/protocol/automations/automationApiV3";
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from "@happier-dev/protocol/automations/automationWorkflowRecipeV2";
import {
    PluginWebhookActionHttpPathsV1,
    formatPluginWebhookEndpointIdV1,
} from "@happier-dev/protocol/plugins/webhooks/endpointV1";
import {
    buildSep3415EventSourceInstanceIdV1,
    SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1,
} from "@happier-dev/protocol/mcp/protocol2026V1";
import { createPluginAvailabilityOperations } from "@/app/plugins/availability/operations";
import { registerAutomationV3Routes } from "@/app/api/routes/automations/registerAutomationV3Routes";
import { registerPluginWebhookEndpointRoutes } from "@/app/api/routes/plugins/webhooks/registerPluginWebhookEndpointRoutes";
import { registerPluginWebhookIngressRoute } from "@/app/api/routes/plugins/webhooks/registerPluginWebhookIngressRoute";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { db } from "@/storage/db";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";
import { createAccountTokenForTests } from "@/testkit/lightSqliteHarness";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { retargetPluginWebhookEndpointV1, revokePluginWebhookEndpointV1 } from "./endpointStore";
import { seedOfflineAutomationTriggerFixture, signStandardWebhook } from './sep3415WebhookIngress.testkit';

vi.mock('@react-native-async-storage/async-storage', () => {
    const stored = new Map<string, string>();
    return { default: {
        getItem: async (key: string) => stored.get(key) ?? null,
        setItem: async (key: string, value: string) => { stored.set(key, value); },
        removeItem: async (key: string) => { stored.delete(key); },
    } };
});

vi.mock('react-native', async original => {
    const module = await original<typeof import('react-native')>();
    return { ...module, Platform: { ...module.Platform, OS: 'ios' } };
});

vi.mock('expo-secure-store', () => {
    const stored = new Map<string, string>();
    return {
        getItemAsync: async (key: string) => stored.get(key) ?? null,
        setItemAsync: async (key: string, value: string) => { stored.set(key, value); },
        deleteItemAsync: async (key: string) => { stored.delete(key); },
    };
});

const SERVER_IDENTITY_ID = 'srv_sep3415BrokerEventPermission';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({
        tempDirPrefix: "happier-sep3415-broker-event-",
        initAuth: true,
        initEncrypt: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID },
    });
}, 120_000);

afterAll(async () => {
    await harness?.close();
});

describe("SEP-3415 Broker Workflow permissions", () => {
    it.each([
        ["plain", "existing"], ["e2ee", "existing"],
        ["plain", "managed"], ["e2ee", "managed"],
    ] as const)("uses a signed Broker event permission for its pinned Workflow trigger (%s, %s)", async (mode, journey) => {
        const recipient = tweetnacl.box.keyPair();
        const account = await db.account.create({ data: {
            encryptionMode: mode,
            ...(mode === "e2ee" ? createSignedAccountContentBinding(recipient.publicKey) : { publicKey: randomUUID() }),
        } });
        const fixture = await seedOfflineAutomationTriggerFixture(null, account);
        const sibling = await seedOfflineAutomationTriggerFixture(null, fixture.account);
        const source = { serverId: "linear-server", eventName: "issues.opened", delivery: "webhook", input: { team: "ENG" } } as const;
        const sourceIdentity = buildSep3415EventSourceInstanceIdV1(source);
        const machineInstallationId = randomUUID();
        const managedMachine = journey === 'managed' && mode === 'e2ee';
        const withMachine = managedMachine
            ? (await import('../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit')).withConfiguredDaemonTestHome
            : undefined;
        const exercise = async () => {
        let materializationId = randomUUID();
        let invokeMachine: ForwardManagedPluginWebhookOperation | undefined;
        let machineToken: string | undefined;
        let releaseMachine: (() => Promise<void>) | undefined;
        const pluginVersion = "1.0.0";
        const { cliRoot, declareMachineMcpEvents } = await import("../../../../../cli/scripts/testkit/sep3415Events");
        const declaration = declareMachineMcpEvents({
            sources: [{ id: source.serverId, title: "Linear", descriptors: [{ name: source.eventName, delivery: ["poll", "webhook"] }] }],
            cliRoot, version: pluginVersion,
            readHistoryGapTransport: () => null,
            acknowledgeHistoryGap: async () => ({ kind: "stale" }),
        });
        if (!declaration) throw new Error("Missing Machine MCP declaration");
        const manifest = declaration.module.manifest;
        const event = manifest.contributes.events.find(candidate => candidate.automation?.eligible === true);
        if (!event) throw new Error("Missing eligible Machine MCP Event");
        const eventRef = { pluginId: manifest.id, localId: event.id };
        const material = { type: "dataKey" as const, machineKey: recipient.secretKey };
        const snapshot = createAccountScopedCryptoMaterialSnapshotV1({
            accountEncryptionMode: "e2ee", material, dataKeyPublicKey: recipient.publicKey,
        });
        const subscribed: Array<{ signingSecret: string; callbackUrl: string }> = [];
        const unsubscribed: string[] = [];
        let signedIn = false;
        let offerLegacySigningSecret = false;
        let homeAddress: string | undefined;
        const forward = vi.fn<ForwardManagedPluginWebhookOperation>(request =>
            invokeMachine?.(request) ?? Promise.resolve({ kind: 'unavailable', code: 'mcp_sign_in_required' }));
        if (managedMachine) {
            const [{ runWithServerHttpBaseUrl }, { registerManagedRepositoryHookFromHome }, { Client, UnauthorizedError },
                { createResolvedContributionRegistry }, { resolveExecutablePluginRuntimeRegistry },
                { pluginReloadController }, settings] = await Promise.all([
                import('../../../../../cli/src/api/client/serverHttpBaseUrl'),
                import('../../../../../cli/src/api/machine/writeManagedRepositoryHookFromHome'),
                import('../../../../../cli/src/mcp/sdk/client'),
                import('../../../../../cli/src/plugins/projection/registry/createResolvedContributionRegistry'),
                import('../../../../../cli/src/plugins/runtime/resolveExecutablePluginRuntimeRegistry'),
                import('../../../../../cli/src/plugins/runtime/reload/singleton'),
                import('../../../../../cli/src/settings/accountSettings/activeAccountSettingsSnapshot'),
            ]);
            const catalog = McpServersSettingsV1Schema.parse({
                v: 1,
                bindings: [{ id: 'events', serverId: source.serverId, target: { t: 'allMachines' },
                    enabled: true, createdAt: 1, updatedAt: 1 }],
                servers: [{ id: source.serverId, name: 'linear', transport: 'http',
                    origin: { kind: 'machine', machineId: fixture.machineId, agentId: 'codex' },
                    remote: { url: 'https://mcp.example.test', headers: {} }, env: {}, createdAt: 1, updatedAt: 2,
                    toolsSnapshot: { checkedAt: 2, machineId: fixture.machineId, tools: [], events: {
                        v: 1, configUpdatedAt: 2, descriptors: [{ name: source.eventName, delivery: ['poll', 'webhook'] }],
                    } } }],
            });
            settings.setActiveAccountSettingsSnapshot({
                source: 'network', loadedAtMs: 1, settingsVersion: 1, settings: accountSettingsParse({}), settingsSecretsReadKeys: [],
                mcpServerCatalog: { status: 'ready', authority: 'active', revision: 1, diagnostics: [], catalog },
            });
            const connectMcpEventServer: import('../../../../../cli/src/mcp/events/connectMachineMcpEventServer').MachineMcpEventConnector =
                async serverId => {
                    expect(serverId).toBe(source.serverId);
                    if (!signedIn) throw new UnauthorizedError();
                    return {
                        client: new Client({ name: 'fixture', version: '1.0.0' }),
                        close: async () => {},
                        requiresMachineOnlySecret: false,
                        homeRenewalFor: () => undefined,
                        transport: {
                            listEvents: async () => ({ events: [] }), pollEvents: async () => ({ events: [] }),
                            subscribeWebhook: async ({ signingSecret, callbackUrl }) => {
                                expect(signingSecret).toMatch(/^whsec_/);
                                subscribed.push({ signingSecret, callbackUrl });
                                return { id: 'sub_private', refreshBefore: new Date(Date.now() + (subscribed.length === 1 ? 30 : 120) * 60_000).toISOString() };
                            },
                            unsubscribeWebhook: async ({ callbackUrl }) => { unsubscribed.push(callbackUrl); },
                        },
                    };
                };
            const lease = await pluginReloadController.acquireRuntimeRegistry({
                resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({
                    contributes: createResolvedContributionRegistry({}), pluginIds: [manifest.id],
                    resolveCurrentMachineId: () => fixture.machineId, resolveAuthenticatedAccountId: async () => account.id,
                    connectMcpEventServer,
                }),
            });
            releaseMachine = async () => {
                await lease.release();
                await pluginReloadController.shutdown();
                settings.clearActiveAccountSettingsSnapshot();
            };
            const admitted = lease.registry.resolveAdmittedPluginMaterializationRef?.(manifest.id);
            if (!admitted) throw new Error('Missing enrolled Machine webhook materialization');
            materializationId = admitted.materializationId;
            machineToken = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
            registerManagedRepositoryHookFromHome({
                rpc: { registerHandler: (_method, handler) => {
                    invokeMachine = ({ target, operation }) => {
                        expect(target).toEqual({ accountId: account.id, machineId: fixture.machineId, installationId: machineInstallationId });
                        if (!homeAddress) throw new Error('The Machine needs a listening Home');
                        return runWithServerHttpBaseUrl(homeAddress, async () => ManagedPluginWebhookResultV1Schema.parse(
                            await Reflect.apply(handler, undefined, [ManagedPluginWebhookRequestV1Schema.parse(
                                offerLegacySigningSecret && operation.kind === 'subscribeSep3415'
                                    ? { ...operation, signingSecret: 'whsec_bGVnYWN5' } : operation,
                            ), {
                                authorization: { kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.MANAGED_PLUGIN_WEBHOOK_SERVER_ORIGIN,
                                    accountId: target.accountId, machineId: target.machineId },
                                signal: new AbortController().signal,
                            }]),
                        ));
                    };
                } },
                readCredentials: async () => ({ token: machineToken!, encryption: { ...material, publicKey: recipient.publicKey } }),
                connectMcpEventServer,
            });
        }
        try {
        await db.machine.update({
            where: { accountId_id: { accountId: account.id, id: fixture.machineId } },
            data: { installationId: machineInstallationId, active: true, lastActiveAt: new Date(),
                pluginMaterializationRevision: 1n,
                operationProtocolCapabilities: { pluginWebhookClaim: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1 },
        });
        await db.pluginMachineMaterialization.create({ data: {
            accountId: account.id, serverIdentityId: SERVER_IDENTITY_ID, machineId: fixture.machineId,
            materializationId, pluginId: declaration.module.manifest.id, version: pluginVersion,
            sourceClass: "bundledFirstParty", portableRelease: false, uiArtifacts: [], enabled: true,
            trustState: "trusted", observedAt: new Date(),
        } });
        await createPluginAvailabilityOperations({ resolveHostingCapability: () => ({ enabled: false }) }).claimCollectionWriters({
            accountId: account.id, input: { manifest: declaration.module.manifest },
            publisher: { machineId: fixture.machineId, installationId: machineInstallationId },
        });
        const opaqueRouteId = `opaque_sep3415_${randomUUID()}`;
        const endpointId = formatPluginWebhookEndpointIdV1(randomBytes(16));
        const route = await db.pluginWebhookRoute.create({
            data: {
                opaqueRouteId,
                routingKind: "accountEndpoint",
                verifierKind: "standard_webhooks_v1",
                enabled: true,
                policyVersion: 1,
            },
            select: { id: true },
        });
        await db.pluginWebhookEndpoint.create({
            data: {
                id: endpointId,
                accountId: fixture.account.id,
                pluginId: "happier.mcp.events",
                webhookContributionId: "sep3415-standard-webhook",
                handlerActionId: SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1,
                sourceInstanceId: sourceIdentity,
                setupKind: "accountEndpointV1",
                routeId: route.id,
                routingKind: "accountEndpoint",
                routingPolicy: { sep3415Subscription: {
                    v: 1, subscriptionId: "sub_signed_route", eventName: "issues.opened",
                    callbackUrl: `https://home.happier.example/v1/plugins/webhooks/${opaqueRouteId}`,
                    requiresMachineOnlySecret: false,
                } },
                enabled: true,
                revision: 1,
                targetMachineId: fixture.machineId,
                targetMachineInstallationId: machineInstallationId,
                targetMaterializationId: materializationId,
                targetPluginVersion: pluginVersion,
            },
        });
        await db.pluginWebhookRoute.update({
            where: { id: route.id },
            data: { accountEndpointId: endpointId },
        });
        await db.automationTrigger.updateMany({
            where: { id: { in: [fixture.triggerId, sibling.triggerId] } }, data: { webhookEndpointId: endpointId },
        });
        const writePolicy = admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null });
        const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/repo', prompt: 'Review the issue' });
        if (recipe.workflow.t !== 'plain') throw new Error('Expected the open Workflow fixture');
        const storedRecipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            ...recipe,
            workflow: mode === 'plain' ? recipe.workflow : {
                t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy, kind: 'automation_template_payload', material,
                    payload: recipe.workflow.v, randomBytes }),
            },
        });
        if (storedRecipe.kind !== 'available') throw new Error('Workflow recipe unavailable');
        await db.automation.update({ where: { id: fixture.automation.id }, data: {
            templateCiphertext: storedRecipe.serialized, workflowDefinitionId: null,
        } });
        if (mode === "e2ee") {
            await db.automationEventCatalogState.upsert({
                where: { accountId: account.id }, create: { accountId: account.id, eventSourceDefinitionsRevision: 1n },
                update: { eventSourceDefinitionsRevision: { increment: 1n } },
            });
            await db.automationAssignment.updateMany({
                where: { automationId: sibling.automation.id }, data: { machineId: fixture.machineId },
            });
        }
        for (const candidate of [fixture, sibling]) {
                const definition = sealAutomationTriggerDefinitionStoredEnvelopeV1({
                    ...(mode === 'e2ee' ? { mode, writePolicy, material, randomBytes } : { mode }),
                    binding: { v: 1, automationId: candidate.automation.id, triggerId: candidate.triggerId,
                        triggerRevision: 1, triggerKind: "pluginEvent", eventRef, sourceSelectorId: candidate.sourceSelectorId },
                    definition: { v: 1, sourceInstanceId: sourceIdentity, sourceConfig: source,
                        displayLabel: "Issues opened", filter: null, maximumObservationAgeMs: null },
                });
                await db.automationTrigger.update({
                    where: { id: candidate.triggerId },
                    data: { eventLocalId: eventRef.localId, definitionEnvelope: JSON.stringify(definition) },
                });
        }
        const app = createAuthenticatedTestApp(managedMachine ? { authentication: 'real' } : {});
        const authentication = machineToken ? { authorization: `Bearer ${machineToken}` } : { 'x-test-user-id': account.id };
        app.decorate('forwardManagedPluginWebhookToMachine', forward);
        const storage = await createBrokerTestDatabase();
        const submitToken = randomBytes(32).toString('base64url');
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const key = { keyId: 'private-workflow-webhook-key', publicKey, privateKey };
        const scope = { v: 1 as const, homeId: SERVER_IDENTITY_ID, brokerId: 'private-events-broker', accountId: fixture.account.id };
        const restoredAt = Math.floor(Date.now() / 1000) * 1000 - 120_000;
        const broker = await createPrivateDeploymentBroker({ databaseUrl: storage.url, brokerId: scope.brokerId, key,
            restoredAt, proofLifetimeMs: 60_000, submissionTokens: [{ homeId: scope.homeId, token: submitToken }] });
        vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', 'https://home.happier.example');
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://private-broker.test');
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', submitToken);
        let loseEntryResponse = false;
        let lostEntryDigest: string | undefined;
        const rotations: Array<{ replaces: string; status: number; body: unknown }> = [];
        let controlsClock = false;
        let lostPermissionRepliesRemaining = 0;
        const presentedPermissions: string[] = [];
        const fetchHome = globalThis.fetch;
        const homeMessages: string[] = [];
        const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
            const url = new URL(String(target));
            if (url.origin === homeAddress) return fetchHome(target, init);
            expect(url.origin).toBe('https://private-broker.test');
            homeMessages.push(String(init?.body));
            const response = await broker.app.inject({ method: 'POST', url: url.pathname,
                headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
            if (url.pathname === BROKER_PERMISSIONS_PATH_V1) {
                presentedPermissions.push(String(init?.body));
                if (lostPermissionRepliesRemaining > 0 && response.statusCode < 300) {
                    lostPermissionRepliesRemaining -= 1;
                    throw new Error('Broker permission committed before the Home projection was written');
                }
            }
            if (url.pathname === BROKER_ENTRIES_PATH_V1) {
                const { entry } = JSON.parse(String(init?.body));
                if (entry.replaces) rotations.push({
                    replaces: entry.replaces, status: response.statusCode, body: response.json(),
                });
                if (loseEntryResponse && response.statusCode === 201) {
                    loseEntryResponse = false;
                    lostEntryDigest = response.json().entryDigest;
                    throw new Error('Broker response lost before Home projection');
                }
            }
            return new Response(response.body, { status: response.statusCode });
        });
        try {
            registerHomeBrokerRoutes(app);
            if (managedMachine) registerAccountEncryptionRoutes(app);
            registerAutomationV3Routes(app);
            registerPluginWebhookIngressRoute(app, { env: { ...process.env,
                HAPPIER_FEATURE_PLUGINS__ENABLED: '1', HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1',
            } });
            registerPluginWebhookEndpointRoutes(app, undefined, {
                HAPPIER_FEATURE_PLUGINS__ENABLED: '1', HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1',
            });
            if (managedMachine) homeAddress = await app.listen({ host: '127.0.0.1', port: 0 });
            const readConfig = (includeBrokerVerifier = false, targetEndpointId = endpointId) => app.inject({
                method: 'POST', url: PluginWebhookActionHttpPathsV1['plugin.webhook.endpoint.read'],
                payload: { webhookEndpointId: targetEndpointId, ...(includeBrokerVerifier ? { includeBrokerVerifier } : {}) },
                headers: authentication,
            });
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', undefined);
            const legacyHome = await readConfig();
            expect(legacyHome.statusCode, legacyHome.body).toBe(200);
            expect(legacyHome.json()).not.toHaveProperty('brokerVerifier');
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://private-broker.test');
            const legacyRead = await readConfig();
            expect(legacyRead.statusCode, legacyRead.body).toBe(200);
            expect(legacyRead.json()).toEqual(legacyHome.json());
            const verifierRead = await readConfig(true);
            expect(verifierRead.statusCode, verifierRead.body).toBe(200);
            expect(verifierRead.json().brokerVerifier).toEqual({ routeId: route.id, kind: 'standard_webhooks_v1' });

            const recoverySecret = randomBytes(32);
            const token = await createAccountTokenForTests(scope.accountId, { kind: 'account', authority: 'present_user' });
            const credentials = mode === 'e2ee' ? { token, secret: encodeBase64(recoverySecret, 'base64url') } : { token };
            const authority = {
                homeId: scope.homeId, accountId: scope.accountId, isCurrent: () => true,
                encryptionMode: mode, credentials,
            };
            const signer = mode === 'e2ee' ? deriveAccountSigningSeedV2(recoverySecret) : randomBytes(32);
            if (mode === 'plain') await writeDeviceLocalStorageString(
                await plainInstalledBrokerSignerKey(scope.homeId, scope.accountId), encodeBase64(signer, 'base64url'),
            );
            const endpoint = { routeId: route.id, endpointId, endpointRevision: 1 };
            const installedAccount = {
                authority: async () => authority,
                pin: { brokerId: scope.brokerId, proofLifetimeMs: 60_000,
                    wrappingKey: { keyId: key.keyId, publicKey: encodeBase64(key.publicKey, 'base64url') } },
                async readCurrentVerifier() {
                    const response = await readConfig(true);
                    expect(response.statusCode, response.body).toBe(200);
                    const { revision, brokerVerifier } = response.json();
                    return { revision, entryDigest: brokerVerifier.current?.entryDigest };
                },
                async post(url: string, value: unknown) {
                    homeMessages.push(JSON.stringify(value));
                    const response = await app.inject({ method: 'POST', url, payload: JSON.stringify(value),
                        headers: { ...authentication, 'content-type': 'application/json' } });
                    const body = response.json();
                    if (isActionExecuteFailure(body)) throw createActionExecuteFailureError(body);
                    expect(response.statusCode, response.body).toBeLessThan(300);
                    return body;
                },
            };
            const targetVerifier = { routeId: verifierRead.json().brokerVerifier.routeId, webhookEndpointId: endpointId, revision: 1,
                contribution: { pluginId: 'happier.mcp.events', localId: 'sep3415-standard-webhook' },
                kind: 'standard_webhooks_v1' as const };
            const installedBeforeEnable = mode === 'plain' && journey === 'existing'
                ? await enrollInstalledBrokerWebhookVerifier(installedAccount, targetVerifier) : undefined;
            const { createAccountWorkflowTriggerActions } = await import('@happier-dev/protocol/actions/executor/workflowTriggerAccountHost');
            const { reconcileInstalledBrokerWebhookPermissions } = await import('../../../../../ui/sources/sync/ops/actions/actionBrokerWebhookPermission');
            await db.automation.updateMany({
                where: { id: { in: mode === 'e2ee' ? [fixture.automation.id, sibling.automation.id] : [fixture.automation.id] } },
                data: { enabled: false },
            });
            const workflowUrl = `/v3/automations/${fixture.automation.id}`;
            const headers = authentication;
            const parseWorkflow = (response: { statusCode: number; body: string; json(): unknown }) => {
                expect(response.statusCode, response.body).toBe(200);
                return AutomationDefinitionDetailSchema.parse(response.json());
            };
            const readWorkflow = async () => parseWorkflow(await app.inject({ method: 'GET', url: workflowUrl, headers }));
            let installedSigner = journey === 'managed';
            const workflows = createAccountWorkflowTriggerActions({
                usesPrivateWebhookVerifier: () => installedSigner,
                reconcileWebhookPermissions: change => reconcileInstalledBrokerWebhookPermissions(installedAccount, change),
                resolveEncryption: async () => {
                    if (mode === 'plain') return { kind: 'available', witness: { mode, version: 1, contentKeyFingerprint: null } };
                    const row = await db.account.findUniqueOrThrow({ where: { id: scope.accountId }, select: accountEncryptionCurrentnessSelect });
                    const witness = projectAccountEncryptionCurrentnessFromRow(row);
                    if (witness?.mode !== 'e2ee') throw new Error('Account encryption is unavailable');
                    return { kind: 'available', witness, material: snapshot, writePolicy };
                },
                randomBytes, newId: randomUUID,
                resolveWorkflow: async () => { throw new Error('Unexpected external Workflow resolution'); },
                automations: {
                    get: readWorkflow,
                    list: async () => ({ automations: [await readWorkflow()], nextCursor: null }),
                    listDetails: async selection => {
                        const response = await app.inject({ method: 'POST', url: '/v3/automations/query', headers,
                            payload: { ...selection, details: true, limit: 1 } });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionDetailsResponseSchema.parse(response.json());
                    },
                    create: async () => { throw new Error('Unexpected Workflow create'); },
                    delete: async () => {
                        const response = await app.inject({ method: 'DELETE', url: workflowUrl, headers });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDeleteResponseSchema.parse(response.json());
                    },
                    reconcile: async (_id, payload) => {
                        homeMessages.push(JSON.stringify(payload));
                        const response = await app.inject({ method: 'PUT', url: workflowUrl, headers, payload });
                        if (response.statusCode === 400) {
                            const { error } = response.json();
                            throw Object.assign(new Error(error), { errorCode: error, status: 400 });
                        }
                        return parseWorkflow(response);
                    },
                },
            });
            const deliverEncryptedEvent = async () => {
                if (mode !== 'e2ee') return;
                const [{ processClaimedPluginWebhookDeliveryV1 }, { createAutomationEventActionExecutor },
                    { createAutomationEventAdoptedDefinitionSetHostV1 }] = await Promise.all([
                    import("../../../../../cli/src/plugins/runtime/webhooks/webhookDeliveryWorker"),
                    import("../../../../../cli/src/plugins/runtime/automations/automationEventActionExecutor"),
                    import("../../../../../cli/src/plugins/runtime/automations/automationEventAdoptedDefinitionSetHost"),
                ]);
                const accountId = scope.accountId;
                const machine = { machineId: fixture.machineId, machineInstallationId };
                const claim = await claimPluginWebhookDeliveryV1({ accountId, machine });
                if (claim.kind !== "delivery") throw new Error("Machine did not receive the signed event");
                const credentials = { token: "fixture-machine-token", encryption: { ...material, publicKey: recipient.publicKey } };
                const handlers = new Map<string, Parameters<PluginApi["actions"]["register"]>[1]>();
                await declaration.module.activate({ actions: { register: (id, handler) => { handlers.set(id, handler); } } } as PluginApi);
                const handler = handlers.get(SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1);
                if (!handler) throw new Error("Missing Machine webhook handler");
                const caller = { kind: "plugin" as const, pluginId: manifest.id, occurrenceId: "test-machine-mcp-event",
                    contributionLocalId: SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1,
                    sourceCustody: { kind: "bundled_first_party" as const,
                        packagedRuntime: { kind: "source_declaration" as const, packageName: manifest.id } },
                    materialization: claim.target.materialization };
                const serverCaller = { ...caller.materialization, ...machine, sourceCustody: caller.sourceCustody };
                const actionFailures: unknown[] = [];
                let admissionResult: unknown;
                const lifecycle = new AbortController();
                const adopted = createAutomationEventAdoptedDefinitionSetHostV1({
                    credentials, caller: caller.materialization, occurrenceId: caller.occurrenceId, sourceCustody: caller.sourceCustody,
                    transport: { kind: "durablePush" }, occurrenceSignal: lifecycle.signal,
                    isOccurrenceCurrent: () => !lifecycle.signal.aborted,
                    revalidateCallerMaterialization: async () => true,
                    revalidateCallerOccurrence: async () => true,
                    readStoredDefinitions: async ({ input, webhookInvocationReference }) => {
                        try {
                            const result = await readAutomationEventStoredDefinitionsV1({
                                accountId, caller: serverCaller, input, webhookInvocationReference,
                            });
                            if (result.kind === "page" && result.definitions.length > 0) {
                                expect(result.definitions).toEqual(expect.arrayContaining([
                                    expect.objectContaining({ triggerId: fixture.triggerId }),
                                    ...(journey === 'existing' ? [expect.objectContaining({ triggerId: sibling.triggerId })] : []),
                                ]));
                            }
                            return result;
                        } catch (error) {
                            actionFailures.push({ where: "stored definitions", error: String(error) });
                            throw error;
                        }
                    },
                    resolveAccountEncryptionCurrentness: async () => {
                        const row = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: accountEncryptionCurrentnessSelect });
                        const currentness = projectAccountEncryptionCurrentnessFromRow(row);
                        if (!currentness) {
                            actionFailures.push("Account encryption is unavailable");
                            throw new Error("Account encryption is unavailable");
                        }
                        return currentness;
                    },
                    resolveAccountEncryptionMaterial: async () => snapshot,
                });
                const execute = createAutomationEventActionExecutor({
                    credentials,
                    transport: { async execute(actionId, request) {
                        try {
                            if (actionId === "automation.event.admit") {
                                const result = await admitAutomationEventV1({ accountId, caller: serverCaller, request });
                                admissionResult = result;
                                return result;
                            }
                            if (actionId === "automation.event.source.status.report" && "input" in request) {
                                return await reportAutomationEventSourceStatusV1({ accountId, caller: serverCaller, input: request.input });
                            }
                            throw new Error("Unexpected automation event Action");
                        } catch (error) {
                            actionFailures.push({ actionId, error: String(error) });
                            throw error;
                        }
                    } },
                    revalidateCallerMaterialization: async () => true,
                    revalidateCallerOccurrence: async () => true,
                    resolveAccountId: async () => accountId,
                    resolveAdoptedDefinitionSet: (_materialization, _occurrence, transport) => transport.kind === "durablePush" ? adopted : null,
                });
                let executionFailure: unknown;
                let disposition: unknown;
                try {
                    const result = await processClaimedPluginWebhookDeliveryV1({
                        claim, credentials,
                        transport: {
                            renew: request => renewPluginWebhookDeliveryV1({ ...request, accountId }),
                            complete: request => completePluginWebhookDeliveryV1({ ...request, accountId, disposition: request.result.disposition }),
                            fail: request => {
                                disposition = request.result;
                                return failPluginWebhookDeliveryV1({ ...request, accountId });
                            },
                        },
                        execute: async (_id, input, options) => {
                            await options?.beforeHandlerInvocation();
                            const result = await handler(input, {
                                signal: options?.signal ?? lifecycle.signal,
                                caller: { kind: "host", domain: "ingress", originSurface: "webhook" },
                                services: { actions: { execute: async (actionId: Parameters<typeof execute>[0]["actionId"], input: unknown,
                                    options?: { signal?: AbortSignal }) => {
                                        const outcome = await execute({ actionId, input, caller, signal: options?.signal });
                                        if (isActionExecuteFailure(outcome)) {
                                            actionFailures.push({ actionId, outcome });
                                            throw createActionExecuteFailureError(outcome);
                                        }
                                        return outcome;
                                    } } },
                            } as unknown as Parameters<typeof handler>[1]).catch(error => {
                                executionFailure = error;
                                throw error;
                            });
                            return PluginWebhookActionResultV1Schema.parse(result);
                        },
                    });
                    if (executionFailure) throw executionFailure;
                    expect(result, JSON.stringify({ disposition, admissionResult, actionFailures })).toEqual({ kind: "settled", state: "succeeded" });
                    expect(await claimPluginWebhookDeliveryV1({ accountId, machine })).toEqual({ kind: "none", retryAfterMs: null });
                } finally {
                    lifecycle.abort();
                }
            };
            if (journey === 'managed') {
                // Begin from an enabled Workflow with an existing poll watcher.
                await db.automation.update({ where: { id: fixture.automation.id }, data: { enabled: true } });
                await db.automationTrigger.update({ where: { id: fixture.triggerId }, data: {
                    webhookEndpointId: null, observationTransport: 'checkpointedPull', observationStartsAt: null,
                    watcherMachineId: fixture.machineId, watcherMachineInstallationId: machineInstallationId,
                    watcherPluginId: manifest.id, watcherMaterializationId: materializationId,
                } });
                const save = (expectedRevision: number) => workflows.update({
                    automationId: fixture.automation.id, triggerId: fixture.triggerId, expectedRevision,
                    patch: { enabled: true, trigger: { kind: 'pluginEvent', eventRef, sourceInstanceId: sourceIdentity,
                        sourceConfig: source, sourceContractVersion: 1, displayLabel: 'Linear webhook for opened issues',
                        observationTransport: { kind: 'checkpointedPull',
                            watcherMaterializationRef: { machineId: fixture.machineId, pluginId: manifest.id, materializationId } },
                        filter: null, maximumObservationAgeMs: null } },
                });
                if (mode === 'e2ee') {
                    installedSigner = false;
                    await expect(save(1)).rejects.toMatchObject({ errorCode: 'broker_signer_unavailable' });
                    expect(await db.automationTrigger.findUniqueOrThrow({ where: { id: fixture.triggerId } }))
                        .toMatchObject({ revision: 1, webhookEndpointId: null, observationTransport: 'checkpointedPull' });
                    expect(forward).not.toHaveBeenCalled();
                    installedSigner = true;
                }
                if (mode === 'plain') {
                    await expect(save(1)).rejects.toMatchObject({ errorCode: 'broker_operation_unavailable' });
                    expect(await db.automationTrigger.findUniqueOrThrow({ where: { id: fixture.triggerId } }))
                        .toMatchObject({ revision: 1, webhookEndpointId: null });
                    expect(forward).not.toHaveBeenCalled();
                    return;
                }
                const first = await save(1);
                const readTrigger = () => db.automationTrigger.findUniqueOrThrow({ where: { id: fixture.triggerId } });
                const staged = await readTrigger();
                if (!staged.webhookEndpointId) throw new Error('Save did not stage a webhook endpoint');
                const readEndpoint = () => db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: staged.webhookEndpointId! },
                    include: { route: true } });
                expect((await readEndpoint()).providerRepositoryHookId).toBeNull();
                const stagedVerifier = (await readConfig(true, staged.webhookEndpointId)).json().brokerVerifier.current;
                expect(stagedVerifier.eventPermissions).toHaveLength(1);
                expect(stagedVerifier.eventPermissions[0].trigger).toEqual({ automationId: fixture.automation.id, triggerId: staged.id, triggerRevision: staged.revision });
                expect(forward).toHaveBeenCalledTimes(1);
                expect(first.managedSep3415Webhook).toEqual({ kind: 'unavailable', code: 'mcp_sign_in_required' });
                expect(first.postWriteFailure?.errorCode).toBe('mcp_sign_in_required');
                signedIn = true;
                const recovered = await workflows.update({
                    automationId: fixture.automation.id, triggerId: fixture.triggerId, expectedRevision: staged.revision,
                    patch: { enabled: true },
                });
                expect(recovered.postWriteFailure).toBeUndefined();
                expect(recovered.managedSep3415Webhook).toEqual({ kind: 'webhook' });
                expect(subscribed).toHaveLength(1);
                const [delivery] = subscribed;
                const registered = await readEndpoint();
                expect(registered.providerRepositoryHookId).toBe('sub_private');
                expect((await readConfig(true, registered.id)).json().brokerVerifier.current.entryDigest).toBe(stagedVerifier.entryDigest);
                const rawBody = Buffer.from(JSON.stringify({ eventId: 'evt_private_managed', name: source.eventName,
                    timestamp: new Date().toISOString(), data: { issueId: 'ENG-777' } }));
                const webhookTimestamp = String(Math.trunc(Date.now() / 1000));
                for (const webhookId of [randomUUID(), randomUUID()]) {
                    const response = await app.inject({ method: 'POST', url: new URL(delivery!.callbackUrl).pathname,
                        payload: rawBody, headers: { 'content-type': 'application/json', 'webhook-id': webhookId,
                            'webhook-timestamp': webhookTimestamp, 'webhook-signature': signStandardWebhook({
                                keyBytes: Buffer.from(delivery!.signingSecret.slice('whsec_'.length), 'base64'),
                                webhookId, webhookTimestamp, rawBody,
                            }) } });
                    expect(response.statusCode, response.body).toBe(202);
                }
                await deliverEncryptedEvent();
                expect(await db.automationRun.count({ where: { accountId: account.id, triggerId: fixture.triggerId } })).toBe(1);
                offerLegacySigningSecret = true;
                await renewManagedSep3415WebhooksOnMachineOnline({
                    target: { accountId: account.id, machineId: fixture.machineId, installationId: machineInstallationId }, forward,
                });
                offerLegacySigningSecret = false;
                expect(subscribed).toHaveLength(2);
                expect.soft(
                    subscribed[1]?.signingSecret === delivery!.signingSecret,
                    'The sealed Machine secret wins over the legacy request secret',
                ).toBe(true);
                if (!homeAddress) throw new Error('The CLI needs a listening Home');
                const { createCliWorkflowTriggerActions } = await import('../../../../../cli/src/session/actions/workflowTriggers');
                const cli = createCliWorkflowTriggerActions({
                    serverHttpBaseUrl: homeAddress,
                    credentials: { token: machineToken!, encryption: { ...material, publicKey: recipient.publicKey } },
                    resolveWorkflow: async () => { throw new Error('Unexpected external Workflow resolution'); },
                });
                const permissionsBeforeStop = presentedPermissions.length;
                const off = await cli.update({
                    automationId: fixture.automation.id, triggerId: fixture.triggerId,
                    expectedRevision: (await readTrigger()).revision, patch: { enabled: false },
                });
                expect(off.postWriteFailure).toBeUndefined();
                expect(presentedPermissions).toHaveLength(permissionsBeforeStop);
                expect(unsubscribed).toEqual([delivery!.callbackUrl]);
                expect(forward.mock.calls.map(([{ operation }]) => operation.kind)).toEqual([
                    'subscribeSep3415', 'subscribeSep3415', 'subscribeSep3415', 'unsubscribeSep3415',
                ]);
                for (const [{ operation }] of forward.mock.calls) expect(operation).not.toHaveProperty('signingSecret');
                expect((await readEndpoint()).providerRepositoryHookId).toBeNull();
                const disabled = await readTrigger();
                expect(disabled.enabled).toBe(false);
                const retained = openAutomationTriggerDefinitionStoredEnvelopeV1({
                    mode: 'e2ee', material, envelope: JSON.parse(disabled.definitionEnvelope!),
                    binding: AutomationTriggerDefinitionBindingV1Schema.parse({
                        v: 1, automationId: fixture.automation.id, triggerId: disabled.id, triggerRevision: disabled.revision,
                        triggerKind: 'pluginEvent', eventRef, sourceSelectorId: fixture.sourceSelectorId,
                    }),
                    sep3415WebhookSigningSecretFor: 'machineSubscribe',
                });
                expect(retained.kind).toBe('available');
                expect(retained.kind === 'available' && typeof retained.definition === 'object'
                    && retained.definition !== null && 'sep3415WebhookSigningSecret' in retained.definition
                    && retained.definition.sep3415WebhookSigningSecret === delivery!.signingSecret).toBe(true);

                await expect(cli.update({
                    automationId: fixture.automation.id, triggerId: fixture.triggerId,
                    expectedRevision: disabled.revision, patch: { enabled: true },
                })).rejects.toMatchObject({ errorCode: 'broker_signer_unavailable' });
                const on = await workflows.update({
                    automationId: fixture.automation.id, triggerId: fixture.triggerId,
                    expectedRevision: disabled.revision, patch: { enabled: true },
                });
                expect(on.postWriteFailure).toBeUndefined();
                expect(on.managedSep3415Webhook).toEqual({ kind: 'webhook' });
                expect((await readTrigger()).enabled).toBe(true);
                expect(subscribed).toHaveLength(3);
                expect(subscribed[2]?.signingSecret === delivery!.signingSecret).toBe(true);
                expect(await db.pluginWebhookCredential.count({ where: { routeId: registered.route.id } })).toBe(0);
                expect(JSON.stringify([off, on, await readTrigger(), await readEndpoint(), forward.mock.calls, homeMessages])
                    .includes(delivery!.signingSecret)).toBe(false);
                return;
            }
            await workflows.update({ automationId: fixture.automation.id, expectedRevision: 1, patch: { enabled: true } });
            const installed = installedBeforeEnable ?? await enrollInstalledBrokerWebhookVerifier(
                { ...installedAccount, reconcileWebhookEndpoint: workflows.reconcileWebhookEndpointPermissions }, targetVerifier);
            expect(installed.armingFailure).toBeUndefined();
            if (mode === 'e2ee') {
                // Rows enabled directly on Home cannot bypass signed App arming.
                await db.automation.update({ where: { id: sibling.automation.id }, data: { enabled: true } });
            }
            expect((await readConfig(true)).json().brokerVerifier.current.eventPermissions).toHaveLength(1);
            const [permission] = (await readConfig(true)).json().brokerVerifier.current.eventPermissions;
            expect(permission.trigger).toEqual({ automationId: fixture.automation.id, triggerId: fixture.triggerId, triggerRevision: 1 });
            const now = Math.floor(Date.now() / 1000) * 1000;

            const body = { eventId: 'evt_private_workflow', name: 'issues.opened', timestamp: new Date().toISOString(),
                data: { issueId: 'ENG-777' } };
            const send = async (raw: object, webhookId = randomUUID(), signedAt = now, secret = installed.signingSecret) => {
                const rawBody = Buffer.from(JSON.stringify(raw));
                const webhookTimestamp = String(Math.trunc(signedAt / 1000));
                return app.inject({ method: 'POST', url: `/v1/plugins/webhooks/${opaqueRouteId}`, payload: rawBody,
                    headers: { 'content-type': 'application/json', 'webhook-id': webhookId, 'webhook-timestamp': webhookTimestamp,
                        'webhook-signature': signStandardWebhook({ keyBytes: Buffer.from(secret.slice('whsec_'.length), 'base64'), webhookId, webhookTimestamp, rawBody }) } });
            };
            const wrongEvent = await send({ ...body, name: 'issues.closed' });
            expect(wrongEvent.statusCode, wrongEvent.body).toBe(400);
            expect(await db.automationRun.count({ where: { accountId: scope.accountId } })).toBe(0);
            const staleBody = { ...body, eventId: 'evt_private_workflow_before_permission' };
            const stale = await send(staleBody, randomUUID(), now - 10_000);
            expect(stale.statusCode, stale.body).toBe(202);
            expect(await db.automationRun.count({ where: { accountId: scope.accountId } })).toBe(0);
            const first = await send(body);
            expect(first.statusCode, first.body).toBe(202);
            expect((await send(body, randomUUID())).statusCode).toBe(202);
            await deliverEncryptedEvent();
            expect(await db.automationRun.findMany({ where: { accountId: scope.accountId },
                select: { automationId: true, triggerId: true } })).toEqual([
                { automationId: fixture.automation.id, triggerId: fixture.triggerId },
            ]);
            loseEntryResponse = true;
            await expect(enrollInstalledBrokerWebhookVerifier(installedAccount, {
                ...targetVerifier, replaces: installed,
            })).rejects.toThrow();
            expect(loseEntryResponse).toBe(false);
            expect((await readConfig(true)).json().brokerVerifier.current.entryDigest).toBe(installed.entryDigest);

            expect(lostEntryDigest).toEqual(expect.any(String));
            const beforeRecovery = rotations.length;
            let replacement = installed;
            for (const rotation of [1, 2]) {
                const previous = replacement;
                replacement = await enrollInstalledBrokerWebhookVerifier(installedAccount, {
                    ...targetVerifier, revision: previous.endpointRevision, replaces: previous,
                });
                expect(replacement.signingSecret).not.toBe(previous.signingSecret);
                if (rotation === 1) {
                    expect(rotations.slice(beforeRecovery)).toEqual([
                        { replaces: installed.entryDigest, status: 409, body: expect.objectContaining({
                            errorCode: 'broker_credential_withdrawn', details: { entryDigest: lostEntryDigest },
                        }) },
                        { replaces: lostEntryDigest, status: 201, body: { ok: true, entryDigest: replacement.entryDigest } },
                    ]);
                }
                const current = (await readConfig(true)).json();
                expect(current).toMatchObject({ revision: 1 + rotation, brokerVerifier: { current: {
                    entryDigest: replacement.entryDigest, eventPermissions: [expect.objectContaining({ permissionId: permission.permissionId })],
                } } });
                const event = { ...body, eventId: `evt_private_workflow_rotation_${rotation}` };
                expect((await send(event, randomUUID(), now, previous.signingSecret)).statusCode).toBe(401);
                const delivered = await send(event, randomUUID(), now, replacement.signingSecret);
                expect(delivered.statusCode, delivered.body).toBe(202);
                expect((await send(event, randomUUID(), now, replacement.signingSecret)).statusCode).toBe(202);
                await deliverEncryptedEvent();
                expect(await db.automationRun.count({ where: { accountId: scope.accountId, triggerId: fixture.triggerId } })).toBe(1 + rotation);
                expect(await db.automationRun.count({ where: { accountId: scope.accountId, triggerId: sibling.triggerId } })).toBe(0);
            }
            let workflow = await readWorkflow();
            let armedTrigger = permission.trigger;
            let sendHeldReplacement: (() => Promise<void>) | undefined;
            if (mode === 'plain') {
                const before = presentedPermissions.length;
                vi.useFakeTimers({ toFake: ['Date'] });
                controlsClock = true;
                const advanceSigningClock = () => vi.setSystemTime(Date.now() + 1_000);
                const edit = () => workflows.update({
                    automationId: workflow.id, triggerId: fixture.triggerId, expectedRevision: workflow.templateVersion,
                    patch: { trigger: { kind: 'pluginEvent', eventRef, sourceInstanceId: sourceIdentity,
                        sourceConfig: source, sourceContractVersion: 1, displayLabel: 'Edited issue label',
                        observationTransport: { kind: 'durablePush', webhookEndpointId: endpointId,
                            endpointMaterializationRef: { machineId: fixture.machineId, pluginId: manifest.id, materializationId },
                            webhookRoutingSourceInstanceId: sourceIdentity },
                        filter: null, maximumObservationAgeMs: null } } });
                for (let attempt = 0; attempt < 2; attempt++) {
                    advanceSigningClock();
                    lostPermissionRepliesRemaining = 2;
                    await expect(edit()).rejects.toMatchObject({ errorCode: 'broker_operation_outcome_uncertain' });
                    expect(lostPermissionRepliesRemaining).toBe(0);
                    const first = presentedPermissions[before + attempt * 2];
                    expect(presentedPermissions[before + attempt * 2 + 1]).toBe(first);
                    expect((await readConfig(true)).json().brokerVerifier.current.eventPermissions[0].permissionId).toBe(permission.permissionId);
                    workflow = await readWorkflow();
                }
                advanceSigningClock();
                await edit();
                expect(presentedPermissions.slice(before)).toHaveLength(5);
                const accepted = BrokerPermissionEnrollmentV1Schema.parse(JSON.parse(presentedPermissions[before + 4]!));
                const permissionRef = (await readConfig(true)).json().brokerVerifier.current.eventPermissions[0];
                expect(permissionRef.permissionId).toBe(accepted.permission.permissionId);
                const { prepareInstalledBrokerPermission } = await import('../../../../../ui/sources/sync/ops/actions/actionBrokerSchedulePermission');
                if (accepted.permission.subject.kind !== 'event' || !accepted.permission.subject.trigger) throw new Error('Expected an Event replacement');
                const analyticsOnEvent = await broker.app.inject({
                    method: 'POST', url: BROKER_PERMISSIONS_PATH_V1,
                    payload: { ...accepted, privateAnalyticsInput: accepted.sealedDelegate },
                    headers: { authorization: `Bearer ${submitToken}` },
                });
                expect(analyticsOnEvent.statusCode).toBe(403);
                expect(analyticsOnEvent.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                const { requester: _requester, kind: _kind, ...eventScope } = accepted.permission.subject;
                const trigger = accepted.permission.subject.trigger;
                const actionId = accepted.permission.actions[0]!.actionId;
                const signReplacement = async (issuedAt: number, eventTrigger = trigger) => {
                    const currentTime = Date.now();
                    vi.setSystemTime(issuedAt);
                    try {
                        const candidate = await prepareInstalledBrokerPermission(authority, {
                            ...installedAccount.pin, entries: [replacement], replaces: accepted.permission.replaces,
                            actionId, event: { ...eventScope, trigger: eventTrigger }, target: eventTrigger,
                        });
                        if (!candidate) throw new Error('Could not sign an alternate Event replacement');
                        expect(candidate.enrollment.permission.issuedAt).toBe(issuedAt);
                        return candidate.enrollment;
                    } finally {
                        vi.setSystemTime(currentTime);
                    }
                };
                const expectRefusal = async (enrollment: Awaited<ReturnType<typeof signReplacement>>) => {
                    const conflict = await broker.app.inject({ method: 'POST', url: BROKER_PERMISSIONS_PATH_V1, payload: enrollment,
                        headers: { authorization: `Bearer ${submitToken}` } });
                    expect(conflict.statusCode, conflict.body).toBe(403);
                    expect(conflict.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable',
                        details: { previousPermission: { permissionId: permissionRef.permissionId, permissionDigest: permissionRef.permissionDigest } } });
                };
                const issuedAt = accepted.permission.issuedAt;
                await expectRefusal(await signReplacement(issuedAt - 1_000));
                await expectRefusal(await signReplacement(issuedAt));
                await expectRefusal(await signReplacement(issuedAt + 1_000, { ...trigger, triggerId: sibling.triggerId }));
                const held = await signReplacement(issuedAt + 1_000);
                sendHeldReplacement = () => expectRefusal(held);
                armedTrigger = permissionRef.trigger;
                workflow = await readWorkflow();
            }
            if (mode === 'plain') {
                const moved = await retargetPluginWebhookEndpointV1({
                    accountId: scope.accountId, webhookEndpointId: endpointId, expectedRevision: replacement.endpointRevision,
                    idempotencyKey: randomUUID(), target: {
                        materialization: { machineId: sibling.machineId, materializationId: randomUUID(), pluginId: manifest.id },
                        machineInstallationId: randomUUID(), pluginVersion,
                    },
                });
                expect(moved.kind).toBe('retargeted');
                const unchanged = (await readConfig(true)).json();
                expect(unchanged.brokerVerifier.current.entryDigest).toBe(replacement.entryDigest);
                const retargeted = await send({ ...body, eventId: 'evt_private_workflow_retargeted', timestamp: new Date().toISOString() },
                    randomUUID(), Date.now(), replacement.signingSecret);
                expect(retargeted.statusCode, retargeted.body).toBe(202);
                expect(await db.automationRun.count({ where: { accountId: scope.accountId, triggerId: fixture.triggerId } })).toBe(4);
            }

            let currentRevision = (await readConfig(true)).json().revision;
            await workflows.update({ automationId: workflow.id, expectedRevision: workflow.templateVersion, patch: { enabled: false } });
            await sendHeldReplacement?.();
            expect((await storage.database.query(
                "SELECT resource_id FROM broker_credential_binding WHERE target->>'kind' = 'permission' AND NOT withdrawn",
            )).rows).toEqual([]);
            expect((await readConfig(true)).json().brokerVerifier.current.eventPermissions).toEqual([]);
            const disabled = await readWorkflow();
            await workflows.update({ automationId: workflow.id, expectedRevision: disabled.templateVersion, patch: { enabled: true } });
            expect((await readConfig(true)).json().brokerVerifier.current.eventPermissions).toEqual([
                expect.objectContaining({ trigger: armedTrigger }),
            ]);

            const deleted = await workflows.remove({ automationId: workflow.id });
            expect(deleted).toMatchObject({ automationId: workflow.id, deleted: true });
            expect((await readConfig(true)).json().brokerVerifier.current.eventPermissions).toEqual([]);

            const formerSeed = await withInstalledBrokerJobSigningSeed(authority, false, async (_homeId, seed) => Uint8Array.from(seed));
            const differentSecret = randomBytes(32);
            if (mode === 'plain') await writeDeviceLocalStorageString(
                await plainInstalledBrokerSignerKey(scope.homeId, scope.accountId), encodeBase64(differentSecret, 'base64url'),
            );
            const lostAuthority = mode === 'plain' ? authority : {
                ...authority, credentials: { token, secret: encodeBase64(differentSecret, 'base64url') },
            };
            // The service refuses a withdrawal by another key; the screen then asks before it removes the webhook here.
            const withdrawWithLostKey = await prepareInstalledBrokerWebhookVerifierWithdrawal(
                { ...installedAccount, authority: async () => lostAuthority }, replacement,
            );
            expect(await withdrawWithLostKey?.()).toBe(false);
            await expect(enrollInstalledBrokerWebhookVerifier({ ...installedAccount, authority: async () => lostAuthority }, {
                ...targetVerifier, revision: currentRevision, replaces: replacement,
            })).rejects.toMatchObject({ code: 'broker_signer_unavailable' });
            // Once the former key has handed its entries over, the next key renews the same webhook.
            const nextAccount = { ...installedAccount, authority: async () => lostAuthority };
            const nextSeed = await withInstalledBrokerJobSigningSeed(lostAuthority, false, async (_homeId, seed) => Uint8Array.from(seed));
            if (!formerSeed || !nextSeed) throw new Error('Expected both signing keys on this device');
            const change = await signBrokerSignerChange({ brokerId: scope.brokerId, homeId: scope.homeId, accountId: scope.accountId,
                signingPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(formerSeed), 'base64url'),
                nextSigningPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(nextSeed), 'base64url'), issuedAt: Date.now() },
            async message => encodeBase64(await signAccountMlDsa65(message, formerSeed, randomBytes), 'base64url'));
            const handedOver = await broker.app.inject({ method: 'POST', url: BROKER_ENTRIES_PATH_V1, payload: change,
                headers: { authorization: `Bearer ${submitToken}` } });
            expect(handedOver.statusCode, handedOver.body).toBe(200);
            replacement = await enrollInstalledBrokerWebhookVerifier(nextAccount, {
                ...targetVerifier, revision: currentRevision, replaces: replacement,
            });
            currentRevision = replacement.endpointRevision;
            const rawBody = Buffer.from(JSON.stringify(body));
            const timestamp = String(Math.trunc(now / 1000));
            const verifyAtBroker = (verifierEntryDigest: string) => {
                const id = randomUUID();
                return broker.app.inject({
                    method: 'POST', url: '/v1/private/webhooks/verify',
                    headers: { authorization: `Bearer ${submitToken}` },
                    payload: { ...scope, endpoint: { ...endpoint, endpointRevision: replacement.endpointRevision },
                        verifierEntryDigest, rawBodyBase64: rawBody.toString('base64'),
                        headers: { 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': signStandardWebhook({
                            keyBytes: Buffer.from(replacement.signingSecret.slice('whsec_'.length), 'base64'),
                            webhookId: id, webhookTimestamp: timestamp, rawBody,
                        }) },
                    },
                });
            };
            const verifiedAtOriginalPin = await verifyAtBroker(installed.entryDigest);
            expect(verifiedAtOriginalPin.statusCode, verifiedAtOriginalPin.body).toBe(200);
            // A Disconnect signed for the original pin ends the current key.
            await withdrawInstalledBrokerWebhookVerifier(nextAccount, installed);
            expect((await readConfig(true)).json().brokerVerifier.current.entryDigest).toBe(replacement.entryDigest);
            const verifiedAfterWithdrawal = await verifyAtBroker(replacement.entryDigest);
            expect(verifiedAfterWithdrawal.statusCode, verifiedAfterWithdrawal.body).toBe(403);
            await revokePluginWebhookEndpointV1({ accountId: scope.accountId, webhookEndpointId: endpointId,
                expectedRevision: currentRevision, idempotencyKey: randomUUID() });
            const removed = await send({ ...body, eventId: 'evt_private_workflow_after_removal' },
                randomUUID(), now, replacement.signingSecret);
            expect(removed.statusCode, removed.body).toBe(404);
        } finally {
            if (controlsClock) vi.useRealTimers();
            relay.mockRestore();
            vi.unstubAllEnvs();
            await app.close();
            await broker.close();
            await storage.close();
        }
        } finally {
            await releaseMachine?.();
        }
        };
        if (withMachine) await withMachine({ prefix: 'broker-sep3415-machine-', machineId: fixture.machineId }, exercise);
        else await exercise();
    }, 120_000);
});
