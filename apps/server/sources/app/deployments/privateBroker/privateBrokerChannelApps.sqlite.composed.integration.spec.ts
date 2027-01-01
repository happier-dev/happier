import { resolveHomeSlackInstallationRoute } from '@/app/plugins/webhooks/homeSlackWebhookInstallation';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { z } from 'zod/mini';
import nacl from 'tweetnacl';

import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';
import type { PluginWebSocketClose, PluginWebSocketConnection } from '@happier-dev/cli-common/plugins/http';

import { BROKER_OAUTH_CALLBACK_PATH_V1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1, HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_JOBS_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openBoxBundleWithSecretKey } from '@happier-dev/protocol/crypto/boxBundle';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1, PluginWebhookContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { PluginWebhookDeliveryContentV1Schema, StoredPluginWebhookDeliveryContentV1Schema } from '@happier-dev/protocol/plugins/webhooks/deliveryV1';
import { PluginWebhookEndpointSetupV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1, HOME_CHANNEL_APP_PLUGIN_IDS_V1, SLACK_HOME_APP_INSTALLATION_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { DISCORD_CHANNEL_ACTION_IDS, DISCORD_HOME_GATEWAY_CONTRIBUTION } from '@happier-dev/plugins-channel-discord/home-gateway';
import { PLUGIN_MANIFEST as discordManifest } from '@happier-dev/plugins-channel-discord/manifest';
import { expect, it, vi } from 'vitest';

import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { ensurePluginWebhookEndpointV1 } from '@/app/plugins/webhooks/endpointStore';
import { startHomeDiscordGateway } from '@/app/plugins/webhooks/homeDiscordGateway';
import { authorizeSharedInstallationV1 } from '@/app/plugins/webhooks/sharedInstallationAuthorization';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { readHostedBrokerOperatorApps } from '@/app/plugins/webhooks/readHostedBrokerOperatorApps';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';

import { prepareInstalledBrokerOAuthEntry, prepareInstalledBrokerPress, prepareInstalledBrokerWithdrawal } from '../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming';

import { defineBrokerHostedOperation, type HostedBrokerContribution } from './privateBrokerJobs';
import { BROKER_OPERATOR_APPS_PATH } from './privateBrokerOperatorAppFacts';
import { BROKER_STREAM_PATH } from './privateBrokerStream';
import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';

// Only the installed App may sign for an Account without encryption.
vi.mock('react-native', async original => {
    const module = await original<typeof import('react-native')>();
    return { ...module, Platform: { ...module.Platform, OS: 'ios' } };
});

const applicationId = '144000000000000000';
const installer = '144000000000000001';
const channelId = '144000000000000002';
const guildId = '144000000000000003';
const otherGuildId = '144000000000000004';
const messageId = '144000000000000005';
const joinedAt = '2024-03-10T00:00:00.000Z';
const guildTarget = { kind: 'guildChannel', guildId, channelId } as const;
const gatewayUrl = 'wss://gateway.discord.gg';
const proofLifetimeMs = 55_000;
const brokerId = 'app-broker';
const origin = 'https://app-broker.internal';
const oauthCallbackUrl = 'https://app-broker.example.test' + BROKER_OAUTH_CALLBACK_PATH_V1;
const oauthAppCallbackUrl = 'https://app.example.test/oauth/connected-account/callback';
const fixtureService = { pluginId: 'example.operator-app', localId: 'listener' };
const fixtureAction = formatQualifiedPluginActionId({ pluginId: fixtureService.pluginId, localId: 'publish' });
const fixtureInstallation = z.strictObject({ key: z.string() });

const slackService = { pluginId: HOME_CHANNEL_APP_PLUGIN_IDS_V1.slack, localId: SLACK_HOME_APP_INSTALLATION_V1.account.localId };

it('delivers an installed Discord guild message through the Home and confines the signed reply and stream to the grant', async () => {
    const plans = JSON.stringify({
        v: 1, graceDays: 0, teams: null, supporter: null,
        plans: [{ id: 'pro', name: 'Pro', prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }],
            limits: { sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null,
                pinnedSessions: null, artifactStorageBytes: null, includedManagedServers: 3, includedServerMonitors: 25 } }],
        alwaysOn: { planId: 'pro', managedServers: { polarProductId: randomUUID(), amountMinor: 400 },
            serverMonitors: { polarProductId: randomUUID(), amountMinor: 900 } },
    });
    const submissionToken = randomBytes(32).toString('base64url');
    const storage = await createLightSqliteHarness({ initAuth: true, initEncrypt: true, tempDirPrefix: 'broker-channel-apps-',
        env: {
            HAPPIER_PLANS__CONFIG: plans,
            HAPPIER_FEATURE_PLUGINS__ENABLED: '1',
            HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1',
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: origin,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submissionToken,
            HAPPIER_ALWAYS_ON_SLACK_WEBHOOK_ROUTE_ID: 'broker-slack-ingress',
            HAPPIER_ALWAYS_ON_SLACK_SIGNING_SECRET: 'test-webhook-verifier',
        },
    });
    const homeId = await readCurrentServerIdentityId();
    if (!homeId) throw new Error('Home fixture missing identity');
    const contentKey = nacl.box.keyPair();
    const { id: accountId } = await db.account.create({
        data: { ...createSignedAccountContentBinding(contentKey.publicKey), encryptionMode: 'e2ee' },
    });
    const { id: otherAccount } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' });
    const otherToken = await createAccountTokenForTests(otherAccount, { kind: 'account', authority: 'present_user' });
    const database = await createBrokerTestDatabase();
    const recipient = await createXWingDraft11Recipient(randomBytes(32));
    const key = { keyId: 'app-key', publicKey: recipient.publicKey, privateKey: recipient.secretKey };
    const providerPaths: string[] = [];
    let brokerEntries = 0;
    let gatewayConnections = 0;
    let streamAttempts = 0;
    const retriedStream = Promise.withResolvers<number>();
    const reopenedGateway = Promise.withResolvers<void>();
    let effects = 0;
    const exchangeStarted = Promise.withResolvers<void>();
    const releaseExchange = Promise.withResolvers<void>();
    const gatewayClosed = Promise.withResolvers<PluginWebSocketClose>();
    const streamClosed = Promise.withResolvers<boolean>();
    const fixture: HostedBrokerContribution = {
        pluginId: fixtureService.pluginId,
        operations: [defineBrokerHostedOperation({
            id: 'publish', actionId: fixtureAction, effect: 'write',
            authenticationModeIds: { [fixtureService.localId]: [HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1] },
            inputSchema: z.string(),
            async run({ credentials, input }) {
                const { key } = fixtureInstallation.parse(credentials[0]?.installation);
                return { key, input, effect: ++effects };
            },
        })],
        readCredentialLifecycle: () => ({
            materialize: async () => 'fixture-grant',
            refresh: async () => { throw new Error('Unexpected refresh'); },
        }),
        readOAuth: (service, mode) => service === fixtureService.localId && mode === HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1 ? {
            async begin({ state, callbackUrl }) {
                return { authorizationUrl: 'https://oauth.fixture.example/approve?' + new URLSearchParams({ state, redirect_uri: callbackUrl }), attemptCredentials: {} };
            },
            async complete() {
                return { installation: { key: 'allowed' }, providerAccountId: 'allowed', displayName: null,
                    credentialValues: {}, configurationValues: {} };
            },
        } : undefined,
        operatorApp: {
            localId: fixtureService.localId,
            stream: {
                authenticationModeId: HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1,
                installationKey(value) {
                    const parsed = fixtureInstallation.safeParse(value);
                    if (parsed.success) return parsed.data.key;
                },
                async run({ emit, signal }) {
                    await emit(['other'], { event: 'foreign' });
                    await emit(['allowed'], { event: 'accepted' });
                    if (!signal.aborted) await once(signal, 'abort');
                },
            },
        },
    };
    const broker = await createPrivateDeploymentBroker({
        databaseUrl: database.url, brokerId, key, proofLifetimeMs, submissionTokens: [{ homeId, token: submissionToken }],
        oauthCallbackUrl, oauthAppCallbackUrl,
        hostedContributions: [fixture],
        operatorApps: readHostedBrokerOperatorApps({
            HAPPIER_ALWAYS_ON_SLACK_APP_ID: 'A001',
            HAPPIER_ALWAYS_ON_SLACK_CLIENT_ID: 'slack-client',
            HAPPIER_ALWAYS_ON_SLACK_CLIENT_SECRET: 'slack-secret',
            HAPPIER_ALWAYS_ON_SLACK_BOT_SCOPES: 'chat:write',
            HAPPIER_ALWAYS_ON_DISCORD_APPLICATION_ID: applicationId,
            HAPPIER_ALWAYS_ON_DISCORD_CLIENT_SECRET: 'discord-secret',
            HAPPIER_ALWAYS_ON_DISCORD_BOT_TOKEN: 'discord-bot-token',
        }),
        async openOperatorWebSocket(_input, options) {
            if (++gatewayConnections > 1) reopenedGateway.resolve();
            const frames = [
                { op: 10, d: { heartbeat_interval: 120_000 } },
                { op: 0, s: 1, t: 'READY', d: { session_id: 'guild-installation', resume_gateway_url: gatewayUrl } },
                { op: 0, s: 2, t: 'GUILD_CREATE', d: { id: guildId, joined_at: joinedAt } },
                { op: 0, s: 3, t: 'MESSAGE_CREATE', d: { id: messageId, guild_id: guildId, channel_id: channelId,
                    type: 0, timestamp: new Date().toISOString(), content: '<@' + applicationId + '> request in approved guild',
                    author: { id: installer }, mentions: [{ id: applicationId }], attachments: [], embeds: [] } },
            ];
            const close = () => gatewayClosed.resolve({ kind: 'local', code: 4000, wasClean: true });
            options?.signal?.addEventListener('abort', close, { once: true });
            return {
                url: gatewayUrl, protocol: '', closed: gatewayClosed.promise,
                async send() {},
                async receive() {
                    const frame = frames.shift();
                    return frame ? { kind: 'text', text: JSON.stringify(frame) } : { kind: 'closed', close: await gatewayClosed.promise };
                },
                close,
                async dispose() { close(); },
            } satisfies PluginWebSocketConnection;
        },
        resolveProviderAddresses: async () => ['1.1.1.1'],
        async fetchProvider(target, init) {
            const url = new URL(String(target));
            const path = url.pathname;
            providerPaths.push(path);
            const authorization = new Headers(init?.headers).get('authorization');
            if (path.endsWith('/oauth.v2.access')) return Response.json({
                ok: true, token_type: 'bot', access_token: 'xoxb-custodied', team: { id: 'T001' }, app_id: 'A001', authed_user: { id: 'U001' },
            });
            if (path.endsWith('/oauth2/applications/@me')) return Response.json({ id: applicationId, flags: 0 });
            if (path.endsWith('/oauth2/token')) {
                const body = init?.body;
                const form = new URLSearchParams(body instanceof Uint8Array ? new TextDecoder().decode(body) : String(body));
                if (form.get('code') === 'hold-exchange') {
                    exchangeStarted.resolve();
                    await releaseExchange.promise;
                }
                return Response.json({ access_token: 'discord-user-token', token_type: 'Bearer' });
            }
            if (path.endsWith('/users/@me/guilds')) {
                expect(authorization).toBe('Bearer discord-user-token');
                return Response.json([{ id: guildId, owner: true }]);
            }
            if (path.endsWith('/users/@me')) return authorization === 'Bearer discord-user-token'
                ? Response.json({ id: installer, bot: false }) : Response.json({ id: applicationId, bot: true, username: 'Home Bot' });
            expect(authorization).toBe('Bot discord-bot-token');
            if (path.endsWith('/gateway/bot')) return Response.json({ url: gatewayUrl,
                session_start_limit: { total: 1_000, remaining: 1_000, reset_after: 86_400_000, max_concurrency: 1 } });
            if (path.endsWith('/channels/' + channelId)) return Response.json({ id: channelId, guild_id: guildId, type: 0 });
            if (path.endsWith('/guilds/' + guildId + '/members/' + applicationId)) {
                return Response.json({ roles: [], joined_at: joinedAt });
            }
            if (path.endsWith('/channels/' + channelId + '/messages')) {
                const body = init?.body;
                const json = body instanceof Uint8Array ? new TextDecoder().decode(body) : String(body);
                expect(JSON.parse(json)).toMatchObject({ content: 'signed content', allowed_mentions: { parse: [] },
                    message_reference: { message_id: messageId, fail_if_not_exists: false } });
                return Response.json({ id: '144000000000000009' });
            }
            throw new Error('Unexpected provider request');
        },
    });
    const home = createAuthenticatedTestApp({ authentication: 'real' });
    const fetchHttp = globalThis.fetch;
    const address = await broker.app.listen({ host: '127.0.0.1', port: 0 });
    let worker: ReturnType<typeof startHomeDiscordGateway> = null;
    const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
        const url = new URL(String(target));
        expect(url.origin).toBe(origin);
        if (url.pathname === BROKER_STREAM_PATH) {
            const attempt = ++streamAttempts;
            const response = await fetchHttp(address + url.pathname, init);
            if (attempt === 2) retriedStream.resolve(response.status);
            if (!response.ok || !response.body) return response;
            const [body, monitor] = response.body.tee();
            void monitor.pipeTo(new WritableStream()).then(() => streamClosed.resolve(true), () => streamClosed.resolve(false));
            return new Response(body, response);
        }
        if (url.pathname === BROKER_ENTRIES_PATH_V1) brokerEntries++;
        const result = await broker.app.inject({ method: 'POST', url: url.pathname + url.search,
            headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
        const cacheControl = result.headers['cache-control'];
        return new Response(result.body, { status: result.statusCode,
            headers: typeof cacheControl === 'string' ? { 'cache-control': cacheControl } : undefined });
    });
    try {
        registerHomeBrokerRoutes(home);
        const post = (url: string, payload: object, authorization = token) => home.inject({
            method: 'POST', url, headers: { authorization: 'Bearer ' + authorization }, payload,
        });
        const status = await broker.app.inject({ method: 'POST', url: BROKER_OPERATOR_APPS_PATH,
            headers: { authorization: 'Bearer ' + submissionToken }, payload: {} });
        expect(status.statusCode).toBe(200);
        expect(status.json().operatorApps).toHaveLength(3);
        expect(status.json().operatorApps).toEqual(expect.arrayContaining([DISCORD_HOME_GATEWAY_CONTRIBUTION, slackService, fixtureService]));
        expect(providerPaths).toHaveLength(0);
        const bearerOnly = await broker.app.inject({ method: 'POST', url: BROKER_JOBS_PATH_V1 + '?facts=operatorApps&stream=discordGateway',
            headers: { authorization: 'Bearer ' + submissionToken }, payload: {} });
        expect(bearerOnly.statusCode).toBe(403);
        expect(providerPaths).toHaveLength(0);
        const authority = {
            homeId, accountId, isCurrent: () => true,
            credentials: { token, secret: randomBytes(32).toString('base64url') },
        };
        async function prepareEnrollment(service: { pluginId: string; localId: string }, authorizeOrigin: string, settings: { target?: typeof guildTarget }) {
            const attempt = await prepareInstalledBrokerOAuthEntry(authority, {
                brokerId, wrappingKey: { keyId: key.keyId, publicKey: encodeBase64(key.publicKey, 'base64url') },
                entry: { entryId: randomUUID(), entryVersion: 1, ref: { service, accountId: randomUUID() },
                    authenticationModeId: HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1, destination: null, settings },
                callbackUrl: oauthCallbackUrl, appCallbackUrl: oauthAppCallbackUrl, authorizeOrigin, configurationValues: {},
            });
            if (!attempt) throw new Error('App could not prepare the installation');
            return attempt;
        }
        async function startEnrollment(attempt: Awaited<ReturnType<typeof prepareEnrollment>>) {
            const started = await post(HOME_BROKER_ENTRIES_PATH_V1, attempt.enrollment);
            expect(started.statusCode).toBe(201);
            const link = attempt.openUrl(started.json());
            const state = link && new URL(link).searchParams.get('state');
            if (!state) throw new Error('App could not open the installation link');
            return (code: string) => broker.app.inject({
                method: 'GET', url: BROKER_OAUTH_CALLBACK_PATH_V1, query: { code, state },
            });
        }
        async function enroll(...args: Parameters<typeof prepareEnrollment>) {
            const attempt = await prepareEnrollment(...args);
            try {
                const complete = await startEnrollment(attempt);
                const callback = await complete('authorized');
                expect(callback.statusCode).toBe(303);
                expect((await post(HOME_BROKER_ENTRIES_PATH_V1, attempt.signedEntry)).json()).toMatchObject({ status: 'awaitingOAuth' });
                const activation = attempt.prepareActivation(String(callback.headers.location));
                if (!activation) throw new Error('App could not prepare activation');
                expect((await post(HOME_BROKER_ENTRIES_PATH_V1, activation, otherToken)).statusCode).toBe(403);
                if (args[0] === slackService) {
                    await db.account.update({ where: { id: accountId }, data: { plan: null } });
                }
                const answer = await post(HOME_BROKER_ENTRIES_PATH_V1, activation);
                if (args[0] === slackService) {
                    await db.account.update({ where: { id: accountId }, data: { plan: 'pro' } });
                }
                expect(answer.statusCode).toBe(201);
                expect.soft(answer.headers['cache-control']).toBe('no-store');
                expect(attempt.readCompletion(answer.json())).not.toBeNull();
                return { answer, selected: { signedEntry: attempt.signedEntry, entryDigest: attempt.entryDigest } };
            } finally {
                attempt.close();
            }
        }

        const entriesBefore = brokerEntries;
        for (const [service, origin, settings] of [
            [slackService, 'https://slack.com', {}],
            [DISCORD_HOME_GATEWAY_CONTRIBUTION, 'https://discord.com', { target: guildTarget }],
        ] as const) {
            const attempt = await prepareEnrollment(service, origin, settings);
            try {
                const refused = await post(HOME_BROKER_ENTRIES_PATH_V1, attempt.enrollment);
                expect.soft(refused.statusCode).toBe(403);
                expect.soft(refused.json()).toMatchObject({ errorCode: 'always_on_required' });
            } finally {
                attempt.close();
            }
        }
        expect.soft(brokerEntries).toBe(entriesBefore);
        await db.account.update({ where: { id: accountId }, data: { plan: 'pro' } });

        const oldSlackRoute = await resolveHomeSlackInstallationRoute({
            HAPPIER_ALWAYS_ON_SLACK_WEBHOOK_ROUTE_ID: 'broker-slack-ingress',
            HAPPIER_ALWAYS_ON_SLACK_SIGNING_SECRET: 'previous-home-signing-key',
        }, 'initialize');
        if (!oldSlackRoute) throw new Error('Legacy Slack route was not initialized');
        expect(await db.pluginWebhookCredential.count({ where: { routeId: oldSlackRoute.id } })).toBe(1);
        const slack = await enroll(slackService, 'https://slack.com', {});
        expect(slack.answer.json().installation).toEqual({
            teamId: 'T001', appId: 'A001', installerUserId: 'U001', installationAuthorizationRef: expect.any(String),
        });
        expect(slack.answer.body).not.toContain('xoxb-custodied');
        const slackRoute = await db.pluginWebhookRoute.findUniqueOrThrow({ where: { opaqueRouteId: 'broker-slack-ingress' } });
        expect(slackRoute).toMatchObject({ id: oldSlackRoute.id, currentCredentialId: null, previousCredentialId: null });
        expect(await db.pluginWebhookCredential.findMany({ where: { routeId: slackRoute.id } })).toEqual([]);
        // Happier Cloud with leftover bot values still connects Discord through the private service.
        Object.assign(process.env, {
            HAPPIER_CANONICAL_SERVER_URL: HAPPIER_CLOUD_ORIGIN, HAPPIER_ALWAYS_ON_DISCORD_APPLICATION_ID: applicationId,
            HAPPIER_ALWAYS_ON_DISCORD_BOT_TOKEN: 'leftover-bot-token', HAPPIER_ALWAYS_ON_DISCORD_CLIENT_SECRET: 'leftover-secret',
        });
        const installed = await enroll(DISCORD_HOME_GATEWAY_CONTRIBUTION, 'https://discord.com', { target: guildTarget });
        const { installerUserId, ...binding } = installed.answer.json().installation;
        expect(installerUserId).toBe(installer);
        const installation = PluginWebhookEndpointSetupV1Schema.parse({ kind: 'discordSharedInstallationV1', ...binding });
        if (installation.kind !== 'discordSharedInstallationV1' || installation.scope.kind !== 'guildChannel') {
            throw new Error('Expected the Home proof for the OAuth-selected guild channel');
        }
        const { scope } = installation;
        expect(installation).toMatchObject({ applicationId, scope: { ...guildTarget, guildJoinedAtMs: Date.parse(joinedAt) } });
        expect(installed.answer.body).not.toContain('discord-user-token');

        // The Computer and its installed release exist before this connected-account gesture.
        const installationId = 'guild-computer-installation';
        const materialization = { machineId: 'guild-computer', materializationId: 'guild-installed-plugin',
            pluginId: DISCORD_HOME_GATEWAY_CONTRIBUTION.pluginId };
        const pluginVersion = discordManifest.version;
        const archiveDigestSha256 = 'sha256:' + 'a'.repeat(64);
        await db.machine.create({ data: { id: materialization.machineId, accountId, metadata: '{}', installationId,
            pluginMaterializationRevision: 1n, operationProtocolCapabilities: { pluginWebhookClaim: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1 } });
        await db.accountPluginIntent.create({ data: { accountId, pluginId: materialization.pluginId, desiredVersion: pluginVersion, enabled: true, writableCollections: [] } });
        await db.accountPluginRelease.create({ data: { accountId, pluginId: materialization.pluginId, version: pluginVersion,
            archiveDigestSha256, normalizedManifest: discordManifest, collectionContracts: [], uiSlots: [] } });
        await db.pluginMachineMaterialization.create({ data: { ...materialization, accountId, serverIdentityId: homeId,
            version: pluginVersion, sourceClass: 'registryPackage', portableRelease: true, archiveDigestSha256,
            uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: new Date() } });
        const webhook = PluginWebhookContributionV1Schema.parse(discordManifest.contributes?.webhooks?.find(
            ({ id }) => id === DISCORD_HOME_GATEWAY_CONTRIBUTION.localId,
        ));
        if (!('handlerAction' in webhook)) throw new Error('Expected the Discord delivery Action');
        const endpoint = await ensurePluginWebhookEndpointV1({
            accountId, authorizeSharedInstallation: authorizeSharedInstallationV1, publicBaseUrl: 'https://home.example.test',
            contribution: { ...DISCORD_HOME_GATEWAY_CONTRIBUTION, routingKind: 'providerInstallation',
                handlerActionLocalId: webhook.handlerAction.localId, verifierKind: DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1 },
            target: { materialization, machineInstallationId: installationId, pluginVersion },
            input: { webhookContribution: DISCORD_HOME_GATEWAY_CONTRIBUTION, targetMaterialization: materialization,
                sourceInstanceId: 'channels.connection.guild', idempotencyKey: 'discord-guild-installation', setup: installation },
        });
        worker = startHomeDiscordGateway({ env: process.env, role: 'worker' });
        expect(worker).not.toBeNull();
        const delivery = await vi.waitFor(async () => {
            const found = await db.pluginWebhookDelivery.findFirst({ where: { endpointId: endpoint.webhookEndpointId } });
            expect(found).toMatchObject({ accountId, state: 'queued', verifierKind: DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1 });
            return found!;
        }, { timeout: 5000 });
        const sealed = StoredPluginWebhookDeliveryContentV1Schema.parse(delivery.payload);
        if (sealed.t !== 'encrypted') throw new Error('Expected delivery encrypted to the Home Account');
        const plaintext = openBoxBundleWithSecretKey({ bundle: decodeBase64(sealed.c, 'base64'), recipientSecretKey: contentKey.secretKey });
        if (!plaintext) throw new Error('The receiving Account could not open the delivery');
        const delivered = PluginWebhookDeliveryContentV1Schema.parse(JSON.parse(new TextDecoder().decode(plaintext)));
        expect(delivered.verified.providerDeliveryId).toBe('discord:message:' + messageId);
        const observation = z.object({ observation: z.object({ message: z.object({ id: z.string() }) }) }).parse(
            JSON.parse(new TextDecoder().decode(decodeBase64(delivered.rawBodyBase64, 'base64'))),
        );

        const actionId = formatQualifiedPluginActionId({
            pluginId: DISCORD_HOME_GATEWAY_CONTRIBUTION.pluginId, localId: DISCORD_CHANNEL_ACTION_IDS.messageDeliver,
        });
        const request = { name: 'sendMessage', channelId: scope.channelId, message: { content: 'signed content', allowed_mentions: { parse: [] },
            message_reference: { message_id: observation.observation.message.id, fail_if_not_exists: false } } };
        const intent = { applicationId: installation.applicationId, scope, sourceInstanceId: delivery.endpointSourceInstanceId, request };
        const sign = async (input: typeof intent) => {
            const signed = await prepareInstalledBrokerPress(authority, {
                brokerId, proofLifetimeMs, actionId, entries: [installed.selected], input,
            });
            if (!signed) throw new Error('App could not prepare the reply');
            return signed;
        };
        const signed = await sign(intent);
        const callsBeforeReply = providerPaths.length;
        const { entry } = installed.selected.signedEntry;
        const replacement = await prepareInstalledBrokerOAuthEntry(authority, {
            brokerId, wrappingKey: { keyId: key.keyId, publicKey: encodeBase64(key.publicKey, 'base64url') },
            entry: { entryId: entry.entryId, entryVersion: entry.entryVersion + 1, ref: entry.ref,
                authenticationModeId: entry.authenticationModeId, destination: entry.destination, settings: entry.settings },
            callbackUrl: oauthCallbackUrl, appCallbackUrl: oauthAppCallbackUrl, authorizeOrigin: 'https://discord.com',
            configurationValues: {},
        });
        if (!replacement) throw new Error('App could not prepare the replacement entry');
        try {
            expect((await post(HOME_BROKER_ENTRIES_PATH_V1, replacement.enrollment)).statusCode).toBe(403);
            const replacementPress = await prepareInstalledBrokerPress(authority, {
                brokerId, proofLifetimeMs, actionId, entries: [replacement], input: intent,
            });
            if (!replacementPress) throw new Error('App could not prepare a reply with the replacement entry');
            expect((await post(HOME_BROKER_JOBS_PATH_V1, replacementPress)).statusCode).toBe(403);
        } finally {
            replacement.close();
        }
        expect((await post(HOME_BROKER_JOBS_PATH_V1, signed, otherToken)).statusCode).toBe(403);
        expect((await post(HOME_BROKER_JOBS_PATH_V1, { ...signed, input: { ...intent, request: { ...request, channelId: installer } } })).statusCode).toBe(403);
        const outside = await sign({ ...intent, scope: { ...scope, guildId: otherGuildId } });
        expect((await post(HOME_BROKER_JOBS_PATH_V1, outside)).json()).toMatchObject({ errorCode: 'discord_target_not_installed' });
        expect(providerPaths).toHaveLength(callsBeforeReply);

        const sent = await post(HOME_BROKER_JOBS_PATH_V1, signed);
        expect(sent.json()).toMatchObject({ ok: true, result: { kind: 'answered', status: 200, body: { id: '144000000000000009' } } });
        expect((await post(HOME_BROKER_JOBS_PATH_V1, signed)).json()).toEqual(sent.json());
        expect(providerPaths.filter(path => path.endsWith('/messages'))).toHaveLength(1);
        expect(sent.body).not.toContain('discord-bot-token');

        const withdrawal = await prepareInstalledBrokerWithdrawal(authority, {
            brokerId, proofLifetimeMs, entry: installed.selected,
            wrappingKey: { keyId: key.keyId, publicKey: encodeBase64(key.publicKey, 'base64url') },
        });
        if (!withdrawal) throw new Error('App could not prepare withdrawal');
        expect((await post(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, withdrawal)).statusCode).toBe(200);
        await expect(streamClosed.promise).resolves.toBe(true);
        await expect(gatewayClosed.promise).resolves.toMatchObject({ kind: 'local' });
        const retryStatus = await retriedStream.promise;
        expect.soft(retryStatus).toBe(403);
        if (retryStatus === 200) await reopenedGateway.promise;
        expect.soft(gatewayConnections - 1).toBe(0);
        await worker?.stop();
        worker = null;
        const callsAfterReply = providerPaths.length;
        expect((await post(HOME_BROKER_JOBS_PATH_V1, await sign(intent))).json()).toMatchObject({ errorCode: 'broker_credential_withdrawn' });
        expect(providerPaths).toHaveLength(callsAfterReply);

        const held = await prepareEnrollment(DISCORD_HOME_GATEWAY_CONTRIBUTION, 'https://discord.com', { target: guildTarget });
        try {
            const complete = await startEnrollment(held);
            const callback = complete('hold-exchange');
            try {
                await Promise.race([exchangeStarted.promise, callback.then(() => { throw new Error('Callback finished before the hold'); })]);
                const remove = await prepareInstalledBrokerWithdrawal(authority, {
                    brokerId, proofLifetimeMs, entry: held,
                    wrappingKey: { keyId: key.keyId, publicKey: encodeBase64(key.publicKey, 'base64url') },
                });
                expect(remove).toBeDefined();
                expect((await post(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, remove!)).statusCode).toBe(200);
            } finally {
                releaseExchange.resolve();
            }
            const refused = await callback;
            expect(refused.statusCode).toBe(303);
            const activation = held.prepareActivation(String(refused.headers.location));
            if (!activation) throw new Error('App could not read the return after the withdrawal');
            const activated = await post(HOME_BROKER_ENTRIES_PATH_V1, activation);
            expect(activated.statusCode).toBe(403);
            expect(activated.json()).toMatchObject({ errorCode: 'oauth_state_unavailable' });
        } finally {
            held.close();
        }

        const synthetic = await enroll(fixtureService, 'https://oauth.fixture.example', {});
        const press = await prepareInstalledBrokerPress(authority, {
            brokerId, proofLifetimeMs, actionId: fixtureAction, entries: [synthetic.selected], input: 'signed fixture',
        });
        expect(press).toBeDefined();
        const effect = await post(HOME_BROKER_JOBS_PATH_V1, press!);
        expect(effect.json()).toEqual({ ok: true, result: { key: 'allowed', input: 'signed fixture', effect: 1 } });
        expect((await post(HOME_BROKER_JOBS_PATH_V1, press!)).json()).toEqual(effect.json());

        const open = () => fetchHttp(address + BROKER_STREAM_PATH, {
            method: 'POST', signal: AbortSignal.timeout(8_000),
            headers: { authorization: 'Bearer ' + submissionToken, 'content-type': 'application/json' },
            body: JSON.stringify(fixtureService),
        });
        const stream = await open();
        expect(stream.status).toBe(200);
        const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
        const readEvent = async (active: typeof reader) => {
            let buffer = '';
            while (!buffer.includes('\n')) {
                const { done, value } = await active.read();
                if (done) throw new Error('Fixture stream closed before delivery');
                buffer += value;
            }
            expect(buffer).toBe('{"event":"accepted"}\n');
        };
        try {
            await readEvent(reader);
            const replacement = await open();
            const nextReader = replacement.body!.pipeThrough(new TextDecoderStream()).getReader();
            try {
                expect(replacement.status).toBe(200);
                expect((await reader.read()).done).toBe(true);
                await readEvent(nextReader);
                const remove = await prepareInstalledBrokerWithdrawal(authority, {
                    brokerId, proofLifetimeMs, entry: synthetic.selected,
                    wrappingKey: { keyId: key.keyId, publicKey: encodeBase64(key.publicKey, 'base64url') },
                });
                expect(remove).toBeDefined();
                expect((await post(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, remove!)).statusCode).toBe(200);
                expect((await nextReader.read()).done).toBe(true);
            } finally {
                await nextReader.cancel();
            }
        } finally {
            await reader.cancel();
        }
    } finally {
        releaseExchange.resolve();
        await worker?.stop();
        relay.mockRestore();
        await home.close();
        await broker.close();
        await database.close();
        await storage.close();
    }
}, 120_000);
