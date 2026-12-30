import { createHash, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import { createUsageEventRetentionRule } from '@/app/retention/rules/usageEventRetentionRule';
import { UsageAnalyticsQueryRequestSchema, UsageEventIngestRequestSchema, type UsageAnalyticsQueryRequest } from '@happier-dev/protocol';
import { readUsageCoverageTotalBound } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { db } from '@/storage/db';
import { settleUsageCount } from './counted/usageCount';
import { ingestNativeUsageEvents, ingestUsageEvent } from './ingestUsageEvent';
import { readNativeUsageImportCoverage } from './query/readNativeUsageImportCoverage';
import { startUsageAnalyticsBatch } from './query/queryUsageAnalyticsBatch';
import { queryUsageAnalytics } from './usageQueryService';
import { USAGE_MODEL_PRICE_CACHE_KEY } from './usageModelPriceCatalog';
import { deleteNativeUsageHistory, recordNativeUsageEventBatch, recordUsageEvent } from './usageWriteService';

type NativeEvent = Parameters<typeof recordNativeUsageEventBatch>[1][number];
type ObservationInput = Readonly<{
    conversation: string; key: string; at: number; total: number; model?: string; project?: string;
    /** A running total says how many replies it includes. */
    includes?: number; estimatedUsd?: number | null; reasoning?: number | null; longCacheWrite?: number; root?: string;
}>;

const MINUTE = 60_000;
const START = Date.parse('2026-07-01T10:00:00Z');
const opaque = (value: string) => createHash('sha256').update(value).digest('hex');
const agents = {
    claude: { agentId: 'claude', source: 'claude-assistant-usage', subject: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    codex: { agentId: 'codex', source: 'codex-native-accounting', subject: { pluginId: 'happier.agent.codex', localId: 'codex' } },
};

function observe(machineId: string, agent: keyof typeof agents, input: ObservationInput): NativeEvent {
    const isTotal = input.includes !== undefined;
    const replies = input.includes ?? 1;
    const event = UsageEventIngestRequestSchema.parse({
        subject: { kind: 'native', machineId, agent: agents[agent].subject, sourceRootKey: input.root ?? 'root', nativeSessionKey: input.conversation },
        observedAt: input.at, agentId: agents[agent].agentId, source: agents[agent].source,
        modelId: input.model ?? 'model-a', projectKey: input.project ?? 'project-a',
        scope: isTotal ? 'session_cumulative' : 'turn_delta', isCumulative: isTotal, externalKey: `${input.root ?? 'root'}:${input.conversation}:${input.key}`,
        tokens: { input: input.total - 2 * replies, output: 2 * replies, reasoning: input.reasoning === undefined ? replies : input.reasoning,
            cacheRead: input.total - 8 * replies, cacheWrite: input.longCacheWrite ?? 0, total: input.total },
        cost: input.estimatedUsd == null ? { reportedUsd: null, estimatedUsd: null, currency: 'USD' }
            : { reportedUsd: null, estimatedUsd: input.estimatedUsd, currency: 'USD', costSource: 'pricing_estimate', breakdown: { cacheSavingsUsd: input.estimatedUsd / 4 } },
        accounting: { status: 'partial', historyComplete: false, asOfMs: input.at, inputIncludesCache: true, outputIncludesReasoning: true,
            nativeSessionKey: opaque(input.conversation),
            ...(isTotal ? {} : { inferenceKey: input.key, responseKey: opaque(`${input.conversation}:${input.key}`) }),
            ...(input.longCacheWrite !== undefined ? { longCacheWriteTokens: input.longCacheWrite } : {}) },
    });
    return { ...event, subject: event.subject! };
}

/** Replies with several models, folders and unknown amounts over three days. */
function claudeHistory(machineId: string, root?: string): NativeEvent[] {
    return Array.from({ length: 120 }, (_, index) => observe(machineId, 'claude', {
        conversation: `claude-${index % 2}`, root, key: `reply-${index}`, total: 20 + index,
        // Several records of one quarter, across the full and the half hour, and over midnight.
        at: START + Math.floor(index / 24) * 13.5 * 60 * MINUTE + (index % 24) * 2 * MINUTE,
        model: index % 24 >= 18 ? 'model-b' : 'model-a', project: index % 24 < 6 ? 'project-b' : 'project-a',
        reasoning: index % 11 === 0 ? null : 1, longCacheWrite: index % 4,
    }));
}

/** Every reply is followed by the running total that includes it, often only in the next quarter. */
function codexHistory(machineId: string, options: Readonly<{ totalsOnly?: true; startMs?: number; root?: string }> = {}): NativeEvent[] {
    const conversation = `codex-${options.startMs ?? START}`;
    let running = 0;
    return Array.from({ length: 30 }, (_, index) => {
        const isRestarted = index >= 20;
        if (index === 20) running = 0;
        const total = 10 + index;
        running += total;
        const at = (options.startMs ?? START) + index * 5 * MINUTE + 4 * MINUTE;
        const reply = observe(machineId, 'codex', { conversation, root: options.root, key: `reply-${index}`, at, total, estimatedUsd: total / 1024 });
        const sum = observe(machineId, 'codex', { conversation, root: options.root, key: `total-${index}`, at: at + 90_000, total: running,
            includes: isRestarted ? index - 19 : index + 1, estimatedUsd: running / 1024 });
        // The last reply was cut off before its total was written.
        return options.totalsOnly ? [sum] : index === 29 ? [reply] : [reply, sum];
    }).flat();
}

/** Today's single rows: Happier knows these conversations, but the Session link cannot be proved. */
const asSingles = (events: readonly NativeEvent[]) => events.map(event => ({ ...event,
    nativeSessionLink: { sessionId: 'unknown-session', externalIdentityTag: `direct:v1:${'0'.repeat(64)}` } as NativeEvent['nativeSessionLink'] }));

const accountIds: string[] = [];

async function createOwner() {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    accountIds.push(account.id);
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}' } });
    return { accountId: account.id, machineId: machine.id };
}

async function send(accountId: string, events: readonly NativeEvent[]) {
    expect(await recordNativeUsageEventBatch(accountId, events, () => false, events.length)).toMatchObject({ acknowledgedCount: events.length });
}

const createSession = (accountId: string) => db.session.create({ data: { accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });

/** The Runner of a Session reports a reply. It names a moment before the log does, so the reply belongs to its Session. */
async function reportFromSession(accountId: string, sessionId: string, { subject, accounting, externalKey, ...observation }: NativeEvent) {
    expect(await recordUsageEvent(accountId, UsageEventIngestRequestSchema.parse({ ...observation, sessionId, machineId: subject.machineId,
        observedAt: observation.observedAt - 500, source: `${observation.agentId}-runtime`, externalKey: `runtime-${externalKey}`,
        metadata: { usageAccounting: { path: 'runtime', status: 'available', inputIncludesCache: true, outputIncludesReasoning: true,
            nativeSessionKey: accounting!.nativeSessionKey, responseKey: accounting!.responseKey } } }))).toMatchObject({ ok: true });
}

const readRows = (accountId: string) => db.usageEvent.findMany({ where: { accountId }, orderBy: { id: 'asc' } });

async function readPage(accountId: string, request: Partial<UsageAnalyticsQueryRequest> = {}) {
    await settleUsageCount(accountId);
    const { contributions: _contributions, generatedAtMs: _generatedAtMs, ...page } = await queryUsageAnalytics(accountId,
        UsageAnalyticsQueryRequestSchema.parse({ breakdowns: ['model', 'project', 'agent', 'source'], includeInsights: true, includeActivity: true,
            includeLeaders: true, includeModelTimeline: true, activityResolution: 'both', ...request })) as
        Awaited<ReturnType<typeof queryUsageAnalytics>> & { generatedAtMs?: number };
    return page;
}

/** One page of each owner without what only names the owner. */
async function readPages(accountId: string, machineId: string) {
    const pages = [];
    for (const request of [{ granularity: 'day' }, { granularity: 'hour' }, { granularity: 'hour', timeZoneOffsetMinutes: 330 },
        { granularity: 'day', timeZoneOffsetMinutes: -225 }, { granularity: 'month' }, { granularity: 'day', filters: { modelIds: ['model-b'] } },
        { granularity: 'day', filters: { projectKeys: ['project-b'] } },
        { granularity: 'hour', dateRange: { startMs: START + 30 * MINUTE, endMs: START + 24 * 60 * MINUTE } },
    ] satisfies Partial<UsageAnalyticsQueryRequest>[]) {
        pages.push(comparable(JSON.parse(JSON.stringify(await readPage(accountId, request)).replaceAll(machineId, 'machine'))));
    }
    return pages;
}

/**
 * A sum of money is one double, so its last digit can differ from the sum of its parts. An amount also names the
 * time of its oldest record, which a sum knows to the quarter of an hour.
 */
function comparable(value: unknown): unknown {
    if (typeof value === 'number') return Number.isInteger(value) ? value : Number(value.toPrecision(12));
    if (Array.isArray(value)) return value.map(comparable);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
        key === 'asOfMs' ? Math.floor(Number(item) / (15 * MINUTE)) : comparable(item)]));
    return value;
}

async function expectSamePages(owner: { accountId: string; machineId: string }, events: readonly NativeEvent[]) {
    const reference = await createOwner();
    const mine = JSON.parse(JSON.stringify(events).replaceAll(owner.machineId, reference.machineId)) as NativeEvent[];
    await send(reference.accountId, asSingles(mine));
    const singles = await readRows(reference.accountId);
    expect(singles).toHaveLength(new Set(events.map(event => event.externalKey)).size);
    expect(await readPages(owner.accountId, owner.machineId)).toEqual(await readPages(reference.accountId, reference.machineId));
    return singles;
}

export function registerNativeUsageSumTests(): void {
    describe('old Agent history as quarter-hour sums', () => {
        let owner: Awaited<ReturnType<typeof createOwner>>;
        beforeEach(async () => { owner = await createOwner(); });
        afterEach(async () => {
            await db.simpleCache.deleteMany({ where: { key: USAGE_MODEL_PRICE_CACHE_KEY } });
            const owned = { where: { accountId: { in: accountIds.splice(0) } } };
            await db.usageEvent.deleteMany(owned);
            await db.session.deleteMany(owned);
            await db.machine.deleteMany(owned);
            await db.account.deleteMany({ where: { id: owned.where.accountId } });
        });

        it.each([
            ['replies', (machineId: string) => claudeHistory(machineId)],
            ['replies and running totals', (machineId: string) => codexHistory(machineId)],
            ['running totals only', (machineId: string) => codexHistory(machineId, { totalsOnly: true })],
        ] as const)('gives every page the same answer for %s, in fewer rows', async (_name, history) => {
            const events = history(owner.machineId);
            await send(owner.accountId, events);
            const rows = await readRows(owner.accountId);
            const singles = await expectSamePages(owner, events);
            expect(rows.length).toBeLessThan(singles.length * 0.7);
            expect((await readNativeUsageImportCoverage(owner.accountId, { sources: [], agents: [], machines: [] })).imports)
                .toMatchObject([{ recordCount: singles.length }]);
        });

        it('counts nothing twice when a source is read again or was stopped halfway', async () => {
            // Not at the same time: changes of model between two conversations within one quarter are not counted.
            const events = [...claudeHistory(owner.machineId), ...codexHistory(owner.machineId, { startMs: START + 7 * 24 * 60 * MINUTE })];
            for (let start = 0; start < events.length; start += 7) await send(owner.accountId, events.slice(start, start + 7));
            const rows = await readRows(owner.accountId);
            await expectSamePages(owner, events);
            await send(owner.accountId, events);
            await send(owner.accountId, events.slice(20, 90));
            expect(await readRows(owner.accountId)).toEqual(rows);
        });

        it('adds a later line to a stored quarter, through both routes', async () => {
            const [first, second, third] = [0, 1, 2].map(index => observe(owner.machineId, 'claude',
                { conversation: 'one', key: `reply-${index}`, at: START + index * MINUTE, total: 10 }));
            await send(owner.accountId, [first!]);
            await send(owner.accountId, [second!]);
            const single = await recordUsageEvent(owner.accountId, third!);
            const [row, ...others] = await readRows(owner.accountId);
            expect(others).toEqual([]);
            expect(single).toEqual({ ok: true, event: { id: row!.id, createdAt: row!.createdAt } });
            expect(await recordUsageEvent(owner.accountId, first!)).toEqual(single);
            await expectSamePages(owner, [first!, second!, third!]);
        });

        it('takes other numbers for the newest reply, also when it moves to the next quarter', async () => {
            const reply = (key: string, minute: number, total: number) => observe(owner.machineId, 'claude',
                { conversation: 'one', key, at: START + minute * MINUTE, total });
            await send(owner.accountId, [reply('a', 1, 10), reply('b', 14, 20)]);
            await send(owner.accountId, [reply('b', 14, 25)]);
            await expectSamePages(owner, [reply('a', 1, 10), reply('b', 14, 25)]);
            await send(owner.accountId, [reply('b', 16, 30)]);
            await expectSamePages(owner, [reply('a', 1, 10), reply('b', 16, 30)]);
            // The first line of it is older than what the Home holds.
            await send(owner.accountId, [reply('b', 14, 20)]);
            await expectSamePages(owner, [reply('a', 1, 10), reply('b', 16, 30)]);
        });

        it.each([
            ['single', false],
            ['batch', false],
            ['batch', true],
        ] as const)('keeps a corrected reply after an older capture through %s ingest (several replies: %s)', async (entry, severalReplies) => {
            const { accountId, machineId } = owner;
            const observation = observe(machineId, 'claude',
                { conversation: 'corrected', key: 'newest', at: START + 2 * MINUTE, total: 200 });
            const { asOfMs: _asOfMs, ...accounting } = observation.accounting!;
            const reply = (total: number, asOfMs?: number): NativeEvent => ({ ...observation,
                tokens: { ...observation.tokens, input: total - 2, total },
                accounting: { ...accounting, ...(asOfMs === undefined ? {} : { asOfMs }) } });
            const ingest = async (event: NativeEvent) => {
                if (entry === 'single') {
                    expect(await ingestUsageEvent(accountId, event)).toMatchObject({ status: 200, body: { success: true } });
                } else {
                    expect(await ingestNativeUsageEvents(accountId, [event], () => false)).toEqual({ acknowledgedCount: 1 });
                }
            };
            const expectTotals = async (total: number, eventCount: number) => {
                expect(await readRows(accountId)).toMatchObject([{ totalTokens: total }]);
                expect((await readPage(accountId)).totals).toMatchObject({ eventCount, tokens: { total } });
            };

            const original = reply(200, START + 7 * MINUTE);
            await ingest(original);
            await expectTotals(200, 1);
            await ingest(reply(500, START + 9 * MINUTE));
            await expectTotals(500, 1);

            if (severalReplies) {
                // Ingesting an older reply later can change the sum's capture metadata.
                const earlier = observe(machineId, 'claude',
                    { conversation: 'corrected', key: 'earlier', at: START + MINUTE, total: 100 });
                await ingest({ ...earlier, accounting: { ...earlier.accounting!, asOfMs: START + 5 * MINUTE } });
                await expectTotals(600, 2);
            }

            await ingest(original);
            await expectTotals(severalReplies ? 600 : 500, severalReplies ? 2 : 1);

            // A producer can still correct amounts without reporting a capture frontier.
            await ingest(reply(550));
            await expectTotals(severalReplies ? 650 : 550, severalReplies ? 2 : 1);
        });

        // The Runner reports some replies, then the conversation goes on outside Happier for hours. Its later running totals include them.
        it.each([
            ['claude', 'the old part is read before its Runner reports', [24, 60]],
            ['claude', 'it is read after the Runner', [0, 60]],
            ['claude', 'reading stops halfway and starts again', [0, 33, 60]],
            ['claude', 'all of it is read before the Runner', [60]],
            ['codex', 'the old part is read before its Runner reports', [24, 60]],
            ['codex', 'it is read after the Runner', [0, 60]],
            ['codex', 'reading stops halfway and starts again', [0, 33, 60]],
            ['codex', 'all of it is read before the Runner', [60]],
        ] as const)('counts a %s conversation once when a Runner takes it over for a while and %s', async (agent, _order, stops) => {
            const replyTotals = Array.from({ length: 30 }, (_, index) => 10 + index);
            const running = replyTotals.reduce((sum, total) => sum + total, 0);
            const cost = (tokens: number) => ({ estimatedUsd: agent === 'codex' ? tokens / 1024 : null });
            const play = async (store: (events: readonly NativeEvent[]) => readonly NativeEvent[]) => {
                const { accountId, machineId } = await createOwner();
                const session = await createSession(accountId);
                const at = (index: number) => START + (index < 12 ? index * 5 : index < 18 ? 10 + index * 5 : 200 + index * 5) * MINUTE;
                const replies = replyTotals.map((total, index) => observe(machineId, agent,
                    { conversation: 'taken-over', key: `reply-${index}`, at: at(index), total, ...cost(total) }));
                const log = store(replies.flatMap((reply, index) => {
                    const total = replyTotals.slice(0, index + 1).reduce((sum, value) => sum + value, 0);
                    return [reply, agent === 'claude' ? reply : observe(machineId, agent,
                        { conversation: 'taken-over', key: `total-${index}`, at: at(index) + 20_000, total, includes: index + 1, ...cost(total) })];
                }));
                const reportFromRunner = async () => {
                    for (const reply of replies.slice(12, 18)) await reportFromSession(accountId, session.id, reply);
                };
                for (const [index, stop] of stops.entries()) {
                    for (let start = 0; start < stop; start += 6) await send(accountId, log.slice(start, Math.min(stop, start + 6)));
                    if (index === 0) await reportFromRunner();
                }
                const rows = await readRows(accountId);
                await send(accountId, log);
                expect(await readRows(accountId)).toEqual(rows);
                const readTotals = async (request: Partial<UsageAnalyticsQueryRequest> = {}) => (await readPage(accountId, request)).totals;
                return { rows, all: await readTotals(), session: await readTotals({ filters: { sessionIds: [session.id] } }) };
            };
            const summed = await play(events => events);
            const single = await play(asSingles);
            expect(summed.all).toMatchObject({ eventCount: 30, tokens: { total: running } });
            if (agent === 'codex') expect(summed.all.cost.estimatedUsd).toBeCloseTo(running / 1024, 9);
            expect(comparable(summed.all)).toEqual(comparable(single.all));
            // Replies that were read before their Runner reported them stay with the old history.
            if (stops.length > 1) expect(comparable(summed.session)).toEqual(comparable(single.session));
            // What it did hours later is summed again.
            const later = (rows: typeof summed.rows) => rows.filter(row => row.observedAt.getTime() > START + 250 * MINUTE).length;
            expect(later(summed.rows)).toBeLessThan(later(single.rows) * 0.8);
        });

        it('counts a reply once when its Runner reports late, near the end of the hour', async () => {
            const play = async (store: (events: readonly NativeEvent[]) => readonly NativeEvent[]) => {
                const { accountId, machineId } = await createOwner();
                const session = await createSession(accountId);
                const at = (minute: number, key: string, total: number, includes?: number) => observe(machineId, 'codex',
                    { conversation: 'late', key, at: START + minute * MINUTE, total, includes });
                await send(accountId, store([at(5, 'second', 200)]));
                await reportFromSession(accountId, session.id, at(-50, 'first', 100));
                // One batch is within an hour of the Runner's reply, the next one is not.
                await send(accountId, store([at(8, 'total-second', 300, 2)]));
                await send(accountId, store([at(12, 'third', 400)]));
                await send(accountId, store([at(13, 'total-third', 700, 3)]));
                return (await readPage(accountId)).totals;
            };
            const summed = await play(events => events);
            expect(summed).toMatchObject({ eventCount: 3, tokens: { total: 700 } });
            expect(comparable(summed)).toEqual(comparable(await play(asSingles)));
        });

        // A single row from the log, a sum that lists the same reply and a report of the Runner stand together.
        it.each([['without', undefined], ['with', 7]] as const)('counts a reply once when an old single row %s a sequence mark stands beside its sum and its Runner', async (_name, sequence) => {
            const { accountId, machineId } = owner;
            const session = await createSession(accountId);
            const [first, second] = [0, 1].map(index => observe(machineId, 'claude',
                { conversation: 'beside', key: `reply-${index}`, at: START + index * MINUTE, total: 100 }));
            await send(accountId, asSingles([first!]));
            const [single] = await readRows(accountId);
            await db.usageEvent.update({ where: { id: single!.id }, data: { idempotencyKey: `older:${single!.id}`,
                metadata: { ...single!.metadata as object, ...(sequence === undefined ? {} : { nativeCoverageSequence: sequence }) } } });
            await send(accountId, [first!, second!]);
            await reportFromSession(accountId, session.id, first!);
            expect(await readRows(accountId)).toHaveLength(3);
            // Two people share one running read, another reads by itself.
            const query = UsageAnalyticsQueryRequestSchema.parse({ granularity: 'day' });
            await settleUsageCount(accountId);
            const start = () => startUsageAnalyticsBatch(accountId, { queries: [query], includeContributions: false }, [query], () => false).result;
            const answers = await Promise.all([start(), start()]);
            for (const { results } of answers) expect(results).toMatchObject([{ value: { totals: { eventCount: 2, tokens: { total: 200 } } } }]);
            expect((await readPage(accountId)).totals).toMatchObject({ eventCount: 2, tokens: { total: 200 } });
        });

        it('keeps a single row that is already stored instead of adding its reply to a sum', async () => {
            const [first, second] = [0, 1].map(index => observe(owner.machineId, 'claude',
                { conversation: 'kept', key: `reply-${index}`, at: START + index * MINUTE, total: 100 }));
            await send(owner.accountId, asSingles([first!]));
            await send(owner.accountId, [first!, second!]);
            expect((await readRows(owner.accountId)).map(row => row.totalTokens)).toEqual([100, 100]);
            expect((await readPage(owner.accountId)).totals).toMatchObject({ eventCount: 2, tokens: { total: 200 } });
        });

        it.each([['its Runner reported', (event: NativeEvent) => event], ['Happier knows its Session', (event: NativeEvent) => asSingles([event])[0]!]] as const)(
            'takes the final numbers of a reply that a sum holds after %s', async (_name, sendAs) => {
                const { accountId, machineId } = owner;
                const session = await createSession(accountId);
                const reply = (key: string, minute: number, total: number) => observe(machineId, 'claude',
                    { conversation: 'growing', key, at: START + minute * MINUTE, total });
                await send(accountId, [reply('a', 1, 100), reply('b', 2, 120)]);
                await reportFromSession(accountId, session.id, reply('a', 1, 100));
                await send(accountId, [sendAs(reply('b', 2, 150))]);
                expect((await readPage(accountId)).totals).toMatchObject({ eventCount: 2, tokens: { total: 250 } });
                expect(await readRows(accountId)).toHaveLength(2);
            });

        it.each([['in the same quarter', [2, 2, 2]], ['in the next quarter', [14, 16, 17]]] as const)(
            'keeps a sum of one reply that goes on growing %s after its Session is known', async (_name, minutes) => {
                const { accountId, machineId } = owner;
                const externalIdentityTag = `direct:v1:${'1'.repeat(64)}`;
                const session = await db.session.create({ data: { accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', externalIdentityTag } });
                const [first, ...later] = [120, 150, 180].map((total, index) => observe(machineId, 'claude',
                    { conversation: 'growing', key: 'only', at: START + minutes[index]! * MINUTE, total }));
                await send(accountId, [first!]);
                for (const event of later) await send(accountId, [{ ...event, nativeSessionLink: { sessionId: session.id, externalIdentityTag } as NativeEvent['nativeSessionLink'] }]);
                expect(await readRows(accountId)).toMatchObject([{ sessionId: null, totalTokens: 180 }]);
                expect((await readPage(accountId)).totals).toMatchObject({ eventCount: 1, tokens: { total: 180 } });
            });

        it('follows a changed price list', async () => {
            const events = claudeHistory(owner.machineId);
            await send(owner.accountId, events);
            const setPrice = async (inputUsdPerMillion: number) => {
                const value = JSON.stringify({ v: 1, models: { 'model-a': { inputUsdPerMillion, outputUsdPerMillion: 40, cacheReadUsdPerMillion: 1, cacheWriteUsdPerMillion: 25 } },
                    provenance: { source: 'litellm', origin: 'fetched', asOfMs: Date.now(), revision: `price-${inputUsdPerMillion}`, fetchStatus: 'ready' } });
                await db.simpleCache.upsert({ where: { key: USAGE_MODEL_PRICE_CACHE_KEY }, create: { key: USAGE_MODEL_PRICE_CACHE_KEY, value }, update: { value } });
            };
            const amounts: number[] = [];
            for (const price of [20, 30]) {
                await setPrice(price);
                await expectSamePages(owner, events);
                amounts.push(Number((await readPage(owner.accountId)).costFacts?.find(fact => fact.kind === 'api_equivalent')?.amountUsd));
            }
            expect(amounts[1]).toBeGreaterThan(amounts[0]!);
        });

        it('counts what came before a running total that falls after a pause', async () => {
            const at = (time: string) => Date.parse(`2026-07-01T${time}:00Z`);
            const events = [['09:00', 1_000], ['12:01', 200], ['12:10', 1_500], ['15:00', 1_600], ['15:01', 1_700], ['15:02', 300], ['18:00', 100]] as const;
            const totals = events.map(([time, total], index) => observe(owner.machineId, 'codex',
                { conversation: 'one', key: `total-${index}`, at: at(time), total, includes: 1 }));
            await send(owner.accountId, totals.slice(0, 3));
            expect((await readPage(owner.accountId)).totals.tokens.total).toBe(2_500);
            await expectSamePages(owner, totals.slice(0, 3));
            await send(owner.accountId, totals);
            expect((await readPage(owner.accountId)).totals.tokens.total).toBe(3_100);
            await expectSamePages(owner, totals);
        });

        // Two homes of one Agent can share the folder with its conversations.
        it.each([
            ['replies', (machineId: string, root: string) => claudeHistory(machineId, root)],
            ['replies and running totals', (machineId: string, root: string) => codexHistory(machineId, { root })],
            ['running totals only', (machineId: string, root: string) => codexHistory(machineId, { root, totalsOnly: true })],
        ] as const)('keeps %s of two sources with the same conversations, and counts them once', async (_name, history) => {
            const reference = await createOwner();
            const histories = [owner, reference].map(({ machineId }) => ['first', 'second'].map(root => history(machineId, root)));
            const both = async (step: (accountId: string, sources: readonly NativeEvent[][], machineId: string) => Promise<unknown>) => {
                await step(owner.accountId, histories[0]!, owner.machineId);
                await step(reference.accountId, histories[1]!.map(asSingles), reference.machineId);
                expect(await readPages(owner.accountId, owner.machineId)).toEqual(await readPages(reference.accountId, reference.machineId));
            };
            const deleteSource = (sourceRootKey: string) => both(async (accountId, [events], machineId) => {
                expect(await deleteNativeUsageHistory(accountId, { machineId, sourceRootKey })).toEqual({ ok: true, deletedEventCount: events!.length });
            });
            const read = (source: number, from: number, to?: number) => both((accountId, sources) => send(accountId, sources[source]!.slice(from, to)));
            await read(0, 0, 37);
            await read(1, 0, 11);
            await read(1, 11);
            await read(0, 37);
            const total = (await readPage(owner.accountId)).totals;
            expect(total.tokens.total).toBeGreaterThan(0);
            await deleteSource('first');
            expect((await readPage(owner.accountId)).totals).toEqual(total);
            await read(0, 0);
            await deleteSource('second');
            expect((await readPage(owner.accountId)).totals).toEqual(total);
            // An earlier 0.3 Home stored the other source one by one.
            await both((accountId, sources) => send(accountId, asSingles(sources[1]!)));
            expect((await readPage(owner.accountId)).totals).toEqual(total);
        });

        it('reads a source again to its end after old usage expired', async () => {
            const reference = await createOwner();
            const base = readRetentionPolicyFromEnv({});
            const expire = () => createUsageEventRetentionRule().run({ policy: { ...base, enabled: true,
                domains: { ...base.domains, usageEvents: { mode: 'delete_older_than', days: 30 } } },
                now: new Date(START + (30 * 24 + 20) * 60 * MINUTE), batchSize: 5_000, maxDeletesPerRulePerRun: 5_000, dryRun: false });
            const histories = [owner, reference].map(({ machineId }) => [...claudeHistory(machineId),
                ...codexHistory(machineId), ...codexHistory(machineId, { startMs: START + 24 * 60 * MINUTE })]);
            const pages = [];
            for (const isAgain of [false, true]) {
                await send(owner.accountId, histories[0]!);
                await send(reference.accountId, asSingles(histories[1]!));
                await expire();
                pages.push(await readPages(owner.accountId, owner.machineId));
                expect(pages.at(-1), isAgain ? 'read again' : 'read').toEqual(await readPages(reference.accountId, reference.machineId));
            }
            expect(pages[1]).toEqual(pages[0]);
        });

        it.each([
            ['running totals only', { totalsOnly: true }],
            ['replies and running totals', { totalsOnly: false }],
        ] as const)('calls %s exact once their source is read to its end, and changes no number', async (_name, options) => {
            const { accountId, machineId } = owner;
            // Use two intact counters. A deliberate reset is a separate reason a total can be partial.
            const events = [0, 1].flatMap(thread => [0, 1].flatMap(index => {
                const at = START + thread * 24 * 60 * MINUTE + index * 35 * MINUTE;
                const total = 50;
                const dimensions = { conversation: `whole-${thread}`, model: thread ? 'model-b' : 'model-a',
                    project: thread ? 'project-b' : 'project-a' };
                const reply = observe(machineId, 'codex', { ...dimensions, key: `reply-${index}`, at, total,
                    estimatedUsd: total / 1024 });
                const counter = observe(machineId, 'codex', { ...dimensions, key: `counter-${index}`, at: at + MINUTE,
                    total: total * (index + 1), includes: index + 1, estimatedUsd: total * (index + 1) / 1024 });
                return options.totalsOnly ? [counter] : [reply, counter];
            }));
            const tell = (status: 'partial' | 'complete', sequence: number) => recordNativeUsageEventBatch(accountId, [], () => false, 0,
                { machineId, agent: agents.codex.subject, sourceRootKey: 'root', sequence, status });
            const readBounds = async () => {
                const { coverage } = await readPage(accountId);
                return [readUsageCoverageTotalBound(coverage, 'tokens'), readUsageCoverageTotalBound(coverage, 'cost'), coverage?.reasons.includes('missing_baseline')];
            };
            const readNumbers = async () => JSON.parse(JSON.stringify(await readPages(accountId, machineId),
                (key, value) => key === 'coverage' || key === 'complete' ? undefined : value));
            await send(accountId, events);
            const [rows, numbers] = [await readRows(accountId), await readNumbers()];
            // An older computer never tells how far it has read.
            expect(await readBounds()).toEqual(['at_least', 'at_least', false]);
            await tell('partial', 1);
            expect(await readBounds()).toEqual(['at_least', 'at_least', false]);
            await tell('complete', 2);
            expect(await readBounds()).toEqual(['exact', 'exact', false]);
            expect(await readNumbers()).toEqual(numbers);
            // Read again, a reply now says that its source was read to its end.
            await send(accountId, events.map(event => event.isCumulative ? event
                : { ...event, accounting: { ...event.accounting!, status: 'available', historyComplete: true } }));
            expect(await readRows(accountId)).toEqual(rows);
            expect(await readBounds()).toEqual(['exact', 'exact', false]);
        });

        it('settles two batches for the same quarter at once', async () => {
            const events = codexHistory(owner.machineId);
            // Each reads its source from the start: a running total that comes after a later one says nothing new and isn't counted.
            await Promise.all([send(owner.accountId, events), send(owner.accountId, events.slice(0, 40)), send(owner.accountId, events.slice(0, -3))]);
            await expectSamePages(owner, events);
        });

        it.each([
            ['a day of replies', 0, 24 * 60 * MINUTE - 1],
            ['replies from inside one quarter to inside another', 10 * MINUTE, 40 * MINUTE],
            ['a day with running totals', 7 * 24 * 60 * MINUTE, 8 * 24 * 60 * MINUTE - 1],
            ['four quarters with running totals', 7 * 24 * 60 * MINUTE + 45 * MINUTE, 7 * 24 * 60 * MINUTE + 105 * MINUTE - 1],
        ])('brings %s back when the source is read again after deleting them', async (_name, from, to) => {
            const [startMs, endMs] = [START + from, START + to];
            const events = [...claudeHistory(owner.machineId), ...codexHistory(owner.machineId, { startMs: START + 7 * 24 * 60 * MINUTE })];
            await send(owner.accountId, events);
            const rows = await readRows(owner.accountId);
            await deleteNativeUsageHistory(owner.accountId, { machineId: owner.machineId, sourceRootKey: 'root', dateRange: { startMs, endMs } });
            expect((await readRows(owner.accountId)).length).toBeLessThan(rows.length);
            await send(owner.accountId, events);
            await expectSamePages(owner, events);
        });

        it('deletes the history and says how many records that were', async () => {
            const events = [...claudeHistory(owner.machineId), ...codexHistory(owner.machineId)];
            await send(owner.accountId, events);
            expect(await deleteNativeUsageHistory(owner.accountId, { machineId: owner.machineId, sourceRootKey: 'root' }))
                .toEqual({ ok: true, deletedEventCount: events.length });
            expect(await readRows(owner.accountId)).toEqual([]);
        });
    });
}
