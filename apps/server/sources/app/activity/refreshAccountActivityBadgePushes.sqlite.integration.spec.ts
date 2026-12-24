import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

type ExpoTicket = { status: string; id?: string; message?: string; details?: { error?: string } };
type BadgeMessage = { to: string; badge: number; data: unknown };
const accept = async (messages: ReadonlyArray<BadgeMessage>): Promise<ExpoTicket[]> => messages.map(() => ({ status: 'ok', id: 'ticket' }));
const sendPushes = vi.hoisted(() => vi.fn<(messages: ReadonlyArray<BadgeMessage>) => Promise<ExpoTicket[]>>());
const readReceipts = vi.hoisted(() => vi.fn(async (_ids: string[]) => ({})));

// Expo's service is the only substituted boundary.
vi.mock('expo-server-sdk', () => {
    class Expo {
        static isExpoPushToken() { return true; }
        chunkPushNotifications(messages: unknown[]) { return [messages]; }
        async sendPushNotificationsAsync(chunk: BadgeMessage[]) { return await sendPushes(chunk); }
        async getPushNotificationReceiptsAsync(ids: string[]) { return await readReceipts(ids); }
    }
    return { __esModule: true, Expo };
});

import { db } from '@/storage/db';
import { createDeferred } from '@/testkit/createDeferred';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { didSessionActivityBadgeSignalChange } from './accountActivityBadge';
import {
    getTrackedAccountActivityBadgeDeviceCountForTests,
    refreshAccountActivityBadgePushes,
    resetAccountActivityBadgeDeliveryMemoryForTests,
    scheduleAccountActivityBadgeRefresh,
} from './refreshAccountActivityBadgePushes';

describe('refreshAccountActivityBadgePushes', () => {
    let harness: LightSqliteHarness | undefined;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-badge-refresh-', initAuth: false });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });
    afterEach(async () => {
        vi.restoreAllMocks();
        sendPushes.mockReset().mockImplementation(accept);
        readReceipts.mockClear();
        resetAccountActivityBadgeDeliveryMemoryForTests();
    });
    sendPushes.mockImplementation(accept);

    /** An Account with registered devices and one own Session holding five messages. */
    async function createReader(input: Readonly<{ viewed: number; devices?: number; session?: Record<string, unknown> }>) {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const tokens = Array.from({ length: input.devices ?? 1 }, (_, index) => `ExponentPushToken[${account.id}-${index}]`);
        for (const token of tokens) await db.accountPushToken.create({ data: { accountId: account.id, token } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: '{}',
            encryptionMode: 'plain', seq: 5, ...input.session } });
        const view = async (lastViewedSessionSeq: number) => {
            const key = { sessionId: session.id, accountId: account.id };
            await db.accountSessionReadState.upsert({ where: { accountId_sessionId: key },
                create: { ...key, lastViewedSessionSeq }, update: { lastViewedSessionSeq } });
        };
        await view(input.viewed);
        return { accountId: account.id, sessionId: session.id, tokens, view,
            refresh: () => refreshAccountActivityBadgePushes({ accountIds: [account.id] }) };
    }
    const sent = () => sendPushes.mock.calls.flatMap(([chunk]) => chunk.map(message => [message.to, message.badge] as const));

    it('sends each requested Account a badge-only push with its own count', async () => {
        const unread = await createReader({ viewed: 1 });
        const read = await createReader({ viewed: 5 });
        await refreshAccountActivityBadgePushes({ accountIds: [unread.accountId, read.accountId] });
        expect(sendPushes).toHaveBeenCalledTimes(1);
        expect([...sendPushes.mock.calls[0]![0]].sort((a, b) => b.badge - a.badge)).toEqual([
            { to: unread.tokens[0], badge: 1, data: { type: 'badge_refresh' } },
            { to: read.tokens[0], badge: 0, data: { type: 'badge_refresh' } },
        ]);
        expect(readReceipts).not.toHaveBeenCalled();
    });

    it('pushes a badge to a device only when its count differs from the last count Expo accepted for it', async () => {
        const reader = await createReader({ viewed: 1, devices: 2 });
        const [phone, tablet] = reader.tokens;
        for (const viewed of [1, 2, 3, 5, 5]) {
            await reader.view(viewed);
            await reader.refresh();
        }
        expect(sent().sort()).toEqual([[phone, 0], [phone, 1], [tablet, 0], [tablet, 1]]);

        // A count Expo did not accept is not remembered: the next refresh retries it.
        sendPushes.mockClear();
        sendPushes.mockImplementationOnce(async chunk => chunk.map(() => ({ status: 'error', message: 'unavailable' })));
        await reader.view(1);
        await reader.refresh();
        await reader.refresh();
        await reader.refresh();
        expect(sent().map(([, badge]) => badge)).toEqual([1, 1, 1, 1]);
    });

    it.each([
        { name: 'ignores transcript rows above a partial import ceiling', viewed: 4, badge: 0,
            session: { seq: 9, currentStorageState: 'server_partial', acceptedThroughServerSeq: 4 } },
        { name: 'counts a Session whose messages were never read', viewed: 0, badge: 1, session: {} },
    ] as const)('$name', async ({ viewed, badge, session }) => {
        const reader = await createReader({ viewed, session });
        await reader.refresh();
        expect(sent()).toEqual([[reader.tokens[0], badge]]);
    });

    it('deletes exactly the token that Expo marks as DeviceNotRegistered', async () => {
        const reader = await createReader({ viewed: 1, devices: 2 });
        sendPushes.mockImplementationOnce(async chunk => chunk.map(message => message.to === reader.tokens[0]
            ? { status: 'error', details: { error: 'DeviceNotRegistered' } } : { status: 'ok' }));
        await reader.refresh();
        expect((await db.accountPushToken.findMany({ where: { accountId: reader.accountId } })).map(row => row.token)).toEqual([reader.tokens[1]]);
    });

    it('coalesces refresh requests into one push after the callers return', async () => {
        const readers = [await createReader({ viewed: 1 }), await createReader({ viewed: 1 })];
        const [first, second] = readers.map(reader => reader.accountId);
        scheduleAccountActivityBadgeRefresh({ badgeAttentionChanged: true, accountIds: [first!] });
        scheduleAccountActivityBadgeRefresh({ badgeAttentionChanged: true, accountIds: [second!, first!] });
        expect(sendPushes).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(sendPushes).toHaveBeenCalledTimes(1));
        expect(sent().sort()).toEqual(readers.map(reader => [reader.tokens[0], 1]).sort());
    });

    it('sends the latest badge when attention changes during Expo delivery', async () => {
        const reader = await createReader({ viewed: 1 });
        await reader.refresh();
        const delivery = createDeferred<void>();
        sendPushes.mockImplementationOnce(async chunk => { await delivery.promise; return await accept(chunk); });
        await reader.view(5);
        const delayed = reader.refresh();
        try {
            await vi.waitFor(() => expect(sendPushes).toHaveBeenCalledTimes(2));
            await reader.view(1);
            await reader.refresh();
        } finally {
            delivery.resolve();
            await delayed;
        }
        expect(sent().map(([, badge]) => badge)).toEqual([1, 0, 1]);
        // The order Expo handled the overlap in is unknown, so the count is sent once more and then remembered.
        await reader.refresh();
        await reader.refresh();
        expect(sent().map(([, badge]) => badge)).toEqual([1, 0, 1, 1]);
    });

    it('sends nothing for ordinary messages and a badge when a Session becomes blocked', async () => {
        const reader = await createReader({ viewed: 5 });
        const signal = { currentStorageState: 'hosted' as const, acceptedThroughServerSeq: null, materializationPublicationId: null,
            materializedThroughSourceAt: null, publishedThroughServerSeq: null, seq: 5, pendingBlockedCount: 0, archivedAt: null };
        const schedule = (before: typeof signal, after: typeof signal) => scheduleAccountActivityBadgeRefresh({
            badgeAttentionChanged: didSessionActivityBadgeSignalChange(before, after), accountIds: [reader.accountId] });
        const tokenReads = vi.spyOn(db.accountPushToken, 'findMany');
        for (let seq = 6; seq <= 100; seq += 1) schedule({ ...signal, seq: seq - 1 }, { ...signal, seq });
        await new Promise(resolve => setTimeout(resolve, 100));
        expect(tokenReads).not.toHaveBeenCalled();

        await db.session.update({ where: { id: reader.sessionId }, data: { pendingBlockedCount: 1 } });
        schedule(signal, { ...signal, pendingBlockedCount: 1 });
        await vi.waitFor(() => expect(sent()).toEqual([[reader.tokens[0], 1]]));
    });

    it('forgets devices that are no longer registered', async () => {
        const reader = await createReader({ viewed: 1 });
        const register = async (tokens: string[]) => {
            await db.accountPushToken.deleteMany({ where: { accountId: reader.accountId } });
            for (const token of tokens) await db.accountPushToken.create({ data: { accountId: reader.accountId, token } });
            sendPushes.mockClear();
            await reader.refresh();
            return sent().map(([token]) => token);
        };
        const [first, second] = ['ExponentPushToken[churn-1]', 'ExponentPushToken[churn-2]'];
        expect(await register([first])).toEqual([first]);
        expect(await register([second])).toEqual([second]);
        // A device registered again gets its badge again; one that stayed doesn't.
        expect(await register([first, second])).toEqual([first]);
        expect(await register([])).toEqual([]);
        expect(getTrackedAccountActivityBadgeDeviceCountForTests()).toBe(0);
        expect(await register([second])).toEqual([second]);
        for (let index = 0; index < 5; index += 1) await register([`ExponentPushToken[ephemeral-${index}]`]);
        expect(getTrackedAccountActivityBadgeDeviceCountForTests()).toBe(1);
    });
});
