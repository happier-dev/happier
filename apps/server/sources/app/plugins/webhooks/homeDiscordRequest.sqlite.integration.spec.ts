import { randomUUID } from 'node:crypto';

import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';
import { DISCORD_HOME_GATEWAY_CONTRIBUTION } from '@happier-dev/plugins-channel-discord/home-gateway';
import { PLUGIN_MANIFEST as DISCORD_MANIFEST } from '@happier-dev/plugins-channel-discord/manifest';
import { DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1, PluginWebhookContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/webhooks';
import type { PluginWebhookDiscordInstallationScopeV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerPluginWebhookDaemonRoutes } from '@/app/api/routes/plugins/webhooks/registerPluginWebhookDaemonRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { ensurePluginWebhookEndpointV1, revokePluginWebhookEndpointV1 } from './endpointStore';
import { ensureDiscordGatewayWebhookRouteV1 } from './routeStore';
import { discordProviderInstallationIdV1 } from './routingKind';
import { authorizeSharedInstallationV1, issueSharedInstallationAuthorizationV1 } from './sharedInstallationAuthorization';

const applicationId = '144000000000000000';
const botUserId = '144000000000000005';
const token = 'fixture-home-bot-token';
const env = {
    HAPPIER_FEATURE_PLUGINS__ENABLED: '1',
    HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1',
    HAPPIER_ALWAYS_ON_DISCORD_APPLICATION_ID: applicationId,
    HAPPIER_ALWAYS_ON_DISCORD_BOT_TOKEN: token,
};
const plans = JSON.stringify({
    v: 1, graceDays: 0, teams: null, supporter: null,
    plans: [{ id: 'pro', name: 'Pro', prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }], limits: {
        sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null, pinnedSessions: null,
        artifactStorageBytes: null, includedManagedServers: 3, includedServerMonitors: 25,
    } }],
    alwaysOn: { planId: 'pro', managedServers: { polarProductId: randomUUID(), amountMinor: 400 },
        serverMonitors: { polarProductId: randomUUID(), amountMinor: 900 } },
});

const joinedAt = '2026-12-01T10:00:00.000Z';
const alice = { guildId: '201', channelId: '301' };
const bob = { guildId: '202', channelId: '302' };
const aliceOtherChannelId = '303';
const aliceThreadId = '401';
const alicePrivateThreadId = '402';
const aliceOtherThreadId = '403';
const aliceMessageId = '501';
const attachmentId = '601';
const guildScope = (target: typeof alice): PluginWebhookDiscordInstallationScopeV1 =>
    ({ kind: 'guildChannel', ...target, guildJoinedAtMs: Date.parse(joinedAt) });
const message = { content: 'Done.', allowed_mentions: { parse: [] as [] } };

/** The one bot, in both servers and in both people's direct messages, as Discord answers it. */
function discord() {
    const joined = new Map([[alice.guildId, joinedAt], [bob.guildId, joinedAt]]);
    const channels: Record<string, Record<string, unknown>> = {
        [alice.channelId]: { id: alice.channelId, type: 0, guild_id: alice.guildId, name: 'alice' },
        [aliceOtherChannelId]: { id: aliceOtherChannelId, type: 0, guild_id: alice.guildId, name: 'alice-private' },
        [aliceThreadId]: { id: aliceThreadId, type: 11, guild_id: alice.guildId, parent_id: alice.channelId, name: 'thread' },
        [alicePrivateThreadId]: { id: alicePrivateThreadId, type: 12, guild_id: alice.guildId, parent_id: alice.channelId, name: 'private thread' },
        [aliceOtherThreadId]: { id: aliceOtherThreadId, type: 11, guild_id: alice.guildId, parent_id: aliceOtherChannelId, name: 'elsewhere' },
        [bob.channelId]: { id: bob.channelId, type: 0, guild_id: bob.guildId, name: 'bob' },
        701: { id: '701', type: 1, recipients: [{ id: '801' }] },
        702: { id: '702', type: 1, recipients: [{ id: '802' }] },
    };
    const sent: Array<Readonly<{ path: string; body: unknown }>> = [];
    let nextAnswer: Readonly<{ status: number; body: unknown }> | null = null;
    const answer = (path: string, method: string, body: unknown): Readonly<{ status: number; body: unknown }> => {
        const member = /^\/guilds\/(\d+)\/members\/(\d+)$/u.exec(path);
        if (member) return { status: 200, body: { user: { id: member[2], username: 'member' }, roles: [],
            joined_at: member[2] === botUserId ? joined.get(member[1]!) : '2026-11-01T00:00:00.000Z' } };
        if (path === '/users/@me') return { status: 200, body: { id: botUserId, bot: true, username: 'Happier', mfa_enabled: true } };
        if (path === '/oauth2/applications/@me') return { status: 200, body: { id: applicationId, flags: 0, owner: { id: '1', username: 'operator' } } };
        if (nextAnswer) { const once = nextAnswer; nextAnswer = null; return once; }
        if (method === 'POST') {
            sent.push({ path, body });
            return { status: 200, body: path.endsWith('/threads')
                ? { id: '499', type: 11, parent_id: path.split('/')[2] } : { id: '599', channel_id: path.split('/')[2] } };
        }
        const list = /^\/guilds\/(\d+)\/(channels|threads\/active)$/u.exec(path);
        if (list) {
            const inGuild = Object.values(channels).filter(channel => channel.guild_id === list[1]);
            return { status: 200, body: list[2] === 'channels' ? inGuild.filter(channel => channel.type === 0)
                : { threads: inGuild.filter(channel => channel.type === 11), members: [{ id: '1' }] } };
        }
        if (/^\/guilds\/\d+\/roles$/u.test(path)) return { status: 200, body: [{ id: '1', permissions: '8' }] };
        const native = /^\/channels\/(\d+)\/messages\/(\d+)$/u.exec(path);
        if (native) return { status: 200, body: { id: native[2], channel_id: native[1], attachments: [{ id: attachmentId, filename: 'a.txt', size: 5,
            content_type: 'text/plain', url: `https://cdn.discordapp.com/attachments/${native[1]}/${attachmentId}/a.txt` }] } };
        const channel = channels[/^\/channels\/(\d+)$/u.exec(path)?.[1] ?? ''];
        return channel ? { status: 200, body: channel } : { status: 404, body: { message: 'Unknown Channel' } };
    };
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.origin === 'https://cdn.discordapp.com') {
            expect(new Headers(init?.headers).has('authorization')).toBe(false);
            return new Response('hello');
        }
        expect(url.origin).toBe('https://discord.com');
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bot ${token}`);
        const body = init?.body ? JSON.parse(await new Response(init.body).text()) as unknown : undefined;
        const { status, body: answered } = answer(url.pathname.replace('/api/v10', ''), init?.method ?? 'GET', body);
        return Response.json(answered, { status });
    });
    return { fetch, sent, joined, answerOnce: (status: number, body: unknown) => { nextAnswer = { status, body }; } };
}

const targetMaterialization = { machineId: 'fixture-machine', materializationId: 'fixture-materialization', pluginId: DISCORD_HOME_GATEWAY_CONTRIBUTION.pluginId };

/** A person who approved the Home's bot for `scope`, with the endpoint their connection keeps. */
async function connect(scope: PluginWebhookDiscordInstallationScopeV1) {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
    const sourceInstanceId = `channels.connection.${randomUUID()}`;
    const route = (await ensureDiscordGatewayWebhookRouteV1(DISCORD_HOME_GATEWAY_CONTRIBUTION))!;
    const installationAuthorizationRef = await issueSharedInstallationAuthorizationV1({ accountId: account.id, routeId: route.routeId,
        providerInstallationId: discordProviderInstallationIdV1(applicationId, scope) }, new Date(Date.now() + 60_000));
    const contribution = PluginWebhookContributionV1Schema.parse(
        DISCORD_MANIFEST.contributes?.webhooks?.find(({ id }) => id === DISCORD_HOME_GATEWAY_CONTRIBUTION.localId));
    if (!('handlerAction' in contribution)) throw new Error('Expected the Discord Gateway delivery Action');
    const endpoint = await ensurePluginWebhookEndpointV1({ accountId: account.id, authorizeSharedInstallation: authorizeSharedInstallationV1,
        publicBaseUrl: 'https://happier.example',
        contribution: { ...DISCORD_HOME_GATEWAY_CONTRIBUTION, routingKind: 'providerInstallation',
            handlerActionLocalId: contribution.handlerAction.localId, verifierKind: DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1 },
        target: { materialization: targetMaterialization, machineInstallationId: 'fixture-installation', pluginVersion: DISCORD_MANIFEST.version },
        input: { webhookContribution: DISCORD_HOME_GATEWAY_CONTRIBUTION, targetMaterialization, sourceInstanceId,
            idempotencyKey: `ensure-${randomUUID()}`,
            setup: { kind: 'discordSharedInstallationV1', applicationId, scope, installationAuthorizationRef } },
    });
    return { accountId: account.id, sourceInstanceId, scope, revoke: () => revokePluginWebhookEndpointV1({ accountId: account.id,
        webhookEndpointId: endpoint.webhookEndpointId, expectedRevision: endpoint.revision, idempotencyKey: `revoke-${randomUUID()}` }) };
}

type Connected = Pick<Awaited<ReturnType<typeof connect>>, 'accountId' | 'sourceInstanceId' | 'scope'>;

async function ask(from: Connected | Pick<Connected, 'accountId'>, request: Record<string, unknown>, callerPluginId: string = targetMaterialization.pluginId) {
    const app = createAuthenticatedTestApp();
    registerPluginWebhookDaemonRoutes(app, {
        claim: vi.fn(), renew: vi.fn(), complete: vi.fn(), fail: vi.fn(), checkCorrespondence: vi.fn(), convergeTarget: vi.fn(),
        // The signed machine proof and the plugin's own admission are the route family's existing owners.
        verifyPublisher: async () => ({ machineId: targetMaterialization.machineId, installationId: 'fixture-installation' }),
        authenticateCaller: async ({ caller }) => ({ pluginId: caller.pluginId }),
    }, env);
    try {
        return await app.inject({ method: 'POST', url: '/v1/plugins/webhooks/endpoints/discord-request',
            headers: { 'x-test-user-id': from.accountId },
            payload: { caller: { ...targetMaterialization, pluginId: callerPluginId },
                input: { applicationId, request, ...('scope' in from ? { sourceInstanceId: from.sourceInstanceId, scope: from.scope } : {}) } } });
    } finally {
        await app.close();
    }
}

describe('requests through the Home Discord bot', () => {
    let harness: LightSqliteHarness;
    let provider: ReturnType<typeof discord>;
    let a: Awaited<ReturnType<typeof connect>>;
    let b: Awaited<ReturnType<typeof connect>>;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-home-discord-request-', initEncrypt: true });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });
    beforeEach(async () => {
        harness.resetEnv(env);
        provider = discord();
        vi.stubGlobal('fetch', provider.fetch);
        await db.pluginWebhookEndpoint.deleteMany();
        a = await connect(guildScope(alice));
        b = await connect(guildScope(bob));
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    const refused = { kind: 'unavailable', code: 'discord_target_not_installed' };

    it('answers each person in their own channel and its threads', async () => {
        expect((await ask(a, { name: 'sendMessage', channelId: alice.channelId, message })).json())
            .toEqual({ kind: 'answered', status: 200, body: { id: '599', channel_id: alice.channelId } });
        expect((await ask(a, { name: 'sendMessage', channelId: aliceThreadId, message })).json()).toMatchObject({ kind: 'answered', status: 200 });
        expect((await ask(a, { name: 'sendMessage', channelId: alicePrivateThreadId, message })).json()).toMatchObject({ kind: 'answered', status: 200 });
        expect((await ask(b, { name: 'createThread', channelId: bob.channelId, threadName: 'Report' })).json()).toMatchObject({ kind: 'answered', status: 200 });
        expect(provider.sent.map(({ path }) => path)).toEqual([`/channels/${alice.channelId}/messages`,
            `/channels/${aliceThreadId}/messages`, `/channels/${alicePrivateThreadId}/messages`, `/channels/${bob.channelId}/threads`]);
    });

    it('never reaches another person\'s server or another channel of the same server', async () => {
        for (const [from, channelId] of [[b, alice.channelId], [b, aliceThreadId], [a, aliceOtherChannelId], [a, aliceOtherThreadId], [a, '702']] as const) {
            for (const request of [
                { name: 'sendMessage', channelId, message }, { name: 'createThread', channelId, threadName: 'x' }, { name: 'readChannel', channelId },
                { name: 'readMessage', channelId, messageId: aliceMessageId },
                { name: 'readAttachment', channelId, messageId: aliceMessageId, attachmentId },
            ]) expect((await ask(from, request)).json()).toEqual(refused);
        }
        for (const name of ['readGuildChannels', 'readGuildThreads', 'readGuildRoles'] as const) {
            expect((await ask(b, { name, guildId: alice.guildId })).json()).toEqual(refused);
        }
        expect((await ask(b, { name: 'readGuildMember', guildId: alice.guildId, userId: '1' })).json()).toEqual(refused);
        expect(provider.sent).toEqual([]);
    });

    it('does not take another person\'s installation or connection for its own', async () => {
        const request = { name: 'sendMessage', channelId: alice.channelId, message } as const;
        const unavailable = { kind: 'unavailable', code: 'endpoint_unavailable' };
        expect((await ask({ ...b, scope: a.scope }, request)).json()).toEqual(unavailable);
        expect((await ask({ ...b, sourceInstanceId: a.sourceInstanceId, scope: a.scope }, request)).json()).toEqual(unavailable);
        expect((await ask(a, request, 'happier.channel.telegram')).json()).toEqual(unavailable);
        expect(provider.fetch).not.toHaveBeenCalled();
    });

    it('lists only what the installation covers and nothing about the operator', async () => {
        expect((await ask(a, { name: 'listGuilds' })).json()).toMatchObject({ body: [{ id: alice.guildId }] });
        expect((await ask(a, { name: 'readGuildChannels', guildId: alice.guildId })).json().body.map((c: { id: string }) => c.id)).toEqual([alice.channelId]);
        expect((await ask(a, { name: 'readGuildThreads', guildId: alice.guildId })).json().body)
            .toEqual({ threads: [expect.objectContaining({ id: aliceThreadId })] });
    });

    it.each([
        ['a private Broker owns the Discord credential', { HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: 'https://private-broker.test' }],
        ['the Home is Happier Cloud', { HAPPIER_CANONICAL_SERVER_URL: HAPPIER_CLOUD_ORIGIN }],
    ])('returns a typed refusal when %s', async (_case, deployment) => {
        harness.resetEnv({ ...env, HAPPIER_PLANS__CONFIG: plans, ...deployment });
        const answer = await ask({ accountId: a.accountId }, { name: 'readBot' });
        expect(answer.json()).toEqual({ kind: 'unavailable', code: 'endpoint_unavailable' });
        expect(provider.fetch).not.toHaveBeenCalled();
    });

    it('says who the bot is before a connection has its endpoint, and nothing else', async () => {
        const setup = { accountId: a.accountId };
        expect((await ask(setup, { name: 'readApplication' })).json().body).toEqual({ id: applicationId, flags: 0 });
        expect((await ask(setup, { name: 'readBot' })).json().body).toEqual({ id: botUserId, bot: true, username: 'Happier' });
        for (const request of [{ name: 'listGuilds' }, { name: 'readChannel', channelId: alice.channelId },
            { name: 'sendMessage', channelId: alice.channelId, message }]) expect((await ask(setup, request)).statusCode).toBe(400);
        expect((await ask(setup, { name: 'readBot' }, 'happier.channel.telegram')).json()).toMatchObject({ kind: 'unavailable' });
        harness.resetEnv({ ...env, HAPPIER_PLANS__CONFIG: plans });
        await db.account.update({ where: { id: a.accountId }, data: { plan: null } });
        expect((await ask(setup, { name: 'readBot' })).json()).toEqual({ kind: 'unavailable', code: 'always_on_required' });
    });

    it('reads a file only from a message of the allowed channel, never from an address the plugin names', async () => {
        const file = { name: 'readAttachment', channelId: alice.channelId, messageId: aliceMessageId, attachmentId };
        expect((await ask(a, file)).json()).toEqual({ kind: 'attachment', base64: Buffer.from('hello').toString('base64') });
        expect((await ask(a, { ...file, attachmentId: '602' })).json()).toMatchObject({ kind: 'answered', status: 404 });
        expect((await ask(a, { ...file, url: 'https://example.com/file' })).statusCode).toBe(400);
        // A forward would copy a message out of any channel the shared bot sees.
        expect((await ask(a, { name: 'sendMessage', channelId: alice.channelId,
            message: { ...message, message_reference: { type: 1, message_id: '1', channel_id: bob.channelId } } })).statusCode).toBe(400);
    });

    it('keeps a direct-message connection to the one person who approved it', async () => {
        const direct = await connect({ kind: 'directMessage', userId: '801' });
        expect((await ask(direct, { name: 'sendMessage', channelId: '701', message })).json()).toMatchObject({ kind: 'answered', status: 200 });
        for (const channelId of ['702', alice.channelId]) {
            expect((await ask(direct, { name: 'sendMessage', channelId, message })).json()).toEqual(refused);
        }
        expect((await ask(direct, { name: 'listGuilds' })).json()).toMatchObject({ body: [] });
        expect((await ask(direct, { name: 'readGuildRoles', guildId: alice.guildId })).json()).toEqual(refused);
    });

    it('hands Discord\'s own wait through unchanged', async () => {
        const limited = { message: 'You are being rate limited.', retry_after: 3.5, global: false };
        provider.answerOnce(429, limited);
        expect((await ask(a, { name: 'sendMessage', channelId: alice.channelId, message })).json()).toEqual({ kind: 'answered', status: 429, body: limited });
    });

    it('stops at the next request once access is withdrawn', async () => {
        const send = { name: 'sendMessage', channelId: alice.channelId, message } as const;
        provider.answerOnce(403, { code: 50001, message: 'Missing Access' });
        expect((await ask(a, { name: 'readChannel', channelId: alice.channelId })).json()).toEqual(refused);

        // Removed from the server and added again for someone else: the old approval no longer counts.
        provider.joined.set(alice.guildId, '2026-12-20T10:00:00.000Z');
        expect((await ask(a, send)).json()).toEqual(refused);
        provider.joined.set(alice.guildId, joinedAt);

        await db.account.update({ where: { id: a.accountId }, data: { plan: null } });
        harness.resetEnv({ ...env, HAPPIER_PLANS__CONFIG: plans });
        expect((await ask(a, send)).json()).toEqual({ kind: 'unavailable', code: 'always_on_required' });
        harness.resetEnv(env);

        await a.revoke();
        expect((await ask(a, send)).json()).toEqual({ kind: 'unavailable', code: 'endpoint_unavailable' });
        harness.resetEnv({ ...env, HAPPIER_ALWAYS_ON_DISCORD_APPLICATION_ID: '144000000000000099' });
        expect((await ask(b, { name: 'listGuilds' })).json()).toEqual({ kind: 'unavailable', code: 'endpoint_unavailable' });
        expect(provider.sent).toEqual([]);
    });
});
