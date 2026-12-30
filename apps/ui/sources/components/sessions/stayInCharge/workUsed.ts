import { buildQualifiedConnectedAccountLocalSubjectId } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { addUsageMeasurements, resolveUsageMeasuredTokens } from '@happier-dev/protocol/usage/usageAggregation';
import type { UsageAnalyticsContribution } from '@happier-dev/protocol/usage/usageAnalyticsContracts';

import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

/** Who a counted row is paid through. `unknown` is what the record leaves open, never a guess from the agent. */
export type WorkPayer = Readonly<{
    key: string;
    kind: 'account' | 'provider' | 'unknown';
    account: NonNullable<UsageAnalyticsContribution['connectedAccount']> | null;
    agentId: string | null;
}>;

export type WorkUsedFlow = Readonly<{ payerKey: string; workerKey: string; tokens: number }>;

const UNKNOWN_PAYER: WorkPayer = { key: 'unknown', kind: 'unknown', account: null, agentId: null };

function readPayer(row: UsageAnalyticsContribution): WorkPayer {
    if (row.providerAttribution !== 'known') return UNKNOWN_PAYER;
    const account = row.connectedAccount ?? null;
    if (account) return { key: `account:${buildQualifiedConnectedAccountLocalSubjectId(account)}`, kind: 'account', account, agentId: row.agentId };
    if (row.providerSource === 'provider' && row.providerConnectionId) {
        return { key: `provider:${row.providerConnectionId}`, kind: 'provider', account: null, agentId: row.agentId };
    }
    return UNKNOWN_PAYER;
}

/** The counted rows of one job as ways from who pays to who used it, in the order of the crew. */
export function readWorkUsed(rows: readonly UsageAnalyticsContribution[], workers: readonly Readonly<{ key: string; sessionId: string }>[]) {
    const workerBySession = new Map(workers.map(worker => [worker.sessionId, worker.key]));
    const payers = new Map<string, WorkPayer>();
    const tokensByWay = new Map<string, Map<string, number>>();
    for (const row of rows) {
        const workerKey = row.sessionId === null ? undefined : workerBySession.get(row.sessionId);
        const tokens = resolveUsageMeasuredTokens(row.tokens).total;
        if (workerKey === undefined || !tokens) continue;
        const payer = readPayer(row);
        if (!payers.has(payer.key)) payers.set(payer.key, payer);
        const ways = tokensByWay.get(workerKey) ?? new Map<string, number>();
        ways.set(payer.key, addUsageMeasurements(ways.get(payer.key) ?? null, tokens) ?? 0);
        tokensByWay.set(workerKey, ways);
    }
    const flows = workers.flatMap(({ key }): WorkUsedFlow[] => [...payers.keys()].flatMap(payerKey => {
        const tokens = tokensByWay.get(key)?.get(payerKey);
        return tokens ? [{ payerKey, workerKey: key, tokens }] : [];
    }));
    return { payers: [...payers.values()], flows };
}

/** One unit for the whole picture, chosen by its sum, so every number in it compares with every other. */
export function readWorkUsedScale(total: number) {
    const [unit, size, digits] = total >= 1_000_000 ? ['million', 1_000_000, 2] as const
        : total >= 1000 ? ['thousand', 1000, 1] as const : ['one', 1, 0] as const;
    const options = { minimumFractionDigits: digits, maximumFractionDigits: digits };
    return { unit, format: (tokens: number) => formatWithCachedNumberFormatter(tokens / size, undefined, options) };
}

export type WorkUsedPlace = Readonly<{ key: string; tokens: number; top: number; height: number; center: number }>;

/** Where each name and each way stands. Heights compare the amounts; a small one keeps the room its name needs. */
export function layoutWorkUsed(flows: readonly WorkUsedFlow[], rooms: Readonly<{ payer: number; worker: number; picture: number; gap: number }>) {
    const all = flows.reduce((sum, flow) => sum + flow.tokens, 0);
    const scale = all > 0 ? rooms.picture / all : 0;
    const side = (keyOf: (flow: WorkUsedFlow) => string, room: number) => {
        const tokens = new Map<string, number>();
        for (const flow of flows) tokens.set(keyOf(flow), (tokens.get(keyOf(flow)) ?? 0) + flow.tokens);
        let y = 0;
        const places = [...tokens].map(([key, value]) => {
            const height = value * scale, seat = Math.max(room, height), top = y + (seat - height) / 2;
            y += seat + rooms.gap;
            return { key, tokens: value, top, height, center: top + height / 2 };
        });
        return { places, height: Math.max(0, y - rooms.gap) };
    };
    const left = side(flow => flow.payerKey, rooms.payer), right = side(flow => flow.workerKey, rooms.worker);
    const height = Math.max(left.height, right.height);
    const centered = ({ places, height: own }: typeof left): readonly WorkUsedPlace[] => places.map(place => ({
        ...place, top: place.top + (height - own) / 2, center: place.center + (height - own) / 2,
    }));
    const payers = centered(left), workers = centered(right);
    const nextPayer = new Map(payers.map(place => [place.key, place.top])), nextWorker = new Map(workers.map(place => [place.key, place.top]));
    const ways = flows.map(flow => {
        const thick = flow.tokens * scale, from = nextPayer.get(flow.payerKey) ?? 0, to = nextWorker.get(flow.workerKey) ?? 0;
        nextPayer.set(flow.payerKey, from + thick);
        nextWorker.set(flow.workerKey, to + thick);
        return { ...flow, path: `M0 ${from}C50 ${from} 50 ${to} 100 ${to}V${to + thick}C50 ${to + thick} 50 ${from + thick} 0 ${from + thick}Z` };
    });
    return { height, payers, workers, ways };
}
