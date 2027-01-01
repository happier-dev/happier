import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { readIndexedBundledDeclarationManifest } from '../../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Redis } from "ioredis";
import { Server as SocketServer } from "socket.io";
import tweetnacl from "tweetnacl";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openBoxBundle } from '@happier-dev/protocol/crypto/boxBundle';
import { openXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { HOME_CHANNEL_APP_RETURN_PARAMS_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { PluginWebhookDeliveryContentV1Schema, StoredPluginWebhookDeliveryContentV1Schema } from '@happier-dev/protocol/plugins/webhooks/deliveryV1';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';

import {
    createAccountScopedCryptoMaterialSnapshotV1,
    normalizePluginReleaseFactsV1,
    readDeclaredPackageAssetsV1,
    PluginWebhookActionHttpPathsV1,
    PluginWebhookEndpointEnsureInputV1Schema,
    PluginWebhookEndpointEnsureResultV1Schema,
    PluginWebhookEndpointCheckCorrespondenceResultV1Schema,
    PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
    type PluginWebhookEndpointCheckCorrespondenceInputV1,
    type PluginWebhookEndpointEnsureInputV1,
} from "@happier-dev/protocol";

import { definePlugin, type PluginInvocationContext } from "@happier-dev/plugin-sdk";
import { createPluginHttpFixture, createPluginTestkit } from "@happier-dev/plugin-sdk/testing";
import { openQualifiedConnectedAccountContentEnvelope, QualifiedConnectedAccountCredentialPayloadV1Schema, sealQualifiedConnectedAccountContentEnvelope } from "@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope";
import { QualifiedConnectedAccountCredentialMutationSuccessV4Schema } from "@happier-dev/protocol/connect/qualifiedConnectedAccountsV4";
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from "@happier-dev/protocol/connect/connectedServiceUxDiagnostics";
import { GITHUB_APP_WEBHOOK_CONTRIBUTION_V1, SLACK_APP_WEBHOOK_CONTRIBUTION_V1 } from "@happier-dev/protocol/plugins/contributions/webhooks";
import { createPluginEventAutomationSetupResultV1JsonSchema, GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 } from "@happier-dev/protocol/automations/event-setup-result";
import { buildSep3415EventSourceIdentityV1, buildSep3415EventSourceInstanceIdV1, SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1 } from "@happier-dev/protocol/mcp/protocol2026V1";
import { MANAGED_PLUGIN_WEBHOOK_DAEMON_RPC_METHOD_V1, ManagedPluginWebhookRequestV1Schema } from "@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1";
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from "@happier-dev/protocol/socketRpc";
import { AutomationDeleteResponseSchema, AutomationDefinitionDetailSchema, AutomationDefinitionListResponseSchema } from "@happier-dev/protocol/automations/automationApiV3";
import { AutomationTriggerIdSchema } from "@happier-dev/protocol/automations/automationTriggerIdentity";
import { createActionExecutor, type ActionExecutorDeps } from "@happier-dev/protocol/actions/actionExecutor";
import { createWorkflowActionExecutor } from "@happier-dev/protocol/actions/executor/workflowAccountActions";
import { createWorkflowDefinitionActions } from "@happier-dev/protocol/actions/executor/workflowDefinitions";
import { createAccountWorkflowTriggerActions } from "@happier-dev/protocol/actions/executor/workflowTriggerAccountHost";
import { WORKFLOW_TRIGGER_REMOVE_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from "@happier-dev/protocol/actions/workflowTriggerActionIds";
import { AutomationSourceSelectorIdV1Schema } from "@happier-dev/protocol/automations/automationEventDeclarationV1";
import { sealAutomationPluginEventTriggerInputV1, sealAutomationTriggerDefinitionStoredEnvelopeV1 } from "@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent";
import { readGithubManagedRepositoryHookSource, writeGithubManagedRepositoryWebhook } from "../../../../../../packages/plugins/scm-github/src/githubManagedRepositoryWebhook";
import { createGithubRepositorySourceConfig, GITHUB_CONNECTED_ACCOUNT_SERVICE, GITHUB_WEBHOOK_CONTRIBUTION_ID } from "../../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts";
import { slackConnectedAccountRuntime } from "../../../../../../packages/plugins/channel-slack/src/auth/connectedAccountRuntime";
import { deliverSlackMessage, setupSlackChannels } from "../../../../../../packages/plugins/channel-slack/src/slackActions";
import { createSlackChannelEndpointId, SLACK_CONNECTED_ACCOUNT_ID } from "../../../../../../packages/plugins/channel-slack/src/slackPluginConstants";
import { createConnectedAccountCredentialSettlement } from "../../../../../../packages/cli-common/src/connectedAccounts/credentialSettlement";
import type { ForwardManagedPluginWebhookOperation } from "@/app/api/socket/managedPluginWebhookDispatcher";
import { startTeamCredentialActionSocketPresence } from "@/testkit/teamCredentialActionSocketPresence.testkit";
import { registerManagedPluginWebhookForEndpoint } from "./registerManagedPluginWebhookForEndpoint";
import { settleManagedWebhookSaves } from "./settleManagedRepositoryWebhookSaves";
import { getAutomation } from "@/app/automations/automationCrudService";
import { toAutomationTriggerSummaryProjection } from "@/app/automations/automationApiProjection";
import { removeUnusedManagedRepositoryWebhook } from "./removeUnusedManagedRepositoryWebhook";
import { sweepSep3415WebhookSubscriptionRenewalsV1 } from "./sep3415WebhookIngress";

import { auth } from "@/app/auth/auth";
import { eventRouter } from "@/app/events/connectionEventRouter";
import { automationAccountCurrentnessSelect, deriveAutomationAccountCurrentnessWitness } from "@/app/automations/automationAccountCurrentness";
import { db } from "@/storage/db";
import { PluginManifestV2Schema } from "@happier-dev/protocol/plugins/manifest/v2";
import { compactReleaseLessDeclarations, createReleaseLessDeclarationV1, resolveCurrentPluginDeclarationTx } from "@/app/plugins/availability/currentDeclaration";
import { inTx } from "@/storage/inTx";
import { splitMigrationStatements } from "@/migrations/missingMigrationReconciliation";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";
import { registerAutomationV3Routes } from "@/app/api/routes/automations/registerAutomationV3Routes";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { readQualifiedConnectedServiceCredential } from "@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository";
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from "@/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4";
import { createSignedPluginInstallationPublisherHeader } from "@/testkit/pluginInstallationPublisherTestkit";
import { registerPluginWebhookDaemonRoutes } from "@/app/api/routes/plugins/webhooks/registerPluginWebhookDaemonRoutes";
import { registerPluginWebhookEndpointRoutes } from "@/app/api/routes/plugins/webhooks/registerPluginWebhookEndpointRoutes";
import { registerPluginWebhookIngressRoute } from "@/app/api/routes/plugins/webhooks/registerPluginWebhookIngressRoute";
import { resolveApiTrustProxy } from "@/app/api/utils/apiRateLimitPolicy";
import { resolveRedisAdapterValidationRedisUrl } from "../../../../scripts/resolveRedisAdapterValidationRedisUrl";

import { createPluginWebhookRedisAdmissionV1 } from "./admission";
import {
    createPluginWebhookEndpointActionsV1,
    rotatePluginWebhookEndpointCredentialV1,
} from "./endpointActions";
import { ingestPluginWebhookV1 } from "./ingest";
import { claimPluginWebhookDeliveryV1 } from "./claimStore";
import { authorizeSharedInstallationV1 } from "./sharedInstallationAuthorization";
import { slackProviderInstallationIdV1 } from "./routingKind";
import { registerSlackSharedInstallationOAuthRoutes } from "@/app/api/routes/plugins/webhooks/registerSlackSharedInstallationOAuthRoutes";
import { readPluginWebhookAccountStatusV1 } from "./statusStore";
import { createHomeGitHubAppRegistration } from "@/app/integrations/github/githubManagedAppLifecycle";
import { registerGithubSharedInstallationOAuthRoutes } from "@/app/api/routes/plugins/webhooks/registerGithubSharedInstallationOAuthRoutes";
import { registerExternalConnectFinalizeRoute } from "@/app/api/routes/connect/oauthExternal/registerExternalConnectFinalizeRoute";
import { encodeSensitiveContentForAtRestStorage } from "@/app/encryption/sensitiveContentAtRestStorage";
import { SavedSecretResourceStoredContentV1Schema } from "@happier-dev/protocol/account/settings/savedSecretResourceContentV1";
import { TELEGRAM_CHANNEL_PLUGIN_ID, TELEGRAM_UPDATES_WEBHOOK_ID } from "@happier-dev/plugins-channel-telegram/hosted";

const githubRequest = vi.hoisted(() => ({ fetch: null as null | ((url: URL | string, init?: RequestInit) => Promise<Response>) }));
vi.mock("@/app/net/outboundIdentityFetch", async (load) => {
    const actual = await load<typeof import("@/app/net/outboundIdentityFetch")>();
    return { ...actual, createOutboundIdentityFetch: (options: Parameters<typeof actual.createOutboundIdentityFetch>[0]) =>
        githubRequest.fetch ? { fetch: githubRequest.fetch, async close() {} } : actual.createOutboundIdentityFetch(options) };
});

/**
 * The end-to-end reachability proof for the durable-push producer the GitHub
 * plugin actually ships. It deliberately reads the plugin's own published
 * normalized manifest rather than a fixture: the routing declared there is the
 * single fact that decides whether `ensure` can mint an Account endpoint at
 * all, and a fixture copy would pass while the shipped plugin stayed
 * unreachable.
 */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../..");
const GITHUB_PLUGIN_MANIFEST_PATH = resolve(
    REPO_ROOT,
    "apps/cli/assets/bundled-plugin-manifests/scm-github.json",
);

const PREVIEW_LIFECYCLE_EVENT = "automation/pull-request-lifecycle-v1";
const SERVER_IDENTITY_ID = "srv_githubAccountEndpoint1";
const PUBLIC_SERVER_URL = "https://happier.example";
const MACHINE_ID = "github-endpoint-machine";
const MACHINE_INSTALLATION_ID = "github-endpoint-installation";
const MATERIALIZATION_ID = "github-endpoint-materialization";
const ROUTING_SOURCE_INSTANCE_ID = "github:repository:849312001";

async function prepareRedeemedSlackChannel(input: Readonly<{
    app: ReturnType<typeof createAuthenticatedTestApp>;
    owner: string;
    machineKey: Uint8Array;
    teamId: string;
    appId: string;
    botToken: string;
}>) {
    const { app, owner, teamId, appId, botToken } = input;
    const service = { pluginId: SLACK_APP_WEBHOOK_CONTRIBUTION_V1.pluginId, localId: SLACK_CONNECTED_ACCOUNT_ID };
    const modeId = 'events-api-bot-token';
    const mode = slackConnectedAccountRuntime.authentication.modes[modeId];
    if (mode?.kind !== 'manual') throw new Error('Expected the Slack Events API enrollment');
    const posts: unknown[] = [];
    const http = createPluginHttpFixture({ async request(request) {
        const method = new URL(request.url).pathname;
        // Sign-in also runs in a browser, which may not send Slack an Authorization header: there the token is in the form.
        if (method === '/api/chat.postMessage') expect(request.headers?.Authorization).toBe(`Bearer ${botToken}`);
        else expect(new URLSearchParams(new TextDecoder().decode(request.body)).get('token')).toBe(botToken);
        const providerResponse = method === '/api/auth.test' ? { ok: true, team_id: teamId, user_id: 'U1', bot_id: 'B1' }
            : method === '/api/bots.info' ? { ok: true, bot: { id: 'B1', user_id: 'U1', app_id: appId, name: 'Happier' } }
            : method === '/api/chat.postMessage' ? { ok: true, channel: 'C1', ts: '1700000000.000002' } : null;
        if (!providerResponse) throw new Error(`Unexpected Slack API operation ${method}`);
        if (method === '/api/chat.postMessage') posts.push(JSON.parse(new TextDecoder().decode(request.body)));
        return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(providerResponse)) };
    } });
    const captured: { services?: PluginInvocationContext['services'] } = {};
    const hostFixture = definePlugin({ id: 'fixture.slack-host', version: '1.0.0', actions: {
        'capture-services': { title: 'Capture fixture services', surfaces: ['plugin'], run: async (_input, context) => {
            captured.services = context.services;
            return null;
        } },
    } });
    const kit = await createPluginTestkit({ manifest: hostFixture.manifest, module: hostFixture, services: { http } });
    try { await kit.invokeAction('capture-services', null); } finally { await kit.dispose(); }
    const { services } = captured;
    if (!services) throw new Error('SDK testkit did not supply invocation services');
    const staged = new Map<string, string>();
    const attemptId = 'redeemed-slack-installation';
    const invocation = {
        plugin: { id: service.pluginId, version: '0.0.0' }, invokedAtMs: 1,
        contribution: { id: service.localId, qualifiedId: `${service.pluginId}/connectedAccounts/${service.localId}` },
        surface: 'plugin' as const, signal: new AbortController().signal,
    };
    const configuration = { revision: '1', values: {}, async getSecret() { return null; } };
    const completion = await mode.complete({ fields: { botToken } }, {
        ...invocation, service, attempt: { kind: 'connect', attemptId }, services,
        configuration: { ...configuration, target: { kind: 'attempt', service, attemptId, modeId } },
        attemptCredentials: {
            async get(key) { return staged.get(key) ?? null; },
            async set(key, value) { staged.set(key, value); },
            async delete(key) { staged.delete(key); },
        },
    });
    if (completion.status !== 'connected' || !completion.accountId) throw new Error('Slack Connected Account enrollment did not verify');
    const material = { type: 'dataKey' as const, machineKey: input.machineKey };
    const settlement = createConnectedAccountCredentialSettlement({
        now: Date.now, resolveAccountMode: async () => 'e2ee', parseConfigurationContent: value => value,
        seal: (kind, _mode, payload) => sealQualifiedConnectedAccountContentEnvelope({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), accountMode: 'e2ee', kind, material, payload,
            randomBytes: tweetnacl.randomBytes }),
        open: (kind, _mode, envelope) => openQualifiedConnectedAccountContentEnvelope({ accountMode: 'e2ee', kind, material, envelope }),
        mutateCredential: async payload => {
            const response = await app.inject({ method: 'POST', url: '/v4/connect/qualified/credential', headers: { 'x-test-user-id': owner }, payload });
            expect(response.statusCode).toBe(200);
            return QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(response.json());
        },
        async mutateCredentialHealth() { throw new Error('Enrollment must not update credential health'); },
        readCredential: async ref => {
            const result = await readQualifiedConnectedServiceCredential({ accountId: owner, ref });
            return result.status === 'resolved' ? { ref, ...result.credential } : null;
        },
        readConfiguration: async () => null, readHttpStatus: () => null, readFailureCode: () => null,
    });
    const connected = await settlement.settle({ service, intent: 'connect', authenticationModeId: modeId,
        accountId: completion.accountId, providerIdentity: completion.providerIdentity, displayName: completion.displayName, scopes: completion.scopes,
        expectedCredentialRevision: null, expectedCredentialConfigurationRevision: null, expectedConfigurationRevision: 'unconfigured',
        sourceCustody: { kind: 'managed', immutableGenerationId: 'slack-fixture', installSource: 'archive' },
        stagedCredentials: Object.fromEntries(staged),
    });
    if (connected.status !== 'connected') throw new Error(`Slack Connected Account settlement returned ${connected.status}`);
    const credentialRef = connected.account;
    staged.clear();
    const connectedAccounts: Pick<PluginInvocationContext['services']['connectedAccounts'], 'materialize'> = {
        async materialize(_purpose, request, options) {
            expect(options?.expectedAccount).toEqual(credentialRef);
            const stored = await readQualifiedConnectedServiceCredential({ accountId: owner, ref: credentialRef });
            if (stored.status !== 'resolved') throw new Error('Slack Connected Account credential was not stored');
            expect(stored.credential.content.t).toBe('encrypted');
            const { values } = QualifiedConnectedAccountCredentialPayloadV1Schema.parse(openQualifiedConnectedAccountContentEnvelope({
                kind: 'credential', accountMode: 'e2ee', material, envelope: stored.credential.content,
            }));
            return slackConnectedAccountRuntime.materialize(request, {
                ...invocation, account: credentialRef, services,
                configuration: { ...configuration, target: { kind: 'account', account: credentialRef, modeId } },
                credentials: { async get(key) { return values[key] ?? null; } },
            });
        },
    };
    const context: PluginInvocationContext = {
        ...invocation,
        caller: { kind: 'plugin', pluginId: 'happier.channels', occurrenceId: 'core-1',
            sourceCustody: { kind: 'managed', immutableGenerationId: 'core-1', installSource: 'npm' },
            contribution: { id: 'fixture', qualifiedId: 'happier.channels/actions/fixture' },
            materialization: { pluginId: 'happier.channels', machineId: MACHINE_ID, materializationId: 'core-1' } },
        // The daemon supplies these services in production. The fixture binds its real Slack runtime to the stored credential and Slack HTTP.
        services: { ...services, connectedAccounts: { ...services.connectedAccounts, ...connectedAccounts } },
    };
    const setup = await setupSlackChannels({ credentialRef, transport: 'durablePush' }, context);
    const binding = setup.webhookEndpointBinding;
    if (binding?.kind !== 'slackSharedInstallationV1') throw new Error('Slack setup did not produce its shared installation binding');
    const reply = async () => {
        const endpoint = { kind: 'shared', audience: 'shared', id: createSlackChannelEndpointId(teamId, 'C1'), label: 'General' };
        await expect(deliverSlackMessage({ v: 1, connectionId: 'slack-connection', credentialRef,
            providerConnectionKey: setup.providerConnectionKey, providerConfigVersion: setup.providerConfigVersion,
            providerConfig: setup.providerConfig, endpoint, content: { text: 'Slack installation is ready' }, deliveryKey: 'slack-installation-reply',
            linkPreviewPolicy: 'suppress',
        }, context)).resolves.toEqual({ kind: 'delivered', providerMessageIds: ['1700000000.000002'] });
        expect(posts).toEqual([expect.objectContaining({ channel: 'C1', text: 'Slack installation is ready' })]);
    };
    return { setup, binding, reply };
}

type GithubPluginManifestFacts = Readonly<{
    pluginId: string;
    version: string;
    normalizedManifest: Record<string, unknown>;
    webhookLocalId: string;
    handlerActionLocalId: string;
}>;

function readGithubPluginManifestFacts(): GithubPluginManifestFacts {
    const normalizedManifest = readIndexedBundledDeclarationManifest(GITHUB_PLUGIN_MANIFEST_PATH);
    const contributes = normalizedManifest.contributes as Record<string, unknown>;
    const webhooks = contributes.webhooks as ReadonlyArray<Record<string, unknown>>;
    const webhook = webhooks.find(({ id }) => id === GITHUB_WEBHOOK_CONTRIBUTION_ID)!;
    const handlerAction = webhook.handlerAction as Record<string, unknown>;
    return {
        pluginId: String(normalizedManifest.id),
        version: String(normalizedManifest.version),
        normalizedManifest,
        webhookLocalId: String(webhook.id),
        handlerActionLocalId: String(handlerAction.localId),
    };
}

const MANIFEST = readGithubPluginManifestFacts();

const MATERIALIZATION_REF = {
    machineId: MACHINE_ID,
    materializationId: MATERIALIZATION_ID,
    pluginId: MANIFEST.pluginId,
} as const;

/**
 * Rewrites only the webhook routing of the shipped manifest. It reproduces the
 * exact predecessor declaration (`providerInstallation`) so the reason the
 * plugin had to move to `accountEndpoint` stays falsifiable instead of being
 * asserted from the constant it changed.
 */
function manifestWithWebhookRouting(routing: string): Record<string, unknown> {
    const copy = JSON.parse(JSON.stringify(MANIFEST.normalizedManifest)) as Record<string, unknown>;
    const contributes = copy.contributes as Record<string, unknown>;
    const webhooks = contributes.webhooks as Array<Record<string, unknown>>;
    for (const webhook of webhooks) {
        (webhook.verifier as Record<string, unknown>).routing = routing;
    }
    return copy;
}

async function seedAccount(
    normalizedManifest: Record<string, unknown> = MANIFEST.normalizedManifest,
    machineId = MACHINE_ID,
    enrolledAccountId?: string,
): Promise<string> {
    const pluginId = String(normalizedManifest.id);
    const version = String(normalizedManifest.version);
    const release = normalizePluginReleaseFactsV1({
        ref: { pluginId, version },
        archiveDigestSha256: `sha256:${"a".repeat(64)}`,
        packageAssetArchive: {
            archiveDigestSha256: `sha256:${"b".repeat(64)}`,
            resources: (readDeclaredPackageAssetsV1(normalizedManifest) ?? []).map((asset) => ({
                ...asset,
                byteSize: 1,
                digestSha256: `sha256:${"c".repeat(64)}`,
            })),
        },
        normalizedManifest,
        collectionContracts: [],
        uiSlots: [],
    });
    const account = enrolledAccountId ? { id: enrolledAccountId } : await db.account.create({
        data: { encryptionMode: "plain" },
        select: { id: true },
    });
    await db.machine.create({
        data: {
            id: machineId,
            accountId: account.id,
            metadata: "{}",
            installationId: MACHINE_INSTALLATION_ID,
            pluginMaterializationRevision: 1n,
            operationProtocolCapabilities: { pluginWebhookClaim: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        },
    });
    await db.accountPluginIntent.create({
        data: {
            accountId: account.id,
            pluginId,
            desiredVersion: version,
            enabled: true,
            writableCollections: [],
        },
    });
    await db.accountPluginRelease.create({
        data: {
            accountId: account.id,
            pluginId,
            version,
            archiveDigestSha256: release.archiveDigestSha256,
            normalizedManifest: release.normalizedManifest,
            collectionContracts: [],
            uiSlots: [],
            packageAssetArchive: release.packageAssetArchive,
        },
    });
    await db.pluginMachineMaterialization.create({
        data: {
            accountId: account.id,
            serverIdentityId: SERVER_IDENTITY_ID,
            machineId,
            materializationId: MATERIALIZATION_ID,
            pluginId,
            version,
            sourceClass: "registryPackage",
            portableRelease: true,
            archiveDigestSha256: release.archiveDigestSha256,
            uiArtifacts: [],
            enabled: true,
            trustState: "trusted",
            observedAt: new Date("2026-08-22T00:00:00.000Z"),
        },
    });
    return account.id;
}

async function ensureGithubEndpoint(accountId: string, idempotencyKey: string) {
    return await createPluginWebhookEndpointActionsV1().ensure({
        accountId,
        input: PluginWebhookEndpointEnsureInputV1Schema.parse({
            webhookContribution: {
                pluginId: MANIFEST.pluginId,
                localId: MANIFEST.webhookLocalId,
            },
            targetMaterialization: MATERIALIZATION_REF,
            sourceInstanceId: ROUTING_SOURCE_INSTANCE_ID,
            setup: { kind: "accountEndpointV1", credential: "serverGenerated" },
            idempotencyKey,
        }),
    });
}

/** This Home's own GitHub App, its approval routes, and the GitHub that answers them. */
async function startGithubHomeApp(
    app: ReturnType<typeof createAuthenticatedTestApp>, env: NodeJS.ProcessEnv, opaqueRouteId: string, webhookSecret: string,
) {
    const home = await db.account.create({ data: { homeRole: "owner", status: "active", encryptionMode: "plain" } });
    const { privateKey } = generateKeyPairSync("rsa", {
        modulusLength: 2048,
        publicKeyEncoding: { type: "spki", format: "pem" },
        privateKeyEncoding: { type: "pkcs1", format: "pem" },
    });
    const registration = await createHomeGitHubAppRegistration({ actorAccountId: home.id, input: {
        githubHost: "https://github.com", githubAppId: 456n, githubClientId: "fixture-client", githubAppSlug: "fixture-app",
        secrets: { v: 1, privateKey, clientSecret: "fixture-client-secret", webhookSecret },
    } });
    if (registration.status !== "created") throw new Error(registration.status);
    env.HAPPIER_ALWAYS_ON_GITHUB_APP_REGISTRATION_ID = registration.registration.id;
    env.HAPPIER_ALWAYS_ON_GITHUB_WEBHOOK_ROUTE_ID = opaqueRouteId;
    registerGithubSharedInstallationOAuthRoutes(app, { env });
    const github = { installed: true, role: "admin", account: { type: "Organization", id: 789, login: "fixture-org" }, userUnavailable: false };
    githubRequest.fetch = async (target, init) => {
        const url = new URL(target);
        switch (url.pathname) {
            case "/login/oauth/access_token":
                expect(JSON.parse(String(init?.body)).code_verifier).toBeTruthy();
                return Response.json({ access_token: "github-user-token" });
            case "/user":
                if (github.userUnavailable) throw new TypeError("GitHub user endpoint is unreachable");
                return Response.json({ id: 25, login: "fixture-admin" });
            case "/repos/fixture-org/app/installation":
            case "/repos/fixture-admin/app/installation":
                return github.installed
                    ? Response.json({ id: 123, app_id: 456, account: github.account, suspended_at: null })
                    : Response.json({ message: "Not Found" }, { status: 404 });
            case "/app/installations/123/access_tokens":
                expect(init?.method).toBe("POST");
                return Response.json({ token: "github-installation-token" });
            case "/orgs/fixture-org/memberships/fixture-admin":
                return Response.json({ user: { id: 25 }, state: "active", role: github.role });
            default:
                throw new Error(`Unexpected GitHub request path ${url.pathname}`);
        }
    };
    return github;
}

function readOpaqueRouteId(publicUrl: string): string {
    const path = new URL(publicUrl).pathname;
    const prefix = "/v1/plugins/webhooks/";
    expect(path.startsWith(prefix)).toBe(true);
    return path.slice(prefix.length);
}

const PUSH_BODY = Buffer.from(JSON.stringify({
    action: "opened",
    repository: { full_name: "happier-dev/happier" },
}), "utf8");

function githubHeaders(secret: string, deliveryId: string) {
    return {
        "content-type": "application/json",
        "x-github-delivery": deliveryId,
        "x-github-event": "issues",
        "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(PUSH_BODY).digest("hex")}`,
    };
}

describe("Account webhook endpoint with the shipped GitHub producer", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-github-account-endpoint-",
            initAuth: true,
            initEncrypt: true,
            env: {
                HANDY_MASTER_SECRET: "github-account-endpoint-master-secret",
                HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID,
                HAPPIER_PUBLIC_SERVER_URL: PUBLIC_SERVER_URL,
            },
        });
    }, 180_000);

    afterAll(async () => await harness.close());

    afterEach(async () => {
        githubRequest.fetch = null;
        harness.resetEnv({
            HANDY_MASTER_SECRET: "github-account-endpoint-master-secret",
            HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID,
            HAPPIER_PUBLIC_SERVER_URL: PUBLIC_SERVER_URL,
        });
        await harness.resetDbTables([
            () => db.savedSecretResource.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.pluginWebhookEndpointOperation.deleteMany(),
            () => db.pluginWebhookCredential.deleteMany(),
            () => db.pluginWebhookDelivery.deleteMany(),
            () => db.pluginWebhookEndpoint.deleteMany(),
            () => db.pluginWebhookRoute.deleteMany(),
            () => db.gitHubAppRegistration.deleteMany(),
            () => db.pluginMachineMaterialization.deleteMany(),
            () => db.accountPluginIntent.deleteMany(),
            () => db.accountPluginRelease.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("binds a consented Telegram Saved Secret to the exact bot through present-user endpoint ensure", async () => {
        const telegramManifest = readIndexedBundledDeclarationManifest(resolve(
            REPO_ROOT, 'apps/cli/assets/bundled-plugin-manifests/channel-telegram.json',
        ));
        const accountId = await seedAccount(telegramManifest);
        const resourceId = 'telegram-status-notice-secret';
        const secret = '123:fixture-hosted-token';
        const storeToken = (consent: { allowHostedWorkerUse: true } | {
            hostedWorkerConsents: [{ service: 'always_on'; purpose: 'channel_status_notice' }];
        }) => encodeSensitiveContentForAtRestStorage({
            contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
            content: { t: 'plain', v: { v: 1, name: 'Telegram bot token', kind: 'token', value: secret, ...consent } },
            contentSchema: SavedSecretResourceStoredContentV1Schema,
        });
        await db.savedSecretResource.create({ data: {
            id: resourceId, ownerAccountId: accountId, displayName: 'Telegram bot token',
            kind: 'token', encryptionMode: 'plain', revision: 1,
            storedContent: storeToken({ allowHostedWorkerUse: true }),
        } });
        const getMe = vi.fn(async () => Response.json({
            ok: true, result: { id: 123, is_bot: true, username: 'testbot', first_name: 'Test' },
        }));
        vi.stubGlobal('fetch', getMe);
        const app = createAuthenticatedTestApp();
        registerPluginWebhookEndpointRoutes(app, undefined, { HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1' });
        const routingPolicy = {
            kind: 'telegramSenderAllowListV1' as const, chatId: '77', messageThreadId: null, allowedSenderIds: ['77'],
        };
        const ordinary = {
            webhookContribution: { pluginId: TELEGRAM_CHANNEL_PLUGIN_ID, localId: TELEGRAM_UPDATES_WEBHOOK_ID },
            targetMaterialization: { ...MATERIALIZATION_REF, pluginId: TELEGRAM_CHANNEL_PLUGIN_ID },
            sourceInstanceId: 'channels:unconsented', idempotencyKey: 'telegram-unconsented-setup',
            setup: { kind: 'accountEndpointV1', credential: 'serverGenerated', routingPolicy },
        } as const;
        const binding = { resourceId, resourceRevision: 1, botId: '123' };
        const request = {
            ...ordinary, sourceInstanceId: 'channels:consented', idempotencyKey: 'telegram-consented-setup',
            setup: { ...ordinary.setup, telegramStatusNoticeBinding: binding },
        };
        const post = (payload: PluginWebhookEndpointEnsureInputV1) => app.inject({
            method: 'POST', url: PluginWebhookActionHttpPathsV1['plugin.webhook.endpoint.ensure'],
            headers: { 'x-test-user-id': accountId }, payload,
        });
        try {
            const missingPolicy = await post({ ...ordinary, setup: { kind: 'accountEndpointV1', credential: 'serverGenerated' } });
            expect(missingPolicy.statusCode).toBe(404);
            expect(await db.pluginWebhookEndpoint.count()).toBe(0);
            const unconsented = await post(ordinary);
            expect(unconsented.statusCode).toBe(200);
            expect(getMe).not.toHaveBeenCalled();
            const missingScopedConsent = await post(request);
            expect(missingScopedConsent.statusCode).toBe(403);
            expect(missingScopedConsent.json()).toEqual({ error: 'hosted_worker_use_not_allowed' });
            expect(getMe).not.toHaveBeenCalled();
            await db.savedSecretResource.update({ where: { id: resourceId }, data: {
                storedContent: storeToken({ hostedWorkerConsents: [{ service: 'always_on', purpose: 'channel_status_notice' }] }),
            } });
            const wrongBot = { ...request, setup: { ...request.setup, telegramStatusNoticeBinding: { ...binding, botId: '456' } } };
            const refusal = await post(wrongBot);
            expect(refusal.statusCode).toBe(422);
            expect(refusal.json()).toEqual({ error: 'bot_mismatch' });
            expect(await db.pluginWebhookEndpoint.count()).toBe(1);

            const accepted = await post(request);
            expect(accepted.statusCode).toBe(200);
            const created = PluginWebhookEndpointEnsureResultV1Schema.parse(accepted.json());
            expect(accepted.body).not.toContain(secret);
            expect(await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: created.webhookEndpointId } }))
                .toMatchObject({ telegramStatusNoticeBinding: binding, routingPolicy });
            expect(getMe).toHaveBeenCalledTimes(2);

            const actions = createPluginWebhookEndpointActionsV1();
            const checkCorrespondence = (setup: typeof ordinary.setup | typeof request.setup) => actions.checkCorrespondence({
                accountId, callerPluginId: TELEGRAM_CHANNEL_PLUGIN_ID,
                input: {
                    webhookEndpointId: created.webhookEndpointId, webhookContribution: request.webhookContribution,
                    targetMaterialization: request.targetMaterialization, sourceInstanceId: request.sourceInstanceId, setup,
                },
            });
            await expect(checkCorrespondence(request.setup)).resolves.toMatchObject({ kind: 'ready' });
            await expect(checkCorrespondence(ordinary.setup)).resolves.toEqual({ kind: 'unavailable', code: 'endpoint_unavailable' });
            await expect(checkCorrespondence(wrongBot.setup)).resolves.toEqual({ kind: 'unavailable', code: 'endpoint_unavailable' });
            await expect(checkCorrespondence({ ...request.setup, routingPolicy: { ...routingPolicy, allowedSenderIds: ['77', '88'] } }))
                .resolves.toEqual({ kind: 'unavailable', code: 'endpoint_unavailable' });

            const outsiderMachineId = 'telegram-outsider-machine';
            const outsider = await seedAccount(telegramManifest, outsiderMachineId);
            const crossAccount = await app.inject({
                method: 'POST', url: PluginWebhookActionHttpPathsV1['plugin.webhook.endpoint.ensure'],
                headers: { 'x-test-user-id': outsider },
                payload: { ...request, targetMaterialization: { ...request.targetMaterialization, machineId: outsiderMachineId } },
            });
            expect(crossAccount.statusCode).toBe(404);
            expect(crossAccount.json()).toEqual({ error: 'resource_not_found' });

            await db.savedSecretResource.update({ where: { id: resourceId }, data: { revision: 2 } });
            const replay = await post(request);
            expect(replay.statusCode).toBe(200);
            expect(PluginWebhookEndpointEnsureResultV1Schema.parse(replay.json())).toMatchObject({
                webhookEndpointId: created.webhookEndpointId, readiness: 'credentialDisclosureLost',
            });
            expect(replay.json()).not.toHaveProperty('oneTimeGeneratedSecret');
            const changedReplay = await post(wrongBot);
            expect(changedReplay.statusCode).toBe(409);
            expect(changedReplay.json()).toEqual({ error: 'idempotency_conflict' });
            expect(getMe).toHaveBeenCalledTimes(2);
        } finally {
            vi.unstubAllGlobals();
            await app.close();
        }
    });

    it("keeps independent GitHub Events observers available and refuses managed deploy-on-push on a private Home", async () => {
        harness.resetEnv({
            HANDY_MASTER_SECRET: "github-account-endpoint-master-secret",
            HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID,
            HAPPIER_PUBLIC_SERVER_URL: "https://127.0.0.1:8443",
        });
        const accountId = await seedAccount();
        const repositoryId = ROUTING_SOURCE_INSTANCE_ID.split(":").at(-1)!;
        const repository = { id: Number(repositoryId), name: "example", full_name: "fixture/example", owner: { login: "fixture" } };
        const automationId = randomUUID();
        const triggerId = randomUUID();
        const app = createAuthenticatedTestApp();
        registerAutomationV3Routes(app);
        try {
            const post = (managed: boolean) => app.inject({
                method: "POST",
                url: "/v3/automations",
                headers: { "x-test-user-id": accountId },
                payload: {
                    automationId, name: "Deploy on push", enabled: true,
                    assignments: [{ machineId: MACHINE_ID }],
                    executionRecipe: createAutomationWorkflowRecipeFixture({
                        templateVersion: 1, directory: "/workspace/app", prompt: "Deploy",
                    }),
                    triggers: [{
                        triggerId, ...(managed ? { managedGithubRepositoryId: repositoryId } : {}),
                        trigger: {
                            kind: "pluginEvent", enabled: true, sourceInstanceId: ROUTING_SOURCE_INSTANCE_ID,
                            sourceContractVersion: 1, displayLabel: repository.full_name, filter: null,
                            maximumObservationAgeMs: null,
                            eventRef: { pluginId: MANIFEST.pluginId, localId: GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 },
                            sourceConfig: { v: 1, repository: createGithubRepositorySourceConfig(repository),
                                credentialRef: { service: GITHUB_CONNECTED_ACCOUNT_SERVICE, accountId: "fixture-github" } },
                            observationTransport: { kind: "checkpointedPull", watcherMaterializationRef: {
                                machineId: MACHINE_ID, pluginId: MANIFEST.pluginId, materializationId: MATERIALIZATION_ID,
                            } },
                        },
                    }],
                },
            });
            const refused = await post(true);
            expect(refused.statusCode).toBe(400);
            expect(refused.json()).toEqual({ error: "github_webhook_home_unreachable" });
            expect(await db.automation.findUnique({ where: { id: automationId } })).toBeNull();
            expect(await db.automationTrigger.findUnique({ where: { id: triggerId } })).toBeNull();
            expect(await db.pluginWebhookEndpoint.count({ where: { accountId } })).toBe(0);

            const ordinaryObserver = await post(false);
            expect(ordinaryObserver.statusCode).toBe(200);
            expect(await db.automationTrigger.findUnique({ where: { id: triggerId } })).toMatchObject({
                automationId, observationTransport: "checkpointedPull", watcherMachineId: MACHINE_ID,
                webhookEndpointId: null,
            });
            expect(await db.pluginWebhookEndpoint.count({ where: { accountId } })).toBe(0);
        } finally {
            await app.close();
        }
    });

    it.each([
        ["accepted", "watcher", "plain", PUBLIC_SERVER_URL],
        ["accepted", "watcher", "e2ee", PUBLIC_SERVER_URL],
        ["refused", "watcher", "plain", PUBLIC_SERVER_URL],
        ["refused", "watcher", "e2ee", PUBLIC_SERVER_URL],
        ["no HTTPS", "watcher", "plain", "http://happier.example"],
        ["no HTTPS", "watcher", "e2ee", "http://happier.example"],
        ["accepted", "webhook-only", "plain", PUBLIC_SERVER_URL],
        ["accepted", "webhook-only", "e2ee", PUBLIC_SERVER_URL],
        ["refused", "webhook-only", "plain", PUBLIC_SERVER_URL],
        ["replacement setup refused", "watcher", "plain", PUBLIC_SERVER_URL],
        ["no-expiry with the Machine online", "webhook-only", "e2ee", PUBLIC_SERVER_URL],
        ["no-expiry with the Machine offline", "webhook-only", "e2ee", PUBLIC_SERVER_URL],
    ] as const)("settles a %s SEP-3415 webhook through Automation Save and Home ingress for a %s source (%s, %s)", async (outcome, transport, mode, homeUrl) => {
        const noExpiry = outcome === "no-expiry with the Machine online" || outcome === "no-expiry with the Machine offline";
        const replacing = outcome === "replacement setup refused";
        const accepted = outcome === "accepted" || noExpiry || replacing;
        harness.resetEnv({ HANDY_MASTER_SECRET: "github-account-endpoint-master-secret",
            HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID, HAPPIER_PUBLIC_SERVER_URL: homeUrl });
        const pluginId = "happier.mcp.events";
        const localId = "mcp/linear/issues-opened";
        const source = { serverId: "linear", eventName: "issues.opened", input: { team: "ENG" },
            ...(transport === "watcher" ? { delivery: "webhook" as const } : {}) };
        const sourceIdentity = buildSep3415EventSourceIdentityV1(source);
        const sourceInstanceId = buildSep3415EventSourceInstanceIdV1(source);
        const materialization = { machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID, pluginId };
        const sourceConfigSchema = { type: "object", additionalProperties: true } as const;
        const manifest = definePlugin({
            id: pluginId, version: "1.0.0",
            actions: {
                setup: { title: "Configure source", execution: { target: "daemon" }, surfaces: ["plugin"], dangerLevel: "safe",
                    resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(1, sourceConfigSchema), run: async () => null },
                [SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1]: { title: "Receive events", execution: { target: "daemon" }, surfaces: ["plugin"], dangerLevel: "safe", run: async () => null },
            },
            webhooks: { "sep3415-standard-webhook": { title: "MCP webhook", verifier: { kind: "standard_webhooks_v1", routing: "accountEndpoint" }, handlerAction: { localId: SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1 } } },
            events: { [localId]: { declaration: { kind: "event", title: "Issue opened", payloadSchema: { type: "object" },
                automation: { v: 1, eligible: true, source: { sourceContractVersion: 1,
                    supportedObservationTransports: transport === "watcher" ? ["checkpointedPull", "durablePush"] : ["durablePush"], sourceConfigSchema,
                    webhookContributionRef: { pluginId, localId: "sep3415-standard-webhook" }, setupActionRef: { pluginId, localId: "setup" },
                } },
            } } },
        }).manifest;
        const contentKeys = tweetnacl.box.keyPair();
        const encryptedAccount = mode === "e2ee" ? await db.account.create({
            data: { encryptionMode: "e2ee", ...createSignedAccountContentBinding(contentKeys.publicKey) }, select: { id: true },
        }) : null;
        const accountId = await seedAccount(manifest, MACHINE_ID, encryptedAccount?.id);
        const ensureRequest = {
            accountId, input: { webhookContribution: { pluginId, localId: "sep3415-standard-webhook" },
                targetMaterialization: materialization, sourceInstanceId, setup: { kind: "accountEndpointV1", credential: "serverGenerated" }, idempotencyKey: randomUUID() },
        } as const;
        const endpointActions = createPluginWebhookEndpointActionsV1();
        const directEndpoint = transport === "webhook-only" ? await endpointActions.ensure(ensureRequest) : null;
        const triggerId = randomUUID();
        const automationId = randomUUID();
        const eventRef = { pluginId, localId };
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
        const cryptoMaterial = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: "e2ee",
            material: { type: "legacy", secret: tweetnacl.randomBytes(32) } });
        const material = cryptoMaterial.material;
        const createTrigger = (watcherMaterializationId: string, pollingChosen: boolean, triggerRevision = 0) => {
            const trigger = {
                kind: "pluginEvent", enabled: true, sourceContractVersion: 1, eventRef, sourceInstanceId,
                displayLabel: "MCP issue opened", sourceConfig: pollingChosen
                    ? { serverId: source.serverId, eventName: source.eventName, input: source.input, delivery: "poll" } : source,
                filter: null, maximumObservationAgeMs: null,
                observationTransport: directEndpoint ? { kind: "durablePush", webhookEndpointId: directEndpoint.webhookEndpointId,
                    endpointMaterializationRef: materialization, webhookRoutingSourceInstanceId: sourceInstanceId,
                    setup: { kind: "accountEndpointV1", credential: "serverGenerated" } }
                    : { kind: "checkpointedPull", watcherMaterializationRef: { ...materialization, materializationId: watcherMaterializationId } },
            } as const;
            return mode === "plain" ? trigger : sealAutomationPluginEventTriggerInputV1({
                trigger,
                binding: { v: 1, automationId, triggerId, triggerRevision, triggerKind: "pluginEvent", eventRef, sourceSelectorId },
                seal: ({ binding, definition }) => sealAutomationTriggerDefinitionStoredEnvelopeV1({
                    mode: "e2ee", writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
                    material, randomBytes: tweetnacl.randomBytes, binding, definition,
                }),
            });
        };
        const triggers = { webhook: createTrigger(MATERIALIZATION_ID, false), poll: createTrigger(MATERIALIZATION_ID, true) };
        const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/workspace/app", prompt: "Triage" });
        const writePolicy = admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null });
        const app = createAuthenticatedTestApp({ authentication: noExpiry ? "real" : "fixture" });
        const accountHeaders = noExpiry ? { authorization: `Bearer ${await auth.createToken(accountId, undefined, {
            signIn: { none: "readiness" }, kind: "account", authority: "present_user",
        })}` } : { "x-test-user-id": accountId };
        const historicalRecipe = noExpiry && recipe.workflow.t === "plain" ? { ...recipe, workflow: {
            t: "encrypted", c: sealAccountScopedBlobCiphertext({ writePolicy, kind: "automation_template_payload",
                material, randomBytes: tweetnacl.randomBytes, payload: recipe.workflow.v }),
        } } : undefined;
        const sendSigned = (url: string, secret: string, body: object, deliveryId: string) => {
            const payload = JSON.stringify(body);
            const timestamp = String(Math.floor(Date.now() / 1_000));
            const signature = createHmac("sha256", decodeBase64(secret.slice("whsec_".length), "base64"))
                .update(`${deliveryId}.${timestamp}.${payload}`).digest("base64");
            return app.inject({ method: "POST", url, payload, headers: {
                "content-type": "application/json", "webhook-id": deliveryId,
                "webhook-timestamp": timestamp, "webhook-signature": `v1,${signature}`,
            } });
        };
        const expiry = new Date(Date.now() + 60_000).toISOString();
        let callback: { url: string; path: string; secret: string } | undefined;
        let subscribeCount = 0;
        const event = {
            eventId: "evt-offline", name: source.eventName, timestamp: "", data: { issue: "ENG-42" },
            cursor: "issue-watermark",
        };
        const forward: ForwardManagedPluginWebhookOperation = async ({ target, operation }) => {
            expect(target).toEqual({ accountId, machineId: MACHINE_ID, installationId: MACHINE_INSTALLATION_ID });
            if (operation.kind === "unsubscribeSep3415") {
                return { kind: "unavailable", code: "target_unavailable" };
            }
            subscribeCount++;
            expect(operation).toMatchObject({ kind: "subscribeSep3415", binding: { triggerId } });
            if (operation.kind !== "subscribeSep3415") throw new Error("Expected the managed SEP-3415 operation");
            if (mode === "e2ee") expect(operation).toMatchObject({ sourceInstanceId, storedDefinitionEnvelope: { t: "encrypted" } });
            callback = { url: operation.publicUrl, path: new URL(operation.publicUrl).pathname, secret: operation.signingSecret };
            expect(callback.secret).toMatch(/^whsec_/u);
            // SEP-3415 permits the provider to verify the callback before returning from subscribe.
            const challenge = await sendSigned(callback.path, callback.secret, { type: "verification", challenge: "prove-intent" }, "verification");
            expect(challenge.statusCode).toBe(200);
            expect(challenge.json()).toEqual({ challenge: "prove-intent" });
            event.timestamp = new Date().toISOString();
            if (accepted) {
                const pending = await sendSigned(callback.path, callback.secret, event, "delivery");
                expect(pending.statusCode).toBe(503);
                expect(await db.automationRun.count({ where: { automationId } })).toBe(0);
            }
            return accepted && !(replacing && subscribeCount === 2)
                ? { kind: "subscribedSep3415", subscription: { id: "sep3415-subscription", refreshBefore: expiry }, requiresMachineOnlySecret: true }
                : { kind: "unavailable", code: "mcp_webhook_subscription_forbidden" };
        };
        const cleanupInstallationKeys = noExpiry ? installationKeyPairFixture() : undefined;
        const cleanupPresence = cleanupInstallationKeys ? startTeamCredentialActionSocketPresence(app) : undefined;
        if (!cleanupPresence) app.decorate("forwardManagedPluginWebhookToMachine", forward);
        registerAutomationV3Routes(app);
        registerPluginWebhookIngressRoute(app, { env: {
            HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
            HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID,
        } });
        try {
            const cleanupMethod = `${MACHINE_ID}:${MANAGED_PLUGIN_WEBHOOK_DAEMON_RPC_METHOD_V1}`;
            const cleanupPackets: SocketRpcRequestPayload[] = [];
            let subscribePacket: Extract<Parameters<ForwardManagedPluginWebhookOperation>[0]["operation"], { kind: "subscribeSep3415" }> | undefined;
            let fixtureFailure: unknown;
            const machine = cleanupInstallationKeys && cleanupPresence ? await (async () => {
                await db.machine.update({ where: { id: MACHINE_ID }, data: {
                    installationMlDsa65PublicKey: new Uint8Array(cleanupInstallationKeys.publicKey),
                } });
                const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
                const target = { accountId, machineId: MACHINE_ID, installationId: MACHINE_INSTALLATION_ID };
                const socket = await cleanupPresence.connect({ baseUrl, ...target, keys: cleanupInstallationKeys });
                socket.on(SOCKET_RPC_EVENTS.REQUEST, async (packet: SocketRpcRequestPayload, acknowledge: (result: unknown) => void) => {
                    try {
                        const operation = ManagedPluginWebhookRequestV1Schema.parse(packet.params);
                        if (operation.kind === "subscribeSep3415") {
                            subscribePacket = operation;
                            acknowledge(await forward({ target, operation }));
                        } else {
                            cleanupPackets.push(packet);
                            acknowledge({ kind: "removed" });
                        }
                    } catch (error) {
                        fixtureFailure = error;
                        acknowledge({ kind: "unavailable", code: "fixture_unavailable" });
                    }
                });
                await new Promise<void>(resolve => {
                    socket.once(SOCKET_RPC_EVENTS.REGISTERED, () => resolve());
                    socket.emit(SOCKET_RPC_EVENTS.REGISTER, { method: cleanupMethod });
                });
                return socket;
            })() : undefined;
            const post = (watcherMaterializationId = MATERIALIZATION_ID, pollingChosen = false) => app.inject({
                method: "POST", url: "/v3/automations", headers: accountHeaders,
                payload: {
                    automationId, name: "MCP issue opened", enabled: true,
                    ...(replacing ? { observationOnly: { kind: "observationOnly", templateVersion: 1 }, assignments: [] } : {
                        ...(noExpiry ? {} : { workflowDefinitionId: "builtin:keep-going" }),
                        assignments: [{ machineId: MACHINE_ID }],
                        executionRecipe: historicalRecipe ??
                            (mode === "e2ee" ? { ...recipe, workflow: { t: "encrypted", c: "test-workflow-context" } } : recipe),
                    }),
                    triggers: [{ triggerId, trigger: watcherMaterializationId !== MATERIALIZATION_ID && triggers.webhook.observationTransport.kind === "checkpointedPull"
                        ? { ...triggers.webhook, observationTransport: { kind: "checkpointedPull",
                            watcherMaterializationRef: { ...materialization, materializationId: watcherMaterializationId } } }
                        : pollingChosen ? triggers.poll : triggers.webhook }],
                },
            });
            const save = await post();
            if (outcome === "no HTTPS") {
                expect(save.statusCode, save.body).toBe(400);
                expect(save.json()).toEqual({ error: "mcp_webhook_home_unreachable" });
                expect(await db.automationTrigger.count({ where: { automationId, enabled: true } }), save.body).toBe(0);
                expect(subscribeCount).toBe(0);
                const polling = await post(MATERIALIZATION_ID, true);
                expect(polling.statusCode, polling.body).toBe(200);
                expect(polling.json().triggers[0].observation).toMatchObject({ kind: "checkpointedPull" });
                expect(subscribeCount).toBe(0);
                return;
            }
            if (fixtureFailure) throw fixtureFailure;
            expect(save.json(), save.body).toMatchObject({ managedSep3415Webhooks: [{ triggerId, result: accepted
                ? { kind: "webhook" } : { kind: "unavailable", code: "mcp_webhook_subscription_forbidden" } }] });
            expect(save.statusCode).toBe(200);
            if (!callback) throw new Error("Automation Save did not subscribe");
            if (directEndpoint) expect(callback.url).toBe(directEndpoint.publicUrl);
            expect(save.body).not.toContain(callback.secret);
            if (outcome === "refused") {
                expect(await db.automationTrigger.count({ where: { automationId, enabled: true, observationTransport: "checkpointedPull" } }), save.body).toBe(0);
                expect(await db.automationTrigger.findUnique({ where: { id: triggerId } })).toMatchObject({
                    observationTransport: "durablePush", webhookEndpointId: directEndpoint?.webhookEndpointId ?? expect.any(String),
                });
                expect(await db.pluginWebhookEndpoint.count()).toBe(1);
                expect(await db.pluginWebhookRoute.count()).toBe(1);
                expect(await db.pluginWebhookCredential.count()).toBe(1);
                expect((await sendSigned(callback.path, callback.secret, event, "unsolicited")).statusCode).toBe(503);
                if (directEndpoint) {
                    const unsigned = await app.inject({ method: "POST", url: callback.path, payload: event });
                    expect(unsigned.statusCode).toBe(401);
                    const retry = await post();
                    expect(retry.statusCode, retry.body).toBe(200);
                    expect(retry.json().managedSep3415Webhooks).toEqual(save.json().managedSep3415Webhooks);
                    expect(subscribeCount).toBe(2);
                    expect(await db.pluginWebhookEndpoint.count()).toBe(1);
                    expect(await db.pluginWebhookCredential.count()).toBe(1);
                    const deleted = await app.inject({ method: "DELETE", url: `/v3/automations/${automationId}/triggers`,
                        headers: { "x-test-user-id": accountId }, payload: { triggerId, expectedRevision: retry.json().triggers[0].revision } });
                    expect(deleted.statusCode, deleted.body).toBe(200);
                    expect((await sendSigned(callback.path, callback.secret, event, "after-refusal-deletion")).statusCode).toBe(404);
                } else {
                    const revision = save.json().triggers[0].revision;
                    const { enabled, ...trigger } = createTrigger(MATERIALIZATION_ID, true, revision + 1);
                    const polling = await app.inject({ method: "PATCH", url: `/v3/automations/${automationId}/triggers`,
                        headers: { "x-test-user-id": accountId }, payload: { triggerId, expectedRevision: revision, enabled, trigger } });
                    expect(polling.statusCode, polling.body).toBe(200);
                    expect(polling.json().triggers[0]).toMatchObject({ id: triggerId, observation: { kind: "checkpointedPull" } });
                    expect(subscribeCount).toBe(1);
                }
                return;
            }
            expect(save.json().triggers[0].observation).toMatchObject({ kind: "durablePush" });
            if (directEndpoint) {
                const endpoint = await createPluginWebhookEndpointActionsV1().read({ accountId,
                    input: { webhookEndpointId: directEndpoint.webhookEndpointId } });
                expect(endpoint.publicUrl).toBe(directEndpoint.publicUrl);
                expect(endpoint).not.toHaveProperty("routingPolicy");
                await expect(createPluginWebhookEndpointActionsV1().checkCorrespondence({ accountId, callerPluginId: pluginId,
                    input: { webhookEndpointId: directEndpoint.webhookEndpointId, webhookContribution: endpoint.contribution,
                        targetMaterialization: materialization, sourceInstanceId, setup: { kind: "accountEndpointV1", credential: "serverGenerated" } },
                })).resolves.toMatchObject({ kind: "ready", webhookEndpointId: directEndpoint.webhookEndpointId });
            }
            const replaySave = await post();
            expect(replaySave.statusCode, replaySave.body).toBe(200);
            expect(replaySave.json().triggers[0].observation).toEqual(save.json().triggers[0].observation);
            if (!directEndpoint) {
                const conflictingSave = await post("changed-materialization");
                expect(conflictingSave.statusCode, conflictingSave.body).toBe(409);
            }
            expect(subscribeCount).toBe(1);
            if (replacing) {
                if (!("sourceConfig" in triggers.webhook)) throw new Error("Expected a plaintext webhook source");
                const oldCallback = callback;
                const currentTrigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
                if (!currentTrigger.webhookEndpointId) throw new Error("Expected the original webhook endpoint");
                const endpoint = { id: currentTrigger.webhookEndpointId, accountId };
                const { routingPolicy } = await db.pluginWebhookEndpoint.findFirstOrThrow({ where: endpoint, select: { routingPolicy: true } });
                if (!routingPolicy || typeof routingPolicy !== "object" || Array.isArray(routingPolicy)) {
                    throw new Error("Expected persisted webhook routing policy");
                }
                const grant = routingPolicy.sep3415Subscription;
                if (!grant || typeof grant !== "object" || Array.isArray(grant)) throw new Error("Expected persisted SEP-3415 grant");
                const { expiresAt, ...historicalGrant } = grant;
                expect(expiresAt).toBe(expiry);
                // Only the stored grant is historical. The provider gave the valid finite grant above.
                await db.pluginWebhookEndpoint.update({
                    where: endpoint, data: { routingPolicy: { ...routingPolicy, sep3415Subscription: historicalGrant } },
                });
                const current = await db.account.findUniqueOrThrow({
                    where: { id: accountId }, select: automationAccountCurrentnessSelect,
                });
                const witness = deriveAutomationAccountCurrentnessWitness(current);
                if (witness?.mode !== "plain") throw new Error("Expected the plaintext Account witness");
                const unused = async (): Promise<never> => { throw new Error("Unexpected Workflow transport"); };
                const warning = "mcp_webhook_removal_unconfirmed";
                const setup = { kind: "unavailable", code: "mcp_webhook_subscription_forbidden" } as const;
                const actions = createAccountWorkflowTriggerActions({
                    resolveEncryption: async () => ({ kind: "available", witness }),
                    randomBytes: tweetnacl.randomBytes, newId: randomUUID, resolveWorkflow: unused,
                    automations: {
                        list: async ({ cursor } = {}) => {
                            const reply = await app.inject({ method: "GET", url: "/v3/automations", headers: accountHeaders,
                                ...(cursor ? { query: { cursor } } : {}) });
                            expect(reply.statusCode, reply.body).toBe(200);
                            return AutomationDefinitionListResponseSchema.parse(reply.json());
                        },
                        listDetails: unused, create: unused, delete: unused,
                        get: async id => {
                            const reply = await app.inject({ method: "GET", url: `/v3/automations/${id}`, headers: accountHeaders });
                            expect(reply.statusCode, reply.body).toBe(200);
                            return AutomationDefinitionDetailSchema.parse(reply.json());
                        },
                        reconcile: async (id, payload, _previous, beforeWrite) => {
                            await beforeWrite?.();
                            const reply = await app.inject({ method: "PUT", url: `/v3/automations/${id}`, headers: accountHeaders, payload });
                            expect(reply.statusCode, reply.body).toBe(200);
                            const receipt = AutomationDefinitionDetailSchema.parse(reply.json());
                            expect.soft(receipt.managedGithubRepositoryHookRemovalError).toBe(warning);
                            expect.soft(receipt.managedSep3415Webhooks).toEqual([{ triggerId, result: setup }]);
                            return receipt;
                        },
                    },
                });
                const definitions = createWorkflowDefinitionActions({ artifactStore: {
                    read: unused, list: unused, create: unused, update: unused, delete: unused,
                }, encodeListCursor: row => row.artifactId, assertDefinitionWriteAllowed: unused });
                const action = createActionExecutor({ workflowAction: createWorkflowActionExecutor({
                    isWorkflowFeatureEnabled: () => true, definitions, triggers: actions, runs: { execute: unused },
                }) } as ActionExecutorDeps);
                const replacementSource = { ...source, input: { team: "OPS" } };
                const { enabled: _enabled, ...original } = triggers.webhook;
                const committed = await action.execute(WORKFLOW_TRIGGER_UPDATE_ACTION_ID, {
                    automationId, triggerId, expectedRevision: save.json().templateVersion,
                    patch: { enabled: true, trigger: { ...original, sourceConfig: replacementSource,
                        sourceInstanceId: buildSep3415EventSourceInstanceIdV1(replacementSource) } },
                }, { surface: "ui", authority: "present_user",
                    presentUserConfirmation: { actionId: WORKFLOW_TRIGGER_UPDATE_ACTION_ID } });
                expect(subscribeCount).toBe(2);
                const replacement = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
                expect(replacement).toMatchObject({ revision: currentTrigger.revision + 1, webhookEndpointId: expect.any(String) });
                expect(replacement.webhookEndpointId).not.toBe(endpoint.id);
                const retired = await sendSigned(oldCallback.path, oldCallback.secret, event, "after-replacement");
                expect(retired.statusCode, retired.body).toBe(404);
                expect(committed).toMatchObject({ ok: true, result: {
                    triggerId, triggerRevision: replacement.revision, managedSep3415Webhook: setup,
                    postWriteFailure: { ok: false, errorCode: warning },
                } });
                return;
            }
            const deleteTrigger = () => app.inject({
                method: "DELETE", url: `/v3/automations/${automationId}/triggers`, headers: { "x-test-user-id": accountId },
                payload: { triggerId, expectedRevision: save.json().triggers[0].revision },
            });
            if (noExpiry) {
                if (!machine || !subscribePacket) throw new Error("Save did not obtain the finite grant through its Machine");
                const endpoint = { id: subscribePacket.endpointId, accountId };
                const { routingPolicy } = await db.pluginWebhookEndpoint.findFirstOrThrow({ where: endpoint, select: { routingPolicy: true } });
                if (!routingPolicy || typeof routingPolicy !== "object" || Array.isArray(routingPolicy)) {
                    throw new Error("Expected persisted webhook routing policy");
                }
                const grant = routingPolicy.sep3415Subscription;
                if (!grant || typeof grant !== "object" || Array.isArray(grant)) throw new Error("Expected persisted SEP-3415 grant");
                const { expiresAt, ...historicalGrant } = grant;
                expect(expiresAt).toBe(expiry);
                // Older Home writers accepted refreshBefore: null and persisted the grant without expiresAt.
                await db.pluginWebhookEndpoint.update({
                    where: endpoint,
                    data: { routingPolicy: { ...routingPolicy, sep3415Subscription: historicalGrant } },
                });
                const delivery = await sendSigned(callback.path, callback.secret, event, "delivery");
                expect(delivery.statusCode, delivery.body).toBe(202);
                if (outcome === "no-expiry with the Machine offline") {
                    const io = app.machineDaemonPresence;
                    const serverSocket = machine.id && io instanceof SocketServer ? io.sockets.sockets.get(machine.id) : undefined;
                    if (!serverSocket) throw new Error("The Machine socket is absent before disconnect");
                    await new Promise<void>(resolve => {
                        serverSocket.once("disconnect", () => resolve());
                        machine.disconnect();
                    });
                }
                const current = await db.account.findUniqueOrThrow({
                    where: { id: accountId }, select: automationAccountCurrentnessSelect,
                });
                const witness = deriveAutomationAccountCurrentnessWitness(current);
                if (witness?.mode !== "e2ee") throw new Error("Expected the enrolled encrypted Account");
                const unused = async (): Promise<never> => { throw new Error("Unexpected Workflow transport"); };
                const offline = outcome === "no-expiry with the Machine offline";
                const expectedWarning = offline ? "mcp_webhook_removal_unconfirmed" : undefined;
                const automationPath = `/v3/automations/${automationId}`;
                const triggers = createAccountWorkflowTriggerActions({
                    resolveEncryption: async () => ({ kind: "available", witness, material: cryptoMaterial, writePolicy }),
                    randomBytes: tweetnacl.randomBytes, newId: randomUUID, resolveWorkflow: unused,
                    automations: {
                        list: unused, listDetails: unused, create: unused,
                        get: async (id) => {
                            const reply = await app.inject({ method: "GET", url: `/v3/automations/${id}`, headers: accountHeaders });
                            if (reply.statusCode === 404) return null;
                            expect(reply.statusCode, reply.body).toBe(200);
                            return AutomationDefinitionDetailSchema.parse(reply.json());
                        },
                        reconcile: async (id, payload, _previous, beforeWrite) => {
                            await beforeWrite?.();
                            const reply = await app.inject({ method: "PUT", url: `/v3/automations/${id}`, headers: accountHeaders, payload });
                            expect(reply.statusCode, reply.body).toBe(200);
                            const receipt = AutomationDefinitionDetailSchema.parse(reply.json());
                            expect.soft(receipt.managedGithubRepositoryHookRemovalError).toBe(expectedWarning);
                            return receipt;
                        },
                        delete: async (id) => {
                            const reply = await app.inject({ method: "DELETE", url: `/v3/automations/${id}`, headers: accountHeaders });
                            expect(reply.statusCode, reply.body).toBe(200);
                            const receipt = AutomationDeleteResponseSchema.parse(reply.json());
                            expect.soft(receipt.managedGithubRepositoryHookRemovalError).toBe(expectedWarning);
                            return receipt;
                        },
                    },
                });
                const definitions = createWorkflowDefinitionActions({ artifactStore: {
                    read: unused, list: unused, create: unused, update: unused, delete: unused,
                }, encodeListCursor: row => row.artifactId, assertDefinitionWriteAllowed: unused });
                const action = createActionExecutor({ workflowAction: createWorkflowActionExecutor({
                    isWorkflowFeatureEnabled: () => true, definitions, triggers, runs: { execute: unused },
                }) } as ActionExecutorDeps);
                const wholeSet = offline;
                const removed = await action.execute(WORKFLOW_TRIGGER_REMOVE_ACTION_ID, {
                    automationId, ...(wholeSet ? {} : { triggerId }),
                }, { surface: "ui", authority: "present_user",
                    presentUserConfirmation: { actionId: WORKFLOW_TRIGGER_REMOVE_ACTION_ID } });
                if (fixtureFailure) throw fixtureFailure;
                const readback = await app.inject({ method: "GET", url: automationPath, headers: accountHeaders });
                if (wholeSet) {
                    expect(readback.statusCode, readback.body).toBe(404);
                    expect(removed).toMatchObject({ ok: true, result: {
                        automationId, deleted: true, removedRevision: save.json().templateVersion,
                    } });
                } else {
                    expect(readback.statusCode, readback.body).toBe(200);
                    expect(AutomationDefinitionDetailSchema.parse(readback.json()).triggers).toEqual([]);
                    expect(removed).toMatchObject({ ok: true, result: { set: { automationId, triggers: [] } } });
                }
                const retired = await sendSigned(callback.path, callback.secret, event, "after-delete");
                expect(retired.statusCode, retired.body).toBe(404);
                if (offline) {
                    expect(cleanupPackets).toEqual([]);
                    expect(removed).toMatchObject({ ok: true, result: {
                        postWriteFailure: { ok: false, errorCode: expectedWarning },
                    } });
                } else {
                    expect(cleanupPackets).toMatchObject([{
                        method: cleanupMethod,
                        params: {
                            kind: "unsubscribeSep3415", publicUrl: callback.url, endpointId: endpoint.id,
                            binding: { triggerId }, storedDefinitionEnvelope: { t: "encrypted" },
                        },
                    }]);
                    expect(removed).toMatchObject({ ok: true });
                    expect(removed).not.toHaveProperty("result.postWriteFailure");
                }
                await expect(endpointActions.ensure({ ...ensureRequest, input: { ...ensureRequest.input,
                    sourceInstanceId: buildSep3415EventSourceInstanceIdV1({ ...source, input: { team: "OPS" } }),
                } })).rejects.toMatchObject({ code: "idempotency_conflict" });
                const upgradedVersion = "1.1.0";
                await db.$transaction([
                    db.accountPluginIntent.updateMany({ where: { accountId, pluginId }, data: { desiredVersion: upgradedVersion } }),
                    db.accountPluginRelease.updateMany({ where: { accountId, pluginId }, data: {
                        version: upgradedVersion, normalizedManifest: { ...manifest, version: upgradedVersion },
                    } }),
                    db.pluginMachineMaterialization.updateMany({ where: { accountId, pluginId }, data: { version: upgradedVersion } }),
                ]);
                const replacement = await endpointActions.ensure(ensureRequest);
                expect(replacement.readiness).toBe("providerConfirmationRequired");
                expect(replacement.webhookEndpointId).not.toBe(endpoint.id);
                expect(replacement.publicUrl).not.toBe(callback.url);
                const rejoined = await endpointActions.ensure(ensureRequest);
                expect(rejoined.webhookEndpointId).toBe(replacement.webhookEndpointId);
                expect((await sendSigned(callback.path, callback.secret, event, "after-replacement")).statusCode).toBe(404);
                return;
            }
            await db.machine.update({ where: { accountId_id: { accountId, id: MACHINE_ID } }, data: { active: false } });
            expect(await db.machine.count({ where: { accountId, active: true } })).toBe(0);
            const tampered = await sendSigned(callback.path, `whsec_${Buffer.alloc(32).toString("base64")}`, event, "tampered");
            expect(tampered.statusCode).toBe(401);
            expect(await db.pluginWebhookDelivery.count({ where: { accountId } })).toBe(0);
            const persisted = () => db.pluginWebhookEndpoint.findFirstOrThrow({ where: { accountId } });
            const delivery = await sendSigned(callback.path, callback.secret, event, "delivery");
            expect(delivery.statusCode, delivery.body).toBe(202);
            const settledPolicy = (await persisted()).routingPolicy;
            const replayEvent = mode === "e2ee" ? { ...event, cursor: "replayed-watermark" } : event;
            const replay = await sendSigned(callback.path, callback.secret, replayEvent, "same-event-new-delivery");
            expect(replay.statusCode, replay.body).toBe(202);
            const runs = await db.automationRun.findMany({ where: { automationId }, select: { triggerEvidenceEnvelope: true } });
            if (mode === "e2ee") {
                expect(runs).toHaveLength(0);
                const deliveries = await db.pluginWebhookDelivery.findMany({ where: { accountId } });
                expect(deliveries).toHaveLength(1);
                expect(deliveries[0]).toMatchObject({ state: "queued", payloadKind: "encrypted" });
                expect((await persisted()).routingPolicy).toEqual(settledPolicy);

                const target = { accountId, machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID };
                await db.pluginMachineMaterialization.updateMany({ where: target, data: { enabled: false } });
                try {
                    const refused = await sendSigned(callback.path, callback.secret, {
                        ...event, eventId: "evt-target-unavailable", cursor: "unsettled-watermark",
                    }, "target-unavailable");
                    expect(refused.statusCode, refused.body).toBe(503);
                    expect(await db.pluginWebhookDelivery.count({ where: { accountId } })).toBe(1);
                    expect((await persisted()).routingPolicy).toEqual(settledPolicy);
                } finally {
                    await db.pluginMachineMaterialization.updateMany({ where: target, data: { enabled: true } });
                }
                expect(settledPolicy).toHaveProperty("sep3415ReplayCursor", event.cursor);
                await db.machine.update({ where: { accountId_id: { accountId, id: MACHINE_ID } }, data: { active: true } });
                const claim = await claimPluginWebhookDeliveryV1({ accountId,
                    machine: { machineId: MACHINE_ID, machineInstallationId: MACHINE_INSTALLATION_ID } });
                expect(claim).toMatchObject({ kind: "delivery", deliveryId: deliveries[0]!.id,
                    endpoint: { handlerActionLocalId: SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1, sourceInstanceId } });
                if (claim.kind !== "delivery" || claim.envelope.t !== "encrypted") throw new Error("Expected a sealed legacy Account claim");
                const opened = openBoxBundle({ bundle: decodeBase64(claim.envelope.c), recipientSecretKeyOrSeed: contentKeys.secretKey });
                if (!opened) throw new Error("The enrolled Machine could not open the signed delivery");
                const content = PluginWebhookDeliveryContentV1Schema.parse(JSON.parse(new TextDecoder().decode(opened)));
                expect(JSON.parse(new TextDecoder().decode(decodeBase64(content.rawBodyBase64)))).toEqual(event);
            } else {
                expect(runs).toHaveLength(1);
                expect(JSON.parse(runs[0]!.triggerEvidenceEnvelope!).v.payload).toMatchObject({ sourceIdentity, eventId: event.eventId });
            }

            const loadOwnTriggers = async () => {
                const response = await app.inject({ method: "GET", url: "/v3/automations", headers: { "x-test-user-id": accountId } });
                expect(response.statusCode, response.body).toBe(200);
                return response.json().automations.find((row: { id: string }) => row.id === automationId)?.triggers;
            };
            expect(await loadOwnTriggers()).toEqual([expect.not.objectContaining({ webhookRenewalWarning: expect.anything() })]);
            const renewOnHome = vi.fn(async () => ({}));
            await expect(sweepSep3415WebhookSubscriptionRenewalsV1({ batchSize: 10, now: new Date(), renewSubscription: renewOnHome })).resolves.toMatchObject({ warned: 1, renewed: 0 });
            expect(renewOnHome).not.toHaveBeenCalled();
            expect((await persisted()).routingPolicy).toMatchObject({
                sep3415Subscription: { expiresAt: expiry, warningCode: "mcp_webhook_subscription_expiring_machine_required" },
            });
            if (mode === "e2ee") {
                for (const key of ["serverId", "eventName", "inputArgs", "mcpEndpointUrl"]) {
                    expect((await persisted()).routingPolicy).not.toHaveProperty(`sep3415Subscription.${key}`);
                }
            }
            expect(await loadOwnTriggers()).toEqual([expect.objectContaining({
                id: triggerId, webhookRenewalWarning: "mcp_webhook_subscription_expiring_machine_required",
                webhookSubscriptionExpiresAt: Date.parse(expiry),
                observation: expect.objectContaining({ endpointMaterializationRef: expect.objectContaining({ machineId: MACHINE_ID }) }),
            })]);
            const firstRenewedExpiry = new Date(Date.now() + 120_000).toISOString();
            const refreshedExpiry = new Date(Date.now() + 3_600_000).toISOString();
            const installationKeys = installationKeyPairFixture();
            await db.machine.update({ where: { id: MACHINE_ID }, data: {
                installationMlDsa65PublicKey: new Uint8Array(installationKeys.publicKey),
            } });
            const socketApp = createAuthenticatedTestApp({ authentication: "real" });
            const presence = startTeamCredentialActionSocketPresence(socketApp);
            const method = `${MACHINE_ID}:${MANAGED_PLUGIN_WEBHOOK_DAEMON_RPC_METHOD_V1}`;
            const renewedOperations: SocketRpcRequestPayload[] = [];
            try {
                const baseUrl = await socketApp.listen({ host: "127.0.0.1", port: 0 });
                const identity = { baseUrl, accountId, machineId: MACHINE_ID,
                    installationId: MACHINE_INSTALLATION_ID, keys: installationKeys };
                await expect(presence.connect({ ...identity, installationId: "replacement-installation" })).rejects.toMatchObject({
                    data: { statusCode: 410, error: "machine_revoked" },
                });
                expect((await persisted()).routingPolicy).toHaveProperty("sep3415Subscription.expiresAt", expiry);
                const connect = async (renewedExpiry: string, truncated = false) => {
                    const client = await presence.connect(identity);
                    client.on(SOCKET_RPC_EVENTS.REQUEST, (packet: SocketRpcRequestPayload, acknowledge: (result: unknown) => void) => {
                        renewedOperations.push(packet);
                        acknowledge({ kind: "subscribedSep3415", subscription: {
                            id: "sep3415-subscription", refreshBefore: renewedExpiry, truncated,
                        }, requiresMachineOnlySecret: true });
                    });
                    await new Promise<void>(resolve => {
                        client.once(SOCKET_RPC_EVENTS.REGISTERED, () => resolve());
                        client.emit(SOCKET_RPC_EVENTS.REGISTER, { method });
                    });
                    await vi.waitFor(async () => expect((await persisted()).routingPolicy)
                        .toHaveProperty("sep3415Subscription.expiresAt", renewedExpiry));
                    return client;
                };
                const connected = await connect(firstRenewedExpiry, true);
                expect(await loadOwnTriggers()).toEqual([expect.objectContaining({
                    id: triggerId, webhookDeliveryAttention: "historyGap",
                })]);
                expect(renewedOperations).toEqual([expect.objectContaining({
                    method, params: expect.objectContaining({ kind: "subscribeSep3415",
                        endpointId: (await persisted()).id, publicUrl: callback.url, signingSecret: callback.secret,
                        materializationId: MATERIALIZATION_ID }),
                })]);
                expect((await persisted()).routingPolicy).not.toHaveProperty("sep3415Subscription.warningCode");
                connected.disconnect();
                const reconnected = await connect(refreshedExpiry);
                expect(renewedOperations).toHaveLength(2);
                expect((await persisted()).routingPolicy).not.toHaveProperty("sep3415Subscription.warningCode");
                expect(await loadOwnTriggers()).toEqual([expect.objectContaining({
                    id: triggerId, webhookDeliveryAttention: "historyGap",
                })]);
                expect((await loadOwnTriggers())?.[0]).not.toHaveProperty("webhookRenewalWarning");
                expect((await loadOwnTriggers())?.[0]).not.toHaveProperty("webhookSubscriptionExpiresAt");
                // A fresh subscription stays settled when the same live socket repeats its offer.
                await new Promise<void>(resolve => {
                    reconnected.once(SOCKET_RPC_EVENTS.REGISTERED, () => resolve());
                    reconnected.emit(SOCKET_RPC_EVENTS.REGISTER, { method });
                });
                expect((await persisted()).routingPolicy).toHaveProperty("sep3415Subscription.expiresAt", refreshedExpiry);
                expect(renewedOperations).toHaveLength(2);
            } finally {
                installationKeys.secretKey.fill(0);
                await presence.close();
                await socketApp.close();
            }

            const deleted = await deleteTrigger();
            expect(deleted.statusCode, deleted.body).toBe(200);
            expect(deleted.json()).not.toHaveProperty("managedGithubRepositoryHookRemovalError");
            const afterDelete = await sendSigned(callback.path, callback.secret, { ...event, eventId: "evt-deleted" }, "after-delete");
            expect(afterDelete.statusCode).toBe(404);
            const challengeAfterDelete = await sendSigned(callback.path, callback.secret, { type: "verification", challenge: "retired" }, "after-delete-challenge");
            expect(challengeAfterDelete.statusCode).toBe(404);
            expect(await db.automationRun.count({ where: { automationId } })).toBe(mode === "plain" ? 1 : 0);
        } finally {
            cleanupInstallationKeys?.secretKey.fill(0);
            contentKeys.secretKey.fill(0);
            await cleanupPresence?.close();
            await app.close();
        }
    });

    it.each([
        { flavor: "full", migrated: false },
        { flavor: "light", migrated: false },
        { flavor: "light", migrated: true },
    ])("admits and routes a signed GitHub delivery on $flavor without Redis (migrated $migrated)", async ({ flavor, migrated }) => {
        const accountId = await seedAccount();

        if (migrated) {
            const pluginId = MANIFEST.pluginId;
            const declaration = createReleaseLessDeclarationV1(PluginManifestV2Schema.parse(MANIFEST.normalizedManifest));
            const { manifests, ...references } = compactReleaseLessDeclarations({
                schemaVersion: 2, legacyDeclaration: declaration,
                machines: [MACHINE_ID, "another-machine"].map(machineId =>
                    ({ machineId, machineInstallationId: MACHINE_INSTALLATION_ID, declaration })),
            }, pluginId);
            // Old V4 writes retained the complete body in the usage row. Seed the
            // old on-disk representation and run the real migration SQL.
            await db.accountPluginIntent.updateMany({ where: { accountId, pluginId },
                data: { desiredVersion: null, releaseLessDeclaration: { ...references, schemaVersion: 4 } } });
            await db.accountPluginRelease.deleteMany({ where: { accountId, pluginId } });
            await db.pluginMachineMaterialization.updateMany({ where: { accountId, pluginId }, data: {
                sourceClass: "bundledFirstParty", portableRelease: false, archiveDigestSha256: null,
            } });
            await db.accountPluginDeclarationBody.create({ data: {
                accountId, pluginId, declarationDigest: declaration.manifestDigestSha256,
                manifest: JSON.parse(JSON.stringify(manifests[declaration.manifestDigestSha256]!)),
            } });
            const migration = await readFile(new URL("../../../../prisma/sqlite/migrations/20261229030000_share_reserved_plugin_declaration_bodies/migration.sql", import.meta.url), "utf8");
            await db.$transaction(async tx => {
                for (const statement of splitMigrationStatements(migration)) await tx.$executeRawUnsafe(statement);
            });
            for (const machineId of [MACHINE_ID, "another-machine"]) {
                const current = await inTx(tx => resolveCurrentPluginDeclarationTx({
                    tx, accountId, pluginId, machineId, machineInstallationId: MACHINE_INSTALLATION_ID, version: MANIFEST.version,
                }));
                expect(current).toMatchObject({ declarationDigestSha256: declaration.manifestDigestSha256,
                    manifest: declaration.manifest });
            }
        }

        const ensured = await ensureGithubEndpoint(accountId, "ensure-github-account-endpoint-1");
        expect(ensured.readiness).toBe("providerConfirmationRequired");
        expect(ensured.publicUrl.startsWith(`${PUBLIC_SERVER_URL}/v1/plugins/webhooks/wh_route_`)).toBe(true);
        const secret = ensured.oneTimeGeneratedSecret;
        expect(typeof secret).toBe("string");

        const app = createAuthenticatedTestApp();
        registerPluginWebhookIngressRoute(app, {
            env: {
                HAPPIER_FEATURE_PLUGINS__ENABLED: "1",
                HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
                HAPPIER_SERVER_FLAVOR: flavor,
            },
        });
        try {
            const post = (signatureSecret: string) => app.inject({
                method: "POST",
                url: new URL(ensured.publicUrl).pathname,
                payload: PUSH_BODY,
                headers: githubHeaders(signatureSecret, "delivery-github-1"),
            });
            const accepted = await post(secret!);
            expect(accepted.statusCode).toBe(202);
            expect(accepted.body).toBe("");
            expect((await post(`${secret!}-tampered`)).statusCode).toBe(401);
            expect(await db.pluginWebhookDelivery.count()).toBe(1);
            expect((await post(secret!)).statusCode).toBe(202);
        } finally {
            await app.close();
        }

        // The admitted delivery is bound to the endpoint whose handler Action is
        // the GitHub plugin's own webhook handler — the Action the daemon invokes
        // to admit the Automation Event.
        const endpoint = await db.pluginWebhookEndpoint.findFirstOrThrow({
            where: { accountId },
            select: {
                id: true,
                routingKind: true,
                handlerActionId: true,
                pluginId: true,
                sourceInstanceId: true,
                deliveries: { select: { state: true } },
            },
        });
        expect(endpoint).toMatchObject({
            routingKind: "accountEndpoint",
            pluginId: MANIFEST.pluginId,
            handlerActionId: MANIFEST.handlerActionLocalId,
            sourceInstanceId: ROUTING_SOURCE_INSTANCE_ID,
        });
        expect(endpoint.deliveries).toHaveLength(1);
    });

    it('durably admits a signed webhook sealed to the current Account recipient', async () => {
        const rotated = await createRotatedE2eeAccount({ seed: 56 });
        const accountId = rotated.accountId;
        try {
            await seedAccount(MANIFEST.normalizedManifest, MACHINE_ID, accountId);
            const ensured = await ensureGithubEndpoint(accountId, 's4-source-webhook');
            const secret = ensured.oneTimeGeneratedSecret;
            if (!secret) throw new Error('Expected the disposable source endpoint credential');
            const app = createAuthenticatedTestApp({ authentication: 'real' });
            registerPluginWebhookIngressRoute(app, { env: {
                HAPPIER_FEATURE_PLUGINS__ENABLED: '1', HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1',
                HAPPIER_SERVER_FLAVOR: 'light',
            } });
            try {
                const response = await app.inject({ method: 'POST', url: new URL(ensured.publicUrl).pathname,
                    payload: PUSH_BODY, headers: githubHeaders(secret, 'delivery-s4-current') });
                expect(response.statusCode, response.body).toBe(202);
                const delivery = await db.pluginWebhookDelivery.findFirstOrThrow({ where: { accountId } });
                expect(delivery).toMatchObject({ state: 'queued', payloadKind: 'encrypted' });
                const envelope = StoredPluginWebhookDeliveryContentV1Schema.parse(delivery.payload);
                if (envelope.t !== 'encrypted-other') throw new Error(`Unexpected webhook envelope ${envelope.t}`);
                const sealed = decodeBase64(envelope.c);
                expect(openBoxBundle({ bundle: sealed, recipientSecretKeyOrSeed: rotated.retiredContent.secretKey })).toBeNull();
                const opened = openXWingBoxV1({ envelope: sealed, recipient: rotated.currentRecipient, purpose: 'webhook-delivery',
                    context: new Uint8Array(0), kem: await loadXWingDraft11() });
                if (!opened) throw new Error('Current Account could not open the Home delivery');
                const content = PluginWebhookDeliveryContentV1Schema.parse(JSON.parse(new TextDecoder().decode(opened)));
                expect(Buffer.from(decodeBase64(content.rawBodyBase64))).toEqual(PUSH_BODY);
            } finally { await app.close(); }
        } finally {
            rotated.currentRecipient.secretKey.fill(0);
            rotated.rotatedRoot.fill(0);
            rotated.retiredContent.secretKey.fill(0);
        }
    });

    it("rate-limits bogus webhook URLs by client IP while another client durably delivers a signed webhook", async () => {
        const accountId = await seedAccount();
        const endpoint = await ensureGithubEndpoint(accountId, "ensure-github-throttling-test");
        const secret = endpoint.oneTimeGeneratedSecret;
        if (!secret) throw new Error("Expected a signing secret");
        const deliveryUrl = new URL(endpoint.publicUrl).pathname;
        const proxyAddress = "10.0.0.3";
        const sourceA = "192.0.2.1";
        const sourceB = "192.0.2.2";
        const sourceC = "192.0.2.3";
        const env = {
            HAPPIER_FEATURE_PLUGINS__ENABLED: "1",
            HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
            HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ROUTE_RATE_PER_MINUTE: "1",
            HAPPIER_SERVER_TRUST_PROXY: proxyAddress,
            SERVER_ROLE: "api",
        };
        const { redisUrl, redisMemory } = await resolveRedisAdapterValidationRedisUrl({ env: {} });
        const redis = new Redis(redisUrl);
        const app = createAuthenticatedTestApp({ trustProxy: resolveApiTrustProxy(env) });
        try {
            registerPluginWebhookIngressRoute(app, {
                env,
                distributedAdmission: createPluginWebhookRedisAdmissionV1(redis),
            });
            const post = (url: string, remoteAddress: string, forwardedFor: string, signingSecret: string) => app.inject({
                method: "POST",
                url,
                remoteAddress,
                payload: PUSH_BODY,
                headers: {
                    ...githubHeaders(signingSecret, "delivery-github-throttling-test"),
                    "x-forwarded-for": forwardedFor,
                },
            });

            await expect(post("/v1/plugins/webhooks/opaque-bogus-one", proxyAddress, sourceA, "wrong-secret"))
                .resolves.toMatchObject({ statusCode: 404 });
            // A direct peer cannot evade its budget by claiming a different forwarded address.
            await expect(post("/v1/plugins/webhooks/opaque-bogus-two", sourceA, sourceB, "wrong-secret"))
                .resolves.toMatchObject({ statusCode: 429 });
            await expect(post(deliveryUrl, proxyAddress, sourceB, secret))
                .resolves.toMatchObject({ statusCode: 202, body: "" });
            // The opaque URL does not grant a sender control of other senders' pre-verification budget.
            await expect(post(deliveryUrl, proxyAddress, sourceC, "wrong-secret"))
                .resolves.toMatchObject({ statusCode: 401 });
            expect(await db.pluginWebhookDelivery.count({ where: { accountId } })).toBe(1);
        } finally {
            try {
                await app.close();
            } finally {
                redis.disconnect();
                await redisMemory?.stop();
            }
        }
    });

    it("keeps a saved deployment push on polling until GitHub accepts the hook and delivers a signed event", async () => {
        const accountId = await seedAccount();
        const repositoryId = ROUTING_SOURCE_INSTANCE_ID.split(":").at(-1)!;
        const automationId = "managed-push";
        const triggerId = AutomationTriggerIdSchema.parse("managed-push-trigger");
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
        const eventRef = { pluginId: MANIFEST.pluginId, localId: GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 };
        const credentialRef = { service: GITHUB_CONNECTED_ACCOUNT_SERVICE, accountId: "fixture-github" };
        const repository = { id: Number(repositoryId), name: "example", full_name: "fixture/example", owner: { login: "fixture" } };
        const sourceConfig = { v: 1, repository: createGithubRepositorySourceConfig(repository), credentialRef };
        const definitionEnvelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: "plain",
            binding: { v: 1, automationId, triggerId, triggerRevision: 0, triggerKind: "pluginEvent", eventRef, sourceSelectorId },
            definition: { v: 1, sourceInstanceId: ROUTING_SOURCE_INSTANCE_ID, sourceConfig,
                displayLabel: repository.full_name, filter: null, maximumObservationAgeMs: null },
        });
        await db.automation.create({ data: {
            id: automationId, accountId, name: "Deploy on push", enabled: true, templateCiphertext: "{}",
            triggers: { create: { id: triggerId, kind: "pluginEvent", enabled: true, revision: 0,
                eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId, sourceSelectorId, sourceContractVersion: 1,
                observationTransport: "checkpointedPull", watcherMachineId: MACHINE_ID, watcherPluginId: MANIFEST.pluginId,
                watcherMachineInstallationId: MACHINE_INSTALLATION_ID, watcherMaterializationId: MATERIALIZATION_ID,
                definitionEnvelope: JSON.stringify(definitionEnvelope) } },
        } });

        const hookId = "123";
        let createdHookId = hookId;
        let providerAllowsWrite = false;
        let registration: { url: string; secret: string } | undefined;
        const writes: string[] = [];
        const http = createPluginHttpFixture({ async request(request) {
            const path = new URL(request.url).pathname;
            if (request.method === "POST") {
                expect(path).toBe("/repos/fixture/example/hooks");
                writes.push(request.method);
                if (!providerAllowsWrite) return { status: 403, headers: {}, body: new TextEncoder().encode("{}") };
                const body = JSON.parse(new TextDecoder().decode(request.body));
                expect(body).toMatchObject({ active: true, events: ["push"], config: { content_type: "json", insecure_ssl: "0" } });
                registration = { url: body.config.url, secret: body.config.secret };
                return { status: 201, headers: {}, body: new TextEncoder().encode(JSON.stringify({ id: Number(createdHookId) })) };
            }
            if (request.method === "PATCH") {
                expect(path).toBe(`/repos/fixture/example/hooks/${hookId}`);
                const body = JSON.parse(new TextDecoder().decode(request.body));
                if ('add_events' in body) {
                    expect(body).toEqual({ add_events: ['pull_request'] });
                    writes.push('PATCH add');
                    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ id: Number(hookId), events: ['push', 'pull_request'] })) };
                }
                expect(body).toEqual({ remove_events: ['pull_request'] });
                writes.push('PATCH remove');
                return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ id: Number(hookId), events: ['push'] })) };
            }
            if (request.method === "DELETE") {
                expect(path).toBe(`/repos/fixture/example/hooks/${hookId}`);
                writes.push(request.method);
                return { status: 204, headers: {}, body: new Uint8Array() };
            }
            expect(path).toBe(`/repositories/${repositoryId}`);
            return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(repository)) };
        } });
        const materialize = async () => ({ kind: "httpHeaders" as const, headers: { Authorization: "Bearer fixture" } });
        const forward: ForwardManagedPluginWebhookOperation = async ({ target, operation }) => {
            expect(target).toEqual({ accountId, machineId: MACHINE_ID, installationId: MACHINE_INSTALLATION_ID });
            const source = readGithubManagedRepositoryHookSource(ROUTING_SOURCE_INSTANCE_ID, sourceConfig);
            if (!source) throw new Error("Expected a bound GitHub repository source");
            return writeGithubManagedRepositoryWebhook({
                plugin: { id: MANIFEST.pluginId, version: MANIFEST.version }, invokedAtMs: Date.now(),
                requestId: operation.operationId, signal: new AbortController().signal,
                services: { http, connectedAccounts: { getBinding: async () => null, materialize, materializeListedAccount: materialize } },
            }, operation.kind === "register"
                ? { kind: "register", ...source, publicUrl: operation.publicUrl, signingSecret: operation.signingSecret }
                : { kind: operation.kind, ...source, hookId: operation.hookId });
        };
        const setup = { accountId, automationId, triggerId, triggerRevision: 0, repositoryId, publicBaseUrl: PUBLIC_SERVER_URL, forward };
        const readTrigger = () => db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
        await expect(registerManagedPluginWebhookForEndpoint({ ...setup, triggerRevision: 1 }))
            .resolves.toEqual({ kind: "polling", code: "endpoint_unavailable" });
        expect(writes).toEqual([]);
        await expect(registerManagedPluginWebhookForEndpoint(setup)).resolves.toEqual({
            kind: "polling", code: CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialScopeMissing,
        });
        const trigger = await readTrigger();
        expect(trigger).toMatchObject({ observationTransport: "checkpointedPull", webhookEndpointId: expect.any(String) });

        providerAllowsWrite = true;
        await expect(registerManagedPluginWebhookForEndpoint(setup)).resolves.toEqual({ kind: "pendingVerification" });
        expect(await readTrigger()).toMatchObject({ observationTransport: "checkpointedPull" });
        if (!registration) throw new Error("GitHub did not receive hook registration");
        const rawBody = Buffer.from(JSON.stringify({ ref: "refs/heads/main", repository }));
        await expect(ingestPluginWebhookV1({
            opaqueRouteId: readOpaqueRouteId(registration.url), rawBody,
            headers: { "x-github-event": "push", "x-github-delivery": "managed-push-proof", "x-github-hook-id": hookId,
                "x-hub-signature-256": `sha256=${createHmac("sha256", registration.secret).update(rawBody).digest("hex")}` },
        })).resolves.toMatchObject({ kind: "accepted" });
        const promoted = await readTrigger();
        expect(promoted).toMatchObject({ observationTransport: "durablePush", webhookEndpointId: trigger.webhookEndpointId });
        // The same retained hook serves push and the admitted Preview. Other
        // Account ids and ordinary PR-event Automations cannot change it.
        const previewId = 'preview-workflow';
        const previewTrigger = AutomationTriggerIdSchema.parse('preview-trigger');
        const secondPushId = 'second-push-workflow';
        const secondPushTrigger = AutomationTriggerIdSchema.parse('second-push-trigger');
        const seedPollingConsumer = async (id: string, consumerTriggerId: typeof triggerId, localId: string) => {
            const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
            const consumerEventRef = { ...eventRef, localId };
            const envelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: 'plain',
                binding: { v: 1, automationId: id, triggerId: consumerTriggerId, triggerRevision: 0, triggerKind: 'pluginEvent',
                    eventRef: consumerEventRef, sourceSelectorId },
                definition: { v: 1, sourceInstanceId: ROUTING_SOURCE_INSTANCE_ID, sourceConfig, displayLabel: repository.full_name,
                    filter: null, maximumObservationAgeMs: null },
            });
            await db.automation.create({ data: {
                id, accountId, name: id, enabled: true, templateCiphertext: '{}',
                triggers: { create: { id: consumerTriggerId, kind: 'pluginEvent', enabled: true, revision: 0,
                    sourceSelectorId, sourceContractVersion: 1, eventPluginId: consumerEventRef.pluginId,
                    eventLocalId: localId, observationTransport: 'checkpointedPull',
                    watcherMachineId: MACHINE_ID, watcherMachineInstallationId: MACHINE_INSTALLATION_ID,
                    watcherMaterializationId: MATERIALIZATION_ID, watcherPluginId: MANIFEST.pluginId,
                    definitionEnvelope: JSON.stringify(envelope) } },
            } });
        };
        await seedPollingConsumer(secondPushId, secondPushTrigger, eventRef.localId);
        await seedPollingConsumer(previewId, previewTrigger, PREVIEW_LIFECYCLE_EVENT);
        const previewSetup = { ...setup, automationId: previewId, triggerId: previewTrigger };
        await expect(registerManagedPluginWebhookForEndpoint(previewSetup)).resolves.toMatchObject({ kind: 'polling' });
        await db.automation.update({ where: { id: previewId }, data: { deploymentPreviewRole: 'preview_admission' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        await expect(registerManagedPluginWebhookForEndpoint({ ...previewSetup, accountId: stranger.id }))
            .resolves.toMatchObject({ kind: 'polling' });
        await expect(registerManagedPluginWebhookForEndpoint(setup)).resolves.toEqual({ kind: 'webhook' });
        expect(writes).toEqual(['POST', 'POST']);
        for (const [id, consumerTriggerId] of [[secondPushId, secondPushTrigger], [previewId, previewTrigger]] as const) {
            const saved = await getAutomation({ accountId, automationId: id });
            if (!saved) throw new Error('Expected the just-saved Automation');
            expect(saved.triggers[0]?.observationTransport).toBe('checkpointedPull');
            const settled = await settleManagedWebhookSaves({
                request: {}, publicBaseUrl: PUBLIC_SERVER_URL, accountId, accountMode: 'plain',
                automation: saved, mutations: [{ triggerId: consumerTriggerId, managedGithubRepositoryId: repositoryId }], forward,
            });
            expect(settled.webhookSaves).toEqual({ managedGithubRepositoryHooks: [{ triggerId: consumerTriggerId, result: { kind: 'webhook' } }] });
            const committed = await getAutomation({ accountId, automationId: id });
            const committedTrigger = committed?.triggers[0];
            const responseTrigger = settled.automation.triggers[0];
            if (!committedTrigger || !responseTrigger) throw new Error('Expected the saved trigger');
            const project = (item: typeof responseTrigger) => toAutomationTriggerSummaryProjection(item, new Map(), new Map());
            const expected = project(committedTrigger);
            expect(expected).toMatchObject({ observation: { kind: 'durablePush', webhookEndpointId: trigger.webhookEndpointId,
                observationStartsAt: expect.any(Number) } });
            expect.soft(project(responseTrigger)).toEqual(expected);
        }
        await db.automationTrigger.delete({ where: { id: secondPushTrigger } });
        const previewConsumer = await db.automationTrigger.delete({ where: { id: previewTrigger } });
        await expect(removeUnusedManagedRepositoryWebhook({ accountId, consumer: previewConsumer, forward }))
            .resolves.toEqual({ kind: 'retained' });
        expect(writes).toEqual(['POST', 'POST', 'PATCH add', 'PATCH remove']);
        await db.automationTrigger.delete({ where: { id: triggerId } });
        // While GitHub still deletes the hook, another Workflow is saved for the same repository.
        const lateId = 'late-push-workflow';
        const lateTriggerId = AutomationTriggerIdSchema.parse('late-push-trigger');
        await seedPollingConsumer(lateId, lateTriggerId, eventRef.localId);
        createdHookId = "124";
        await expect(removeUnusedManagedRepositoryWebhook({ accountId, consumer: promoted, forward: async (request) => {
            await registerManagedPluginWebhookForEndpoint({ ...setup, automationId: lateId, triggerId: lateTriggerId });
            return await forward(request);
        } })).resolves.toEqual({ kind: "removed" });
        const lateTrigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: lateTriggerId } });
        expect(lateTrigger).toMatchObject({ observationTransport: "checkpointedPull", watcherMachineId: MACHINE_ID });
        expect(await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: lateTrigger.webhookEndpointId! } }))
            .toMatchObject({ enabled: true, revokedAt: null, providerRepositoryHookId: "124" });
        expect(writes).toEqual(["POST", "POST", "PATCH add", "PATCH remove", "POST", "DELETE"]);
        await expect(ingestPluginWebhookV1({
            opaqueRouteId: readOpaqueRouteId(registration.url), rawBody,
            headers: { "x-github-event": "push", "x-github-delivery": "late-push-proof", "x-github-hook-id": "124",
                "x-hub-signature-256": `sha256=${createHmac("sha256", registration.secret).update(rawBody).digest("hex")}` },
        })).resolves.toMatchObject({ kind: "accepted" });
        expect(await db.automationTrigger.findUniqueOrThrow({ where: { id: lateTriggerId } }))
            .toMatchObject({ observationTransport: "durablePush" });
    });

    it("refuses to report webhook for un-registered manual durablePush endpoints and reports pendingVerification for unconfirmed managed endpoints", async () => {
        const accountId = await seedAccount();
        const repositoryId = ROUTING_SOURCE_INSTANCE_ID.split(":").at(-1)!;
        const eventRef = { pluginId: MANIFEST.pluginId, localId: GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 };
        const forward: ForwardManagedPluginWebhookOperation = async () => {
            throw new Error("forward should not be called for existing durablePush triggers");
        };

        // 1. Manual un-registered durablePush endpoint (non-managed key, no provider hook id)
        const manualEndpoint = await ensureGithubEndpoint(accountId, "manual-github-webhook-endpoint");
        const manualAutomationId = "manual-durable-push";
        const manualTriggerId = AutomationTriggerIdSchema.parse("manual-durable-push-trigger");
        await db.automation.create({
            data: {
                id: manualAutomationId,
                accountId,
                name: "Manual push",
                enabled: true,
                templateCiphertext: "{}",
                triggers: {
                    create: {
                        id: manualTriggerId,
                        kind: "pluginEvent",
                        enabled: true,
                        revision: 0,
                        eventPluginId: eventRef.pluginId,
                        eventLocalId: eventRef.localId,
                        sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(randomUUID()),
                        sourceContractVersion: 1,
                        observationTransport: "durablePush",
                        webhookEndpointId: manualEndpoint.webhookEndpointId,
                        observationStartsAt: new Date(),
                        definitionEnvelope: "{}",
                    },
                },
            },
        });
        await expect(registerManagedPluginWebhookForEndpoint({
            accountId,
            automationId: manualAutomationId,
            triggerId: manualTriggerId,
            triggerRevision: 0,
            repositoryId,
            publicBaseUrl: PUBLIC_SERVER_URL,
            forward,
        })).resolves.toEqual({ kind: "polling", code: "endpoint_unavailable" });

        // Clean up the manual endpoint so we can register a managed endpoint for the same sourceInstanceId
        await db.automationTrigger.delete({ where: { id: manualTriggerId } });
        await db.pluginWebhookEndpoint.delete({ where: { id: manualEndpoint.webhookEndpointId } });

        // 2. Managed endpoint with providerRepositoryHookId but providerConfirmedAt === null
        const managedEndpoint = await ensureGithubEndpoint(accountId, "managed-endpoint-fixture");
        await db.pluginWebhookEndpoint.update({
            where: { id: managedEndpoint.webhookEndpointId },
            data: {
                ensureIdempotencyKey: `managed-github-repository:${repositoryId}`,
                providerRepositoryHookId: "hook-999",
                providerConfirmedAt: null,
            },
        });
        const pendingAutomationId = "pending-managed-push";
        const pendingTriggerId = AutomationTriggerIdSchema.parse("pending-managed-push-trigger");
        await db.automation.create({
            data: {
                id: pendingAutomationId,
                accountId,
                name: "Pending managed push",
                enabled: true,
                templateCiphertext: "{}",
                triggers: {
                    create: {
                        id: pendingTriggerId,
                        kind: "pluginEvent",
                        enabled: true,
                        revision: 0,
                        eventPluginId: eventRef.pluginId,
                        eventLocalId: eventRef.localId,
                        sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(randomUUID()),
                        sourceContractVersion: 1,
                        observationTransport: "durablePush",
                        webhookEndpointId: managedEndpoint.webhookEndpointId,
                        observationStartsAt: new Date(),
                        definitionEnvelope: "{}",
                    },
                },
            },
        });
        await expect(registerManagedPluginWebhookForEndpoint({
            accountId,
            automationId: pendingAutomationId,
            triggerId: pendingTriggerId,
            triggerRevision: 0,
            repositoryId,
            publicBaseUrl: PUBLIC_SERVER_URL,
            forward,
        })).resolves.toEqual({ kind: "pendingVerification" });

        // 3. Once providerConfirmedAt is set on that active managed endpoint, it reports webhook
        await db.pluginWebhookEndpoint.update({
            where: { id: managedEndpoint.webhookEndpointId },
            data: { providerConfirmedAt: new Date() },
        });
        await expect(registerManagedPluginWebhookForEndpoint({
            accountId,
            automationId: pendingAutomationId,
            triggerId: pendingTriggerId,
            triggerRevision: 0,
            repositoryId,
            publicBaseUrl: PUBLIC_SERVER_URL,
            forward,
        })).resolves.toEqual({ kind: "webhook" });
    });

    it("keeps every readiness projection unconfirmed until a verified delivery proves the provider was configured", async () => {
        const accountId = await seedAccount();
        const keyPair = installationKeyPairFixture();
        await db.machine.update({ where: { id: MACHINE_ID }, data: { installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) } });
        const app = createAuthenticatedTestApp();
        registerPluginWebhookDaemonRoutes(app, undefined, { HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" });
        try {
        const ensured = await ensureGithubEndpoint(accountId, "ensure-github-account-endpoint-readiness");
        const opaqueRouteId = readOpaqueRouteId(ensured.publicUrl);
        const readReadiness = async () => (await createPluginWebhookEndpointActionsV1().read({
            accountId,
            input: { webhookEndpointId: ensured.webhookEndpointId },
        })).readiness;
        const statusReadiness = async () => (await readPluginWebhookAccountStatusV1({
            accountId,
            input: { pageSize: 50, deadLetterPageSize: 0 },
        })).endpoints.map((endpoint) => endpoint.readiness);
        const correspondenceInput = {
            webhookEndpointId: ensured.webhookEndpointId,
            webhookContribution: { pluginId: MANIFEST.pluginId, localId: MANIFEST.webhookLocalId },
            targetMaterialization: MATERIALIZATION_REF,
            sourceInstanceId: ROUTING_SOURCE_INSTANCE_ID,
            setup: { kind: "accountEndpointV1", credential: "serverGenerated" },
        } as const;
        const readCorrespondence = async (input: PluginWebhookEndpointCheckCorrespondenceInputV1 = correspondenceInput) => {
            const path = "/v1/plugins/webhooks/endpoints/check-correspondence";
            const body = { caller: MATERIALIZATION_REF, input };
            const response = await app.inject({ method: "POST", url: path, payload: body, headers: {
                "x-test-user-id": accountId,
                [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                    keyPair, machineId: MACHINE_ID, installationId: MACHINE_INSTALLATION_ID, path, body,
                }),
            } });
            expect(response.statusCode).toBe(200);
            return PluginWebhookEndpointCheckCorrespondenceResultV1Schema.parse(response.json());
        };

        // An enabled endpoint with a live route is NOT a working delivery path.
        expect(ensured.readiness).toBe("providerConfirmationRequired");
        await expect(readReadiness()).resolves.toBe("providerConfirmationRequired");
        await expect(statusReadiness()).resolves.toEqual(["providerConfirmationRequired"]);
        await expect(readCorrespondence()).resolves.toMatchObject({ kind: "ready", readiness: "providerConfirmationRequired" });

        // A request the verifier rejected is not provider confirmation.
        await expect(ingestPluginWebhookV1({
            opaqueRouteId,
            rawBody: PUSH_BODY,
            headers: githubHeaders(`${ensured.oneTimeGeneratedSecret!}-tampered`, "delivery-readiness-rejected"),
        })).resolves.toMatchObject({ kind: "rejected", statusCode: 401 });
        await expect(readReadiness()).resolves.toBe("providerConfirmationRequired");
        await expect(statusReadiness()).resolves.toEqual(["providerConfirmationRequired"]);

        await expect(ingestPluginWebhookV1({
            opaqueRouteId,
            rawBody: PUSH_BODY,
            headers: githubHeaders(ensured.oneTimeGeneratedSecret!, "delivery-readiness-verified"),
        })).resolves.toMatchObject({ kind: "accepted" });

        await expect(readReadiness()).resolves.toBe("ready");
        await expect(statusReadiness()).resolves.toEqual(["ready"]);
        await expect(readCorrespondence()).resolves.toMatchObject({ kind: "ready", readiness: "ready" });
        await expect(readCorrespondence({ ...correspondenceInput, sourceInstanceId: "different-source" }))
            .resolves.toEqual({ kind: "unavailable", code: "endpoint_unavailable" });
        await expect(readCorrespondence({ ...correspondenceInput,
            targetMaterialization: { ...MATERIALIZATION_REF, materializationId: "different-materialization" },
        })).resolves.toEqual({ kind: "unavailable", code: "endpoint_unavailable" });
        await expect(readCorrespondence({ ...correspondenceInput,
            webhookContribution: { pluginId: MANIFEST.pluginId, localId: "different-contribution" },
        })).resolves.toEqual({ kind: "unavailable", code: "endpoint_unavailable" });

        // The same idempotency key rejoins a confirmed endpoint, so the lost
        // one-time disclosure no longer blocks provider setup.
        await expect(ensureGithubEndpoint(accountId, "ensure-github-account-endpoint-readiness"))
            .resolves.toMatchObject({ readiness: "ready" });
        await db.pluginWebhookEndpoint.update({ where: { id: ensured.webhookEndpointId }, data: { enabled: false } });
        await expect(readCorrespondence()).resolves.toEqual({ kind: "unavailable", code: "endpoint_unavailable" });
        } finally { await app.close(); }
    });

    it("returns readiness to provider confirmation across a credential rotation until the new secret delivers", async () => {
        const accountId = await seedAccount();
        const ensured = await ensureGithubEndpoint(accountId, "ensure-github-account-endpoint-rotation");
        const opaqueRouteId = readOpaqueRouteId(ensured.publicUrl);
        const readEndpoint = async () => await createPluginWebhookEndpointActionsV1().read({
            accountId,
            input: { webhookEndpointId: ensured.webhookEndpointId },
        });

        await expect(ingestPluginWebhookV1({
            opaqueRouteId,
            rawBody: PUSH_BODY,
            headers: githubHeaders(ensured.oneTimeGeneratedSecret!, "delivery-rotation-1"),
        })).resolves.toMatchObject({ kind: "accepted" });
        const confirmed = await readEndpoint();
        expect(confirmed.readiness).toBe("ready");

        const rotated = await rotatePluginWebhookEndpointCredentialV1({
            accountId,
            input: { webhookEndpointId: ensured.webhookEndpointId, expectedRevision: confirmed.revision },
        });
        expect(rotated).toMatchObject({ kind: "rotated", oneTimeGeneratedSecret: expect.any(String) });
        const rotatedSecret = rotated.oneTimeGeneratedSecret;
        if (rotatedSecret === undefined) throw new Error("Expected the rotation to disclose its new secret");

        // The provider still holds the superseded secret. Reporting `ready`
        // here would call a configuration that breaks when the overlap ends a
        // working delivery path.
        await expect(readEndpoint()).resolves.toMatchObject({ readiness: "providerConfirmationRequired" });

        // A delivery still signed with the superseded secret verifies inside
        // the overlap window and is admitted, but it proves nothing about the
        // credential the provider now has to be reconfigured with.
        await expect(ingestPluginWebhookV1({
            opaqueRouteId,
            rawBody: PUSH_BODY,
            headers: githubHeaders(ensured.oneTimeGeneratedSecret!, "delivery-rotation-2"),
        })).resolves.toMatchObject({ kind: "accepted" });
        await expect(readEndpoint()).resolves.toMatchObject({ readiness: "providerConfirmationRequired" });

        const readMarker = () => db.accountChange.findFirstOrThrow({
            where: { accountId, kind: "pluginDomain", entityId: `pluginDomain/${MANIFEST.pluginId}/webhook` },
            select: { cursor: true },
        });
        const before = await readMarker();
        const deliveryCount = await db.pluginWebhookDelivery.count({ where: { accountId } });
        const wakes: unknown[] = [];
        eventRouter.setIo({ to: () => ({
            emit: (event, payload) => { if (event === "update") wakes.push(payload); },
            disconnectSockets: () => undefined,
        }) });
        try {
            const redeliver = (secret: string) => ingestPluginWebhookV1({
                opaqueRouteId, rawBody: PUSH_BODY,
                headers: githubHeaders(secret, "delivery-rotation-2"),
            });
            await expect(redeliver(ensured.oneTimeGeneratedSecret!)).resolves.toMatchObject({ kind: "accepted" });
            await expect(readEndpoint()).resolves.toMatchObject({ readiness: "providerConfirmationRequired" });
            expect(await readMarker()).toEqual(before);
            expect(wakes).toHaveLength(0);

            await expect(redeliver(rotatedSecret)).resolves.toMatchObject({ kind: "accepted" });
            await expect(readEndpoint()).resolves.toMatchObject({ readiness: "ready" });
            expect(await readMarker()).toEqual({ cursor: before.cursor + 1 });
            expect(wakes).toHaveLength(1);

            await expect(redeliver(rotatedSecret)).resolves.toMatchObject({ kind: "accepted" });
            expect(await readMarker()).toEqual({ cursor: before.cursor + 1 });
            expect(wakes).toHaveLength(1);
            expect(await db.pluginWebhookDelivery.count({ where: { accountId } })).toBe(deliveryCount);
        } finally {
            eventRouter.clearIo();
        }
    });

    it("rejects a delivery signed with any secret other than the one disclosed by ensure", async () => {
        const accountId = await seedAccount();
        const ensured = await ensureGithubEndpoint(accountId, "ensure-github-account-endpoint-2");

        const ingested = await ingestPluginWebhookV1({
            opaqueRouteId: readOpaqueRouteId(ensured.publicUrl),
            rawBody: PUSH_BODY,
            headers: githubHeaders(`${ensured.oneTimeGeneratedSecret!}-tampered`, "delivery-github-2"),
        });

        expect(ingested).toMatchObject({ kind: "rejected", statusCode: 401 });
        expect(await db.pluginWebhookDelivery.count()).toBe(0);
    });

    it.each(["https://home.example.test", "https://api.happier.dev", "https://api-alpha.happier.dev"])(
        "settles the generated endpoint credential request at %s", async url => {
            process.env.HAPPIER_CANONICAL_SERVER_URL = url;
            const accountId = await seedAccount();
            const app = createAuthenticatedTestApp();
            registerPluginWebhookEndpointRoutes(app, undefined, {
                HAPPIER_FEATURE_PLUGINS__ENABLED: "1",
                HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
            });
            try {
                const response = await app.inject({
                    method: "POST",
                    url: PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.ensure"],
                    headers: { "x-test-user-id": accountId },
                    payload: {
                        webhookContribution: { pluginId: MANIFEST.pluginId, localId: MANIFEST.webhookLocalId },
                        targetMaterialization: MATERIALIZATION_REF, sourceInstanceId: ROUTING_SOURCE_INSTANCE_ID,
                        setup: { kind: "accountEndpointV1", credential: "serverGenerated" },
                        idempotencyKey: "endpoint-credential-fixture",
                    },
                });
                if (url === "https://home.example.test") {
                    expect(response.statusCode, response.body).toBe(200);
                    expect(await db.pluginWebhookCredential.count()).toBe(1);
                } else {
                    expect.soft(response.statusCode, response.body).toBe(503);
                    expect.soft(response.json()).toMatchObject({ errorCode: "broker_operation_unavailable" });
                    expect(await db.pluginWebhookCredential.count()).toBe(0);
                    expect(await db.pluginWebhookEndpoint.count()).toBe(0);
                }
            } finally { await app.close(); }
        });

    it("cannot mint an Account endpoint while the same plugin declares shared-installation routing", async () => {
        const accountId = await seedAccount(manifestWithWebhookRouting("providerInstallation"));

        await expect(ensureGithubEndpoint(accountId, "ensure-github-account-endpoint-3"))
            .rejects.toThrow("endpoint_unavailable");
        expect(await db.pluginWebhookEndpoint.count()).toBe(0);
        expect(await db.pluginWebhookRoute.count()).toBe(0);
    });

    it("returns forbidden for a present user claiming a shared installation without an OAuth authorization", async () => {
        const accountId = await seedAccount(manifestWithWebhookRouting("providerInstallation"));
        const app = createAuthenticatedTestApp();
        registerPluginWebhookEndpointRoutes(app, undefined, {
            HAPPIER_FEATURE_PLUGINS__ENABLED: "1",
            HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
        });
        try {
            const response = await app.inject({
                method: "POST",
                url: PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.ensure"],
                headers: { "x-test-user-id": accountId },
                payload: {
                    webhookContribution: { pluginId: MANIFEST.pluginId, localId: MANIFEST.webhookLocalId },
                    targetMaterialization: MATERIALIZATION_REF,
                    sourceInstanceId: ROUTING_SOURCE_INSTANCE_ID,
                    setup: { kind: "githubSharedInstallationV1", installationId: "123", installationAuthorizationRef: "unissued-reference" },
                    idempotencyKey: "ensure-github-unverified-installation",
                },
            });
            expect(response.statusCode).toBe(403);
            expect(response.json()).toEqual({ error: "installation_conflict" });
            expect(await db.pluginWebhookEndpoint.count()).toBe(0);
        } finally {
            await app.close();
        }
    });

    it("connects a repository whose GitHub App isn't installed yet and starts a trigger for its events", async () => {
        const owner = await seedAccount();
        const app = createAuthenticatedTestApp();
        const opaqueRouteId = "wh_route_github_home_app";
        const secret = "github-home-app-webhook-secret";
        const env: NodeJS.ProcessEnv = {
            HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
            HAPPIER_PUBLIC_SERVER_URL: PUBLIC_SERVER_URL, HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: "https://broker.example.test",
        };
        const github = await startGithubHomeApp(app, env, opaqueRouteId, secret);
        github.account = { type: "User", id: 25, login: "fixture-admin" };
        github.installed = false;
        registerAutomationV3Routes(app);
        registerPluginWebhookEndpointRoutes(app, undefined, env, { authorizeSharedInstallation: authorizeSharedInstallationV1 });
        registerPluginWebhookIngressRoute(app, { env });
        const start = () => app.inject({ method: "POST", url: "/v1/plugins/webhooks/github/install",
            headers: { "x-test-user-id": owner }, payload: { repository: "fixture-admin/app", targetMaterialization: MATERIALIZATION_REF } });
        const visit = async (url: string) => {
            const target = new URL(url);
            const response = await app.inject({ method: "GET", url: target.pathname + target.search });
            expect(response.statusCode).toBe(302);
            return new URL(response.headers.location!);
        };
        const approve = async () => {
            const authorizeUrl = new URL((await start()).json().authorizeUrl);
            const callback = new URL(authorizeUrl.searchParams.get("redirect_uri")!);
            callback.searchParams.set("state", authorizeUrl.searchParams.get("state")!);
            callback.searchParams.set("code", "test-provider-code");
            return await visit(callback.href);
        };
        const setupUrl = (state: string, installation: Record<string, string>) =>
            `${PUBLIC_SERVER_URL}/v1/plugins/webhooks/github/callback?${new URLSearchParams({ state, ...installation })}`;
        try {
            // GitHub knows the person now, but the app isn't on the repository: they choose it on the app's own page.
            const install = await approve();
            expect(install.origin + install.pathname).toBe("https://github.com/apps/fixture-app/installations/new");
            const state = install.searchParams.get("state")!;
            // Asking an owner for it leaves nothing connected, and the state is spent.
            const asked = await visit(setupUrl(state, { setup_action: "request" }));
            expect(asked.searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.error)).toBe("github_app_not_installed");

            const again = await approve();
            github.installed = true;
            // The number in the address is never believed: GitHub is asked for the repository's own installation.
            const returned = await visit(setupUrl(again.searchParams.get("state")!, { installation_id: "999", setup_action: "install" }));
            const installation = JSON.parse(returned.searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.installation)!);
            expect(installation).toEqual({ installationId: "123", installationAuthorizationRef: expect.any(String),
                targetMaterialization: MATERIALIZATION_REF });

            // GitHub also sends people back who only changed the app there; nothing was refused.
            expect.soft((await visit(`${PUBLIC_SERVER_URL}/v1/plugins/webhooks/github/callback?installation_id=123&setup_action=update`))
                .searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.error)).toBe("approval_not_started");

            github.userUnavailable = true;
            const unavailable = await approve();
            github.userUnavailable = false;
            expect(unavailable.searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.installation)).toBeNull();
            expect(await db.pluginWebhookEndpoint.count()).toBe(0);
            expect.soft(unavailable.searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.error))
                .toBe("github_administrator_evidence_unavailable");

            // A fresh approval works once GitHub is reachable again, before the first trigger is connected.
            const second = JSON.parse((await approve()).searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.installation)!);

            // Another person's personal account isn't theirs to connect.
            github.account = { type: "User", id: 26, login: "someone-else" };
            expect((await approve()).searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.error)).toBe("github_administrator_mismatch");
            github.account = { type: "User", id: 25, login: "fixture-admin" };

            const sourceInstanceId = "github:installation:123";
            const ensure = (installationAuthorizationRef: string) => app.inject({
                method: "POST", url: PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.ensure"],
                headers: { "x-test-user-id": owner }, payload: {
                    webhookContribution: GITHUB_APP_WEBHOOK_CONTRIBUTION_V1, targetMaterialization: MATERIALIZATION_REF, sourceInstanceId,
                    setup: { kind: "githubSharedInstallationV1", installationId: "123", installationAuthorizationRef },
                    idempotencyKey: randomUUID(),
                } });
            const ensured = await ensure(installation.installationAuthorizationRef);
            expect(ensured.statusCode, ensured.body).toBe(200);
            const { webhookEndpointId } = ensured.json();
            // Every repository of that installation is connected from now on, without going to GitHub again.
            expect((await start()).json()).toEqual({ connected: { webhookEndpointId, sourceInstanceId } });

            const repositoryId = ROUTING_SOURCE_INSTANCE_ID.split(":").at(-1)!;
            const saved = await app.inject({ method: "POST", url: "/v3/automations", headers: { "x-test-user-id": owner }, payload: {
                automationId: randomUUID(), name: "On push", enabled: true, assignments: [{ machineId: MACHINE_ID }],
                executionRecipe: createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/workspace/app", prompt: "Deploy" }),
                triggers: [{ triggerId: randomUUID(), trigger: {
                    kind: "pluginEvent", enabled: true, sourceInstanceId: ROUTING_SOURCE_INSTANCE_ID, sourceContractVersion: 1,
                    displayLabel: "fixture-admin/app", filter: null, maximumObservationAgeMs: null,
                    eventRef: { pluginId: MANIFEST.pluginId, localId: GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 },
                    sourceConfig: { v: 1, repository: createGithubRepositorySourceConfig({ id: Number(repositoryId), name: "app",
                        full_name: "fixture-admin/app", owner: { login: "fixture-admin" } }),
                        credentialRef: { service: GITHUB_CONNECTED_ACCOUNT_SERVICE, accountId: "fixture-github" } },
                    observationTransport: { kind: "durablePush", webhookEndpointId, endpointMaterializationRef: MATERIALIZATION_REF,
                        webhookRoutingSourceInstanceId: sourceInstanceId },
                } }],
            } });
            expect(saved.statusCode, saved.body).toBe(200);
            await expect(db.automationTrigger.findFirst({ where: { webhookEndpointId } })).resolves.toMatchObject({ enabled: true });

            // The second approval joins the connection the saved trigger already uses.
            const joined = await ensure(second.installationAuthorizationRef);
            expect(joined.statusCode, joined.body).toBe(200);
            expect(joined.json().webhookEndpointId).toBe(webhookEndpointId);

            const payload = JSON.stringify({ ...JSON.parse(PUSH_BODY.toString("utf8")), installation: { id: 123 } });
            const delivered = await app.inject({ method: "POST", url: `/v1/plugins/webhooks/${opaqueRouteId}`, payload, headers: {
                ...githubHeaders(secret, "delivery-home-app"),
                "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(payload).digest("hex")}`,
            } });
            expect(delivered.statusCode, delivered.body).toBe(202);
            expect(await db.pluginWebhookDelivery.count({ where: { endpointId: webhookEndpointId } })).toBe(1);
        } finally {
            await app.close();
            await db.repeatKey.deleteMany({ where: { key: { startsWith: "plugin_webhook_installation:" } } });
        }
    });

    it.each(["github", "slack"] as const)("binds a verified %s installation to its Account and frees the binding after a signed uninstall", async (provider) => {
        const contribution = provider === "github" ? GITHUB_APP_WEBHOOK_CONTRIBUTION_V1 : SLACK_APP_WEBHOOK_CONTRIBUTION_V1;
        const sharedManifest = provider === "github" ? MANIFEST.normalizedManifest : readIndexedBundledDeclarationManifest(
            resolve(REPO_ROOT, "apps/cli/assets/bundled-plugin-manifests/channel-slack.json"),
        );
        const teamId = "T123ABC456";
        const appId = "A123ABC456";
        const slackBotToken = "xoxb-shared-installation-test";
        const providerInstallationId = provider === "github" ? "123" : slackProviderInstallationIdV1(teamId, appId);
        const owner = await seedAccount(sharedManifest);
        const other = await seedAccount(sharedManifest, "another-github-endpoint-machine");
        const slackMachineKey = tweetnacl.randomBytes(32);
        if (provider === "slack") {
            await db.account.update({ where: { id: owner }, data: { encryptionMode: "e2ee",
                ...createSignedAccountContentBinding(tweetnacl.box.keyPair.fromSecretKey(slackMachineKey).publicKey) } });
        }
        const opaqueRouteId = "wh_route_provider_shared";
        const secret = "shared-installation-signing-secret";
        let providerAuthorizes = true;
        const app = createAuthenticatedTestApp();
        const homePrefix = "/proxy/home";
        const env: NodeJS.ProcessEnv = {
            HAPPIER_FEATURE_PLUGINS__ENABLED: "1",
            HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
            HAPPIER_PUBLIC_SERVER_URL: provider === "slack" ? `${PUBLIC_SERVER_URL}${homePrefix}` : PUBLIC_SERVER_URL,
            HAPPIER_ALWAYS_ON_SLACK_APP_ID: appId,
            HAPPIER_ALWAYS_ON_SLACK_CLIENT_ID: "test-slack-client",
            HAPPIER_ALWAYS_ON_SLACK_CLIENT_SECRET: "server-only-client-secret",
            HAPPIER_ALWAYS_ON_SLACK_BOT_SCOPES: "chat:write",
            HAPPIER_ALWAYS_ON_SLACK_WEBHOOK_ROUTE_ID: opaqueRouteId,
            HAPPIER_ALWAYS_ON_SLACK_SIGNING_SECRET: secret,
        };
        const github = provider === "github" ? await startGithubHomeApp(app, env, opaqueRouteId, secret) : null;
        const slackApiRequest = async (input: string, init?: RequestInit): Promise<Response> => {
            expect(input).toBe("https://slack.com/api/oauth.v2.access");
            expect(init?.method).toBe("POST");
            expect(new URLSearchParams(String(init?.body)).get("client_secret")).toBe(env.HAPPIER_ALWAYS_ON_SLACK_CLIENT_SECRET);
            return Response.json({ ok: true, app_id: providerAuthorizes ? appId : "AOTHER", team: { id: teamId },
                token_type: "bot", access_token: slackBotToken, authed_user: { id: "UINSTALLER" } });
        };
        if (provider === "slack") {
            registerSlackSharedInstallationOAuthRoutes(app, { env, request: slackApiRequest });
            registerQualifiedConnectedAccountCredentialRoutesV4(app);
            registerExternalConnectFinalizeRoute(app);
        }
        const authorize = async (accountId: string) => {
            const start = await app.inject({
                method: "POST",
                url: `/v1/plugins/webhooks/${provider}/install`,
                headers: { "x-test-user-id": accountId },
                ...(provider === "github" ? { payload: { repository: "fixture-org/app", targetMaterialization: githubTarget(accountId) } } : {}),
            });
            expect(start.statusCode).toBe(200);
            const authorizeUrl = new URL(start.json().authorizeUrl);
            const callbackUrl = new URL(authorizeUrl.searchParams.get("redirect_uri")!);
            if (provider === "slack") expect(callbackUrl.pathname).toBe(`${homePrefix}/v1/plugins/webhooks/slack/callback`);
            callbackUrl.searchParams.set("state", authorizeUrl.searchParams.get("state")!);
            callbackUrl.searchParams.set("code", "test-provider-code");
            const callbackPath = (provider === "slack" ? callbackUrl.pathname.slice(homePrefix.length) : callbackUrl.pathname) + callbackUrl.search;
            const callback = await app.inject({ method: "GET", url: callbackPath });
            return { callback, callbackPath };
        };
        const redeemSlackInstallation = (accountId: string, pending: string) => app.inject({
            method: "POST",
            url: "/v1/plugins/webhooks/slack/complete",
            headers: { "x-test-user-id": accountId },
            payload: { pending },
        });
        const githubTarget = (accountId: string) => ({ ...MATERIALIZATION_REF, pluginId: GITHUB_APP_WEBHOOK_CONTRIBUTION_V1.pluginId,
            machineId: accountId === owner ? MACHINE_ID : "another-github-endpoint-machine" });
        let slackChannel: Awaited<ReturnType<typeof prepareRedeemedSlackChannel>> | undefined;
        const issueProof = async (accountId: string): Promise<string> => {
            const { callback, callbackPath } = await authorize(accountId);
            expect(callback.statusCode).toBe(302);
            const returned = new URL(callback.headers.location!);
            const replay = await app.inject({ method: "GET", url: callbackPath });
            expect(replay.statusCode).toBe(302);
            const refused = new URL(replay.headers.location!).searchParams;
            expect(refused.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.error)).toBe("installation_conflict");
            expect(refused.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.installation)).toBeNull();
            if (provider === "slack") {
                expect(returned.href).not.toContain(slackBotToken);
                const pending = returned.searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.installation);
                expect(pending).toBeTruthy();
                const stored = await db.repeatKey.findUnique({ where: { key: pending! } });
                expect(stored?.value).toBeDefined();
                expect(stored?.value).not.toContain(slackBotToken);
                const unrelatedFinalize = await app.inject({ method: "POST", url: "/v1/connect/external/slack/finalize",
                    headers: { "x-test-user-id": accountId === owner ? other : owner }, payload: { pending, username: "some-user" } });
                expect(unrelatedFinalize.statusCode).toBeGreaterThanOrEqual(400);
                await expect(db.repeatKey.findUnique({ where: { key: pending! } })).resolves.not.toBeNull();
                const redeem = (requester: string) => redeemSlackInstallation(requester, pending!);
                const foreign = await redeem(accountId === owner ? other : owner);
                expect(foreign.statusCode).toBe(403);
                expect(foreign.json()).toEqual({ error: "installation_conflict" });
                const settled = await redeem(accountId);
                expect(settled.statusCode).toBe(200);
                expect(settled.headers["cache-control"]).toBe("no-store");
                expect(settled.json()).toEqual({ botToken: slackBotToken, installationAuthorizationRef: expect.any(String) });
                expect((await redeem(accountId)).statusCode).toBe(403);
                const { botToken, installationAuthorizationRef } = settled.json<{ botToken: string; installationAuthorizationRef: string }>();
                if (accountId === owner) {
                    slackChannel = await prepareRedeemedSlackChannel({ app, owner, machineKey: slackMachineKey, teamId, appId, botToken });
                    expect(slackChannel.setup.webhookEndpointBinding).toEqual({ kind: "slackSharedInstallationV1", teamId, appId });
                }
                return installationAuthorizationRef;
            }
            const installation = JSON.parse(returned.searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.installation)!);
            expect(installation).toEqual({ installationId: "123", installationAuthorizationRef: expect.any(String),
                targetMaterialization: githubTarget(accountId) });
            return installation.installationAuthorizationRef;
        };
        registerPluginWebhookEndpointRoutes(app, undefined, {
            HAPPIER_FEATURE_PLUGINS__ENABLED: "1",
            HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
        }, { authorizeSharedInstallation: authorizeSharedInstallationV1 });
        registerPluginWebhookIngressRoute(app, { env: {
            HAPPIER_FEATURE_PLUGINS__ENABLED: "1",
            HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
        } });
        const ensure = (accountId: string, ref: string, slackTeamId?: string) => app.inject({
            method: "POST",
            url: PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.ensure"],
            headers: { "x-test-user-id": accountId },
            payload: {
                webhookContribution: contribution,
                targetMaterialization: {
                    ...MATERIALIZATION_REF,
                    pluginId: contribution.pluginId,
                    machineId: accountId === owner ? MACHINE_ID : "another-github-endpoint-machine",
                },
                sourceInstanceId: slackChannel?.setup.providerConnectionKey ?? ROUTING_SOURCE_INSTANCE_ID,
                setup: provider === "github"
                    ? { kind: "githubSharedInstallationV1", installationId: "123", installationAuthorizationRef: ref }
                    : { ...slackChannel!.binding, ...(slackTeamId ? { teamId: slackTeamId } : {}), installationAuthorizationRef: ref },
                idempotencyKey: `ensure-shared-${ref}`,
            },
        });
        try {
            providerAuthorizes = false;
            if (github) github.role = "member";
            const { callback: denied } = await authorize(other);
            const refused = new URL(denied.headers.location!).searchParams;
            expect(refused.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.error)).toBe(github ? "github_administrator_mismatch" : "installation_conflict");
            expect(refused.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.installation)).toBeNull();
            expect(await db.pluginWebhookEndpoint.count()).toBe(0);
            providerAuthorizes = true;
            if (github) github.role = "admin";
            const ownerProof = await issueProof(owner);
            expect((await ensure(other, ownerProof)).statusCode).toBe(403);
            if (provider === "slack") expect((await ensure(owner, ownerProof, "TOTHER")).statusCode).toBe(403);
            const first = await ensure(owner, ownerProof);
            expect(first.statusCode).toBe(200);
            expect((await ensure(owner, ownerProof)).json()).toEqual(first.json());
            if (slackChannel) {
                await expect(db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: first.json().webhookEndpointId } }))
                    .resolves.toMatchObject({ routingPolicy: { kind: "slackSenderAllowListV1", allowedSenderIds: ["UINSTALLER"] } });
                const actions = createPluginWebhookEndpointActionsV1();
                await expect(actions.checkCorrespondence({ accountId: owner, callerPluginId: contribution.pluginId, input: {
                    webhookEndpointId: first.json().webhookEndpointId, webhookContribution: contribution,
                    targetMaterialization: { ...MATERIALIZATION_REF, pluginId: contribution.pluginId },
                    sourceInstanceId: slackChannel.setup.providerConnectionKey, setup: slackChannel.binding,
                } })).resolves.toMatchObject({ kind: "ready" });
                await slackChannel.reply();
            }
            if (provider === "slack") {
                const { callback } = await authorize(other);
                expect(callback.statusCode).toBe(302);
                const pending = new URL(callback.headers.location!).searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.installation);
                expect(pending).toBeTruthy();
                const contested = await redeemSlackInstallation(other, pending!);
                expect(contested.statusCode).toBe(403);
                expect(contested.json()).toEqual({ error: "installation_conflict" });
            } else {
                // Even a real administrator can't take the installation another Account holds, and isn't told whose it is.
                const { callback } = await authorize(other);
                expect(new URL(callback.headers.location!).searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.error)).toBe("installation_conflict");
            }
            const timestamp = Math.floor(Date.now() / 1000);
            if (provider === "slack") {
                await db.pluginWebhookEndpoint.update({
                    where: { id: first.json().webhookEndpointId }, data: { createdAt: new Date(timestamp * 1000 + 500) },
                });
            }
            const payload = JSON.stringify(provider === "github"
                ? { action: "deleted", installation: { id: 123 }, sender: { id: 9 } }
                : { type: "event_callback", event_id: "EvUninstalled", event_time: timestamp,
                    team_id: teamId, api_app_id: appId, event: { type: "app_uninstalled" } });
            const providerHeaders = provider === "github" ? {
                "x-github-delivery": "github-shared-uninstall",
                "x-github-event": "installation",
                "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(payload).digest("hex")}`,
            } : {
                "x-slack-request-timestamp": String(timestamp),
                "x-slack-signature": `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${payload}`).digest("hex")}`,
            };
            const uninstall = () => app.inject({
                method: "POST",
                url: `/v1/plugins/webhooks/${opaqueRouteId}`,
                payload,
                headers: {
                    "content-type": "application/json",
                    ...providerHeaders,
                },
            });
            expect((await uninstall()).statusCode).toBe(202);
            await expect(db.pluginWebhookEndpoint.findUnique({ where: { id: first.json().webhookEndpointId } }))
                .resolves.toMatchObject({ providerInstallationId: null, enabled: false });
            const second = await ensure(other, await issueProof(other));
            expect(second.statusCode).toBe(200);
            expect(second.json().webhookEndpointId).not.toBe(first.json().webhookEndpointId);
            if (provider === "slack") {
                await db.pluginWebhookEndpoint.update({
                    where: { id: second.json().webhookEndpointId }, data: { createdAt: new Date((timestamp + 1) * 1000 + 500) },
                });
                expect((await uninstall()).statusCode).toBe(202);
            }
            await expect(db.pluginWebhookEndpoint.findFirst({ where: { providerInstallationId } }))
                .resolves.toMatchObject({ accountId: other, enabled: true });
        } finally {
            await app.close();
            await db.repeatKey.deleteMany({ where: { key: { startsWith: "plugin_webhook_installation:" } } });
        }
    });
});
