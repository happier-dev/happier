import {
    HOME_AUDIT_PAGE_LIMIT_DEFAULT_V1,
    HOME_BILLING_AUDIT_ACTIONS_V1,
    type HomeBillingHistoryEntryV1,
} from '@happier-dev/protocol/home/governance';
import {
    decodeKeysetCursorV1, encodeKeysetCursorV1, readKeysetCursorIdV1, readKeysetCursorTimeV1,
} from '@happier-dev/protocol/pagination/keysetCursorV1';

import { SETTLED_POLAR_ORDER, SETTLED_REVENUECAT_PURCHASE } from '@/app/billing/revenueLedger';
import type { Tx } from '@/storage/inTx';
import { sqlTimestampParam, storageSql } from '@/storage/storageSql';
import { projectHomeAdministrationEventsInTx, type HomeAuditListResult } from './homeAdministrationEvents';

const CURSOR_QUERY = 'home-billing-history:v1';
const AUDIT = 0;
const MOVEMENT = 1;
const movementKinds = {
    [SETTLED_POLAR_ORDER]: 'charge',
    [SETTLED_REVENUECAT_PURCHASE]: 'charge',
    refund: 'refund',
    refund_reversed: 'reversal',
    dispute: 'dispute',
} as const;

function readCursor(cursor: string) {
    const decoded = decodeKeysetCursorV1(cursor, CURSOR_QUERY);
    if (decoded.status !== 'ok') return null;
    const at = readKeysetCursorTimeV1(decoded.parts[0]);
    const source = decoded.parts[1];
    const id = readKeysetCursorIdV1(decoded.parts[2]);
    if (at === null || id === null || (source !== AUDIT && source !== MOVEMENT)) return null;
    return { at: new Date(at), source, id };
}

/** One authorized Account’s timeline. The database selects the combined page before audit profile enrichment. */
export async function listHomeBillingHistoryInTx(
    tx: Tx,
    input: Readonly<{ targetId: string; cursor?: string | null | undefined; limit?: number | undefined }>,
): Promise<HomeAuditListResult> {
    const limit = input.limit ?? HOME_AUDIT_PAGE_LIMIT_DEFAULT_V1;
    const before = input.cursor ? readCursor(input.cursor) : null;
    if (input.cursor && !before) return { status: 'invalid_cursor' };

    const { sql, identifier, dialect } = storageSql();
    const id = identifier('id');
    const at = identifier('at');
    const source = identifier('sourceRank');
    let boundary = sql.empty;
    if (before) {
        const timestamp = sqlTimestampParam(sql, dialect, before.at);
        boundary = sql.sql`WHERE
            ${at} < ${timestamp} OR (${at} = ${timestamp} AND
                (${source} < ${before.source} OR (${source} = ${before.source} AND ${id} < ${before.id})))`;
    }
    const ordered = await tx.$queryRaw<{ id: string; sourceRank: number | bigint }[]>(sql.sql`
        SELECT ${id}, ${source} FROM (
            SELECT ${id}, ${at}, ${AUDIT} AS ${source} FROM ${identifier('HomeAdministrationEvent')}
            WHERE ${identifier('targetKind')} = 'account' AND ${identifier('targetId')} = ${input.targetId}
                AND ${identifier('action')} IN (${sql.join(HOME_BILLING_AUDIT_ACTIONS_V1)})
            UNION ALL
            SELECT ${id}, ${identifier('occurredAt')} AS ${at}, ${MOVEMENT} AS ${source}
            FROM ${identifier('BillingRevenueEntry')}
            WHERE ${identifier('accountId')} = ${input.targetId}
                AND ${identifier('kind')} IN (${sql.join(Object.keys(movementKinds))})
                AND (${identifier('kind')} <> 'dispute' OR ${identifier('grossCents')} <> 0)
        ) AS ${identifier('billingHistory')}
        ${boundary}
        ORDER BY ${at} DESC, ${source} DESC, ${id} DESC
        LIMIT ${limit + 1}
    `);
    const page = ordered.slice(0, limit);
    const auditIds = page.filter(row => Number(row.sourceRank) === AUDIT).map(row => row.id);
    const movementIds = page.filter(row => Number(row.sourceRank) === MOVEMENT).map(row => row.id);
    const auditRows = auditIds.length ? await tx.homeAdministrationEvent.findMany({ where: { id: { in: auditIds } } }) : [];
    const movements = movementIds.length ? await tx.billingRevenueEntry.findMany({
        where: { id: { in: movementIds } },
        select: { id: true, occurredAt: true, kind: true, grossCents: true, currency: true },
    }) : [];
    const auditById = new Map((await projectHomeAdministrationEventsInTx(tx, auditRows)).map(event => [event.id, event]));
    const movementsById = new Map(movements.map(movement => [movement.id, movement]));
    const billingHistory: HomeBillingHistoryEntryV1[] = [];
    for (const row of page) {
        if (Number(row.sourceRank) === AUDIT) {
            const event = auditById.get(row.id);
            if (event) billingHistory.push({ kind: 'audit', event });
        } else {
            const entry = movementsById.get(row.id)!;
            billingHistory.push({
                kind: 'movement', id: entry.id, at: entry.occurredAt.getTime(),
                movement: movementKinds[entry.kind as keyof typeof movementKinds],
                grossCents: entry.grossCents, currency: entry.currency,
            });
        }
    }
    const last = page.at(-1);
    const nextCursor = ordered.length > limit && last ? encodeKeysetCursorV1({
        queryKey: CURSOR_QUERY,
        parts: [Number(last.sourceRank) === AUDIT
            ? auditRows.find(row => row.id === last.id)!.at.getTime()
            : movementsById.get(last.id)!.occurredAt.getTime(), Number(last.sourceRank), last.id],
    }) : null;
    return { status: 'ok', result: { items: [], billingHistory, nextCursor } };
}
