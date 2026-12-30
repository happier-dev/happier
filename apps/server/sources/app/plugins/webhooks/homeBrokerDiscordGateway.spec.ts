import { HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { randomBytes } from 'node:crypto';

import type { PluginWebSocketClose, PluginWebSocketConnection } from '@happier-dev/cli-common/plugins/http';
import { BROKER_OAUTH_CALLBACK_PATH_V1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { expect, it, vi } from 'vitest';

import * as discord from '@happier-dev/plugins-channel-discord/home-gateway';

import { discordGatewayFrameSchema } from './discordGatewayDispatch';

import { runHomeBrokerDiscordGateway } from './runHomeBrokerDiscordGateway';
import * as logging from '@/utils/logging/log';
import { readHostedBrokerOperatorApps } from './readHostedBrokerOperatorApps';
import { readHostedBrokerContributions } from '@/app/plugins/readHostedBrokerContributions';

import { createPrivateDeploymentBroker } from '@/app/deployments/privateBroker/privateDeploymentBroker';
import { createBrokerTestDatabase } from '@/app/deployments/privateBroker/privateBroker.testFixture';
import { BROKER_STREAM_PATH, readBrokerStreamInstallations } from '@/app/deployments/privateBroker/privateBrokerStream';
import { connectPrivateBrokerStore } from '@/app/deployments/privateBroker/privateBrokerStore';

const { DISCORD_HOME_GATEWAY_CONTRIBUTION } = discord;
const applicationId = '144000000000000000';
const discordEnv = {
    HAPPIER_ALWAYS_ON_DISCORD_APPLICATION_ID: applicationId,
    HAPPIER_ALWAYS_ON_DISCORD_BOT_TOKEN: 'fixture-token',
    HAPPIER_ALWAYS_ON_DISCORD_CLIENT_SECRET: 'fixture-secret',
};

it('reads a Home’s completed Discord scopes in one statement for two and twenty entries', async () => {
    const database = await createBrokerTestDatabase();
    const store = await connectPrivateBrokerStore(database.url);
    const installerUserId = '144000000000000001';
    const guildId = '144000000000000002';
    const channelId = '144000000000000003';
    const guildJoinedAtMs = 1710000000000;
    const scope = { kind: 'guildChannel' as const, guildId, channelId, guildJoinedAtMs };
    const envelope = { keyId: 'key', ciphertext: 'sealed' };
    const loader = readHostedBrokerContributions([], { operatorApps: readHostedBrokerOperatorApps(discordEnv) });
    const stream = (await loader.readStream(DISCORD_HOME_GATEWAY_CONTRIBUTION))!;
    const read = (homeId: string) => readBrokerStreamInstallations(
        store.pool, { homeId, brokerId: 'broker', contribution: DISCORD_HOME_GATEWAY_CONTRIBUTION }, stream,
    );
    const query = vi.spyOn(store.pool, 'query');
    const add = (count: number, homeId: string, brokerId: string, withdrawn = false, activated = true) => store.pool.query(`
        INSERT INTO broker_credential_binding (resource_id, revision, scope, target, signing_public_key, envelope, entry_digest, withdrawn)
        SELECT 'entry-' || n, 1, $3::jsonb, $4::jsonb, 'owner', $5::jsonb, 'digest-' || n, $6
        FROM generate_series($1::int, $2::int) AS n
    `, [count, count, { brokerId, homeId, authenticationModeId: HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1, ref: { service: DISCORD_HOME_GATEWAY_CONTRIBUTION } },
        { kind: 'entry', oauth: activated ? 'connected' : 'waiting', installation: { applicationId, installerUserId, scope: { ...scope, channelId: String(BigInt(channelId) + BigInt(count - 1)) } } },
        envelope, withdrawn]);
    try {
        await add(1, 'home-a', 'broker');
        await add(2, 'home-a', 'broker');
        await add(21, 'home-a', 'broker', true);
        await add(22, 'home-b', 'broker');
        await add(23, 'home-a', 'broker', false, false);
        await add(24, 'home-a', 'another-broker');
        query.mockClear();

        const opened = await read('home-a');
        expect(query).toHaveBeenCalledTimes(1);
        expect(opened.size).toBe(2);

        for (let count = 3; count <= 20; count++) await add(count, 'home-a', 'broker');
        query.mockClear();
        const expanded = await read('home-a');
        expect(query).toHaveBeenCalledTimes(1);
        expect(expanded.size).toBe(20);

        const other = await read('home-b');
        expect(other.size).toBe(1);
        expect([...other].some(id => expanded.has(id))).toBe(false);
    } finally {
        query.mockRestore();
        await store.close();
        await database.close();
    }
}, 30_000);

it('streams only the receiving Home’s approved scope and finishes both streams with Discord’s terminal outcome', async () => {
    const database = await createBrokerTestDatabase();
    const store = await connectPrivateBrokerStore(database.url);
    const recipient = await createXWingDraft11Recipient(randomBytes(32));
    const botUser = '144000000000000001';
    const userA = '144000000000000002';
    const userB = '144000000000000003';
    const withdrawnUser = '144000000000000004';
    const wrongGuildId = '144000000000000005';
    const wrongGuildChannel = '144000000000000006';
    const channelId = '144000000000000007';
    const now = new Date().toISOString();
    const sockets: ReturnType<typeof Promise.withResolvers<PluginWebSocketClose>>[] = [];
    const submissions = ['home-a', 'home-b'].map(homeId => ({ homeId, token: randomBytes(32).toString('base64url') }));
    const broker = await createPrivateDeploymentBroker({
        brokerId: 'broker', databaseUrl: database.url,
        key: { keyId: 'broker-key', publicKey: recipient.publicKey, privateKey: recipient.secretKey },
        proofLifetimeMs: 55_000, submissionTokens: submissions,
        oauthCallbackUrl: 'https://broker.example.test' + BROKER_OAUTH_CALLBACK_PATH_V1,
        oauthAppCallbackUrl: 'https://app.example.test/oauth/connected-account/callback',
        resolveProviderAddresses: async () => ['1.1.1.1'],
        async fetchProvider(target) {
            const path = new URL(String(target)).pathname;
            if (path.endsWith('/oauth2/applications/@me')) return Response.json({ id: applicationId, flags: 0 });
            if (path.endsWith('/users/@me')) return Response.json({ id: botUser, bot: true, username: 'Happier' });
            if (path.endsWith('/gateway/bot')) return Response.json({ url: 'wss://gateway.discord.gg',
                session_start_limit: { total: 1_000, remaining: 1_000, reset_after: 86_400_000, max_concurrency: 1 } });
            if (path.endsWith('/channels/' + channelId)) return Response.json({ id: channelId, type: 1 });
            if (path.endsWith('/channels/' + wrongGuildChannel)) return Response.json({ id: wrongGuildChannel, guild_id: wrongGuildId, type: 0 });
            if (path.endsWith('/members/' + botUser)) return Response.json({ roles: [], joined_at: now });
            return new Response(null, { status: 404 });
        },
        operatorApps: readHostedBrokerOperatorApps(discordEnv),
        async openOperatorWebSocket(_input, options) {
            const socket = Promise.withResolvers<PluginWebSocketClose>();
            const { promise: closed, resolve: close } = socket;
            sockets.push(socket);
            const frames = [
                { op: 10, d: { heartbeat_interval: 120_000 } },
                { op: 0, s: 1, t: 'READY', d: { session_id: 'fixture', resume_gateway_url: 'wss://gateway.discord.gg' } },
                ...[withdrawnUser, userA, userA, userB, userA, userB].map((author, index) => ({
                    op: 0, s: index + 2, t: 'MESSAGE_CREATE',
                    d: { id: String(144000000000000010n + BigInt(index)), channel_id: index === 1 ? wrongGuildChannel : channelId,
                        ...(index === 1 ? { guild_id: wrongGuildId } : {}), type: 0, timestamp: now,
                        content: '<@' + botUser + '> hello', author: { id: author }, mentions: [{ id: botUser }], attachments: [], embeds: [] },
                })),
            ];
            const localClose = () => close({ kind: 'local', code: 4000, wasClean: true });
            options?.signal?.addEventListener('abort', localClose, { once: true });
            return {
                url: 'wss://gateway.discord.gg', protocol: '', closed,
                async send() {},
                async receive() {
                    const frame = frames.shift();
                    return frame ? { kind: 'text', text: JSON.stringify(frame) } : { kind: 'closed', close: await closed };
                },
                close: localClose,
                async dispose() { localClose(); },
            } satisfies PluginWebSocketConnection;
        },
    });
    try {
        for (const [homeId, userId, withdrawn] of [
            ['home-a', userA, false], ['home-b', userB, false], ['home-a', withdrawnUser, true],
        ] as const) {
            await store.pool.query(`
                INSERT INTO broker_credential_binding (resource_id, revision, scope, target, signing_public_key, envelope, entry_digest, withdrawn)
                VALUES ($1, 1, $2::jsonb, $3::jsonb, 'owner', '{}'::jsonb, $1, $4)
            `, [userId,
                { brokerId: 'broker', homeId, authenticationModeId: HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1, ref: { service: DISCORD_HOME_GATEWAY_CONTRIBUTION } },
                { kind: 'entry', oauth: 'connected', installation: { applicationId, installerUserId: userId, scope: { kind: 'directMessage', userId } } },
                withdrawn]);
        }
        const address = await broker.app.listen({ host: '127.0.0.1', port: 0 });
        const signal = AbortSignal.timeout(8_000);
        const open = (token: string) => fetch(address + BROKER_STREAM_PATH, {
            method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
            body: JSON.stringify(DISCORD_HOME_GATEWAY_CONTRIBUTION), signal,
        });
        expect((await open('unregistered')).status).toBe(403);
        const readers = await Promise.all(submissions.map(async ({ token }) => {
            const opened = await open(token);
            expect(opened.status).toBe(200);
            return opened.body!.pipeThrough(new TextDecoderStream()).getReader();
        }));
        try {
            for (const [reader, userId, deliveryIds] of [
                [readers[0], userA, ['144000000000000012', '144000000000000014']],
                [readers[1], userB, ['144000000000000013', '144000000000000015']],
            ] as const) {
                let buffer = '';
                for (const deliveryId of deliveryIds) {
                    while (!buffer.includes('\n')) {
                        const chunk = await reader.read();
                        if (chunk.done) throw new Error('Stream closed before the expected event');
                        buffer += chunk.value;
                    }
                    const end = buffer.indexOf('\n');
                    const frame = discordGatewayFrameSchema.parse(JSON.parse(buffer.slice(0, end)));
                    buffer = buffer.slice(end + 1);
                    expect(frame.dispatch).toMatchObject({ scope: { kind: 'directMessage', userId }, senderId: userId });
                    expect(frame.dispatch.providerDeliveryId).toContain(deliveryId);
                }
            }
            expect(sockets).toHaveLength(2);
            for (const socket of sockets) socket.resolve({ kind: 'remote', code: 4_011, wasClean: false });
            for (const reader of readers) {
                let tail = '';
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    tail += value;
                }
                expect(JSON.parse(tail)).toEqual({ outcome: { kind: 'terminal', reason: 'shardingRequired' } });
            }
        } finally {
            await Promise.allSettled(readers.map(reader => reader.cancel()));
        }
    } finally {
        await broker.close();
        await store.close();
        await database.close();
    }
}, 30_000);

it('reports a Home admission gap and closes its stream after admission fails', async () => {
    const stop = new AbortController();
    const disconnected = Promise.withResolvers<void>();
    const log = vi.spyOn(logging, 'log').mockImplementation(() => undefined);
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
        expect(new URL(String(target)).pathname).toBe(BROKER_STREAM_PATH);
        init?.signal?.addEventListener('abort', () => {
            disconnected.resolve();
            stop.abort();
        }, { once: true });
        return new Response(JSON.stringify({
            applicationId, dispatch: {
                scope: { kind: 'directMessage', userId: '144000000000000001' },
                senderId: '144000000000000001', providerDeliveryId: 'test-delivery', observation: {},
            },
        }) + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
    });
    try {
        await runHomeBrokerDiscordGateway({
            discord, env: { HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: 'https://broker.example.test',
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: 'home-token' },
            signal: AbortSignal.any([stop.signal, AbortSignal.timeout(3_000)]),
            async admit() { throw new Error('test admission failed'); },
        });
        expect(log).toHaveBeenCalledWith(
            expect.objectContaining({ kind: 'historyGap', reason: 'applicationAdmissionLost' }),
            expect.any(String),
        );
        await disconnected.promise;
        expect(transport).toHaveBeenCalledTimes(1);
    } finally {
        transport.mockRestore();
        log.mockRestore();
    }
});

it('backs off across repeated empty successful streams', async () => {
    const stop = new AbortController();
    const env = {
        HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: 'https://broker.example.test',
        HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: 'home-token',
    };
    vi.useFakeTimers();
    const transport = vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('', { headers: { 'content-type': 'application/x-ndjson' } }))
        .mockResolvedValueOnce(new Response('', { headers: { 'content-type': 'application/x-ndjson' } }))
        .mockResolvedValueOnce(new Response(JSON.stringify({
            applicationId, dispatch: { scope: { kind: 'directMessage', userId: '144000000000000001' },
                senderId: '144000000000000001', providerDeliveryId: 'test-delivery', observation: {} },
        }) + '\n', { headers: { 'content-type': 'application/x-ndjson' } }))
        .mockImplementation(async () => {
            stop.abort();
            return new Response(null, { status: 503 });
        });
    const admitted: string[] = [];
    const running = runHomeBrokerDiscordGateway({
        discord, env, signal: stop.signal,
        async admit(frame) { admitted.push(frame.dispatch.providerDeliveryId); },
    }).catch(error => {
        if (!stop.signal.aborted) throw error;
    });
    try {
        const bounds = discord.DISCORD_DEFAULT_RECONNECT_DELAY_BOUNDS;
        await vi.advanceTimersByTimeAsync(discord.calculateDiscordReconnectDelayMs(0, bounds));
        expect(transport).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(discord.calculateDiscordReconnectDelayMs(1, bounds) - 1);
        expect(transport).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1);
        expect(transport).toHaveBeenCalledTimes(3);
        expect(admitted).toEqual(['test-delivery']);
        await vi.advanceTimersByTimeAsync(discord.calculateDiscordReconnectDelayMs(0, bounds));
        expect(transport).toHaveBeenCalledTimes(4);
    } finally {
        stop.abort();
        await running;
        transport.mockRestore();
        vi.useRealTimers();
    }
});


it.each([
    { outcome: { kind: 'terminal', reason: 'shardingRequired' }, reason: 'shardingRequired' },
    { outcome: { kind: 'messageContentIntentRecoveryRequired', source: 'gateway4014' },
        reason: 'messageContentIntentRecoveryRequired' },
    { outcome: { kind: 'notReady', failure: { reason: 'unauthorized' } }, reason: 'unauthorized' },
])('stops the Home stream without reopening it ($reason)', async ({ outcome, reason }) => {
    const stop = new AbortController();
    const log = vi.spyOn(logging, 'log').mockImplementation(() => undefined);
    vi.useFakeTimers();
    const transport = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ outcome }) + '\n',
            { headers: { 'content-type': 'application/x-ndjson' } }),
    ).mockImplementation(async () => {
        stop.abort();
        return new Response(null, { status: 503 });
    });
    let completed = false;
    const running = runHomeBrokerDiscordGateway({
        discord, signal: stop.signal,
        env: { HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: 'https://broker.example.test',
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: 'home-token' },
        async admit() { throw new Error('A stop outcome is not an ingress event'); },
    }).catch(error => {
        if (!stop.signal.aborted) throw error;
    }).then(() => { completed = true; });
    try {
        await vi.advanceTimersByTimeAsync(0);
        expect(completed).toBe(true);
        await vi.advanceTimersByTimeAsync(discord.DISCORD_DEFAULT_RECONNECT_DELAY_BOUNDS.minDelayMs);
        expect(transport).toHaveBeenCalledTimes(1);
        expect(log).toHaveBeenCalledWith({ module: 'webhooks', reason }, 'Home Discord Gateway unavailable');
    } finally {
        stop.abort();
        await running;
        transport.mockRestore();
        log.mockRestore();
        vi.useRealTimers();
    }
});
