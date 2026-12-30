import type { Prisma } from "@prisma/client";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { storageSql } from "@/storage/storageSql";

import {
    deriveSessionTurnTranscriptAnchorProjection,
} from "./sessionTurnTranscriptAnchorProjection";

export const SESSION_TURN_TRANSCRIPT_ANCHOR_PROJECTION_BACKFILL_PAGE_MAX = 500;

type BackfillClient = Pick<Prisma.TransactionClient, "sessionTurn">
    & Partial<Pick<Prisma.TransactionClient, "$executeRaw">>;

type SessionTurnTranscriptAnchorProjectionRow = Readonly<{
    id: string;
    transcriptAnchorsJson: string | null;
    transcriptAnchorProjectionVersion: number;
    transcriptAnchorMinSeq: number | null;
    transcriptAnchorMaxSeq: number | null;
}>;

function resolvePageLimit(value: number | undefined): number {
    return Math.max(
        1,
        Math.min(
            SESSION_TURN_TRANSCRIPT_ANCHOR_PROJECTION_BACKFILL_PAGE_MAX,
            Math.floor(value ?? 100),
        ),
    );
}

async function readProjectionRows(params: Readonly<{
    db: BackfillClient;
    sessionId: string;
    afterId?: string;
    limit: number;
}>): Promise<readonly SessionTurnTranscriptAnchorProjectionRow[]> {
    return await params.db.sessionTurn.findMany({
        where: {
            sessionId: params.sessionId,
            transcriptAnchorProjectionVersion: 0,
            ...(params.afterId === undefined ? {} : { id: { gt: params.afterId } }),
        },
        orderBy: { id: "asc" },
        take: params.limit,
        select: {
            id: true,
            transcriptAnchorsJson: true,
            transcriptAnchorProjectionVersion: true,
            transcriptAnchorMinSeq: true,
            transcriptAnchorMaxSeq: true,
        },
    });
}

/**
 * Derive every scalar only from the current row JSON. The snapshot predicate
 * lets a concurrent capable writer win without this recovery pass restoring a
 * stale projection over its newer anchors.
 */
export async function backfillSessionTurnTranscriptAnchorProjectionPage(params: Readonly<{
    db: BackfillClient;
    sessionId: string;
    afterId?: string;
    limit?: number;
}>): Promise<Readonly<{ processed: number; updated: number; nextAfterId: string | null }>> {
    const limit = resolvePageLimit(params.limit);
    const rows = await readProjectionRows({
        db: params.db,
        sessionId: params.sessionId,
        ...(params.afterId === undefined ? {} : { afterId: params.afterId }),
        limit,
    });
    return await writeProjectionRows({ db: params.db, sessionId: params.sessionId, rows, limit });
}

async function writeProjectionRows(params: Readonly<{
    db: BackfillClient;
    sessionId: string;
    rows: readonly SessionTurnTranscriptAnchorProjectionRow[];
    limit: number;
}>) {
    const { rows, limit } = params;
    let updated = 0;

    if (rows.length > 1 && typeof params.db.$executeRaw === "function") {
        const prepared = rows.map((row) => ({
            row,
            projection: deriveSessionTurnTranscriptAnchorProjection(row.transcriptAnchorsJson),
        }));
        const { sql, identifier } = storageSql();
        const table = identifier("SessionTurn");
        const idCol = identifier("id");
        const sessionIdCol = identifier("sessionId");
        const anchorsCol = identifier("transcriptAnchorsJson");
        const versionCol = identifier("transcriptAnchorProjectionVersion");
        const minSeqCol = identifier("transcriptAnchorMinSeq");
        const maxSeqCol = identifier("transcriptAnchorMaxSeq");
        const nullableEq = (col: Prisma.Sql, value: string | number | null) =>
            value === null ? sql.sql`${col} IS NULL` : sql.sql`${col} = ${value}`;
        const nullableIntValue = (value: number | null) =>
            value === null ? sql.sql`NULL` : sql.sql`${value}`;

        for (const chunk of portableQueryChunks({ values: prepared, bindingsPerValue: 10, fixedBindings: 3 })) {
            const minCases = sql.join(
                chunk.map(({ row, projection }) => sql.sql`WHEN ${row.id} THEN ${nullableIntValue(projection.transcriptAnchorMinSeq)}`),
                " ",
            );
            const maxCases = sql.join(
                chunk.map(({ row, projection }) => sql.sql`WHEN ${row.id} THEN ${nullableIntValue(projection.transcriptAnchorMaxSeq)}`),
                " ",
            );
            const predicates = sql.join(
                chunk.map(({ row }) => sql.sql`(${idCol} = ${row.id} AND ${versionCol} = ${row.transcriptAnchorProjectionVersion} AND ${nullableEq(anchorsCol, row.transcriptAnchorsJson)} AND ${nullableEq(minSeqCol, row.transcriptAnchorMinSeq)} AND ${nullableEq(maxSeqCol, row.transcriptAnchorMaxSeq)})`),
                " OR ",
            );
            updated += await params.db.$executeRaw(sql.sql`
                UPDATE ${table}
                SET ${versionCol} = 1,
                    ${minSeqCol} = CASE ${idCol} ${minCases} ELSE ${minSeqCol} END,
                    ${maxSeqCol} = CASE ${idCol} ${maxCases} ELSE ${maxSeqCol} END
                WHERE ${sessionIdCol} = ${params.sessionId}
                    AND (${predicates})
            `);
        }
    } else {
        for (const row of rows) {
            const projection = deriveSessionTurnTranscriptAnchorProjection(row.transcriptAnchorsJson);
            const result = await params.db.sessionTurn.updateMany({
                where: {
                    id: row.id,
                    transcriptAnchorsJson: row.transcriptAnchorsJson,
                    transcriptAnchorProjectionVersion: row.transcriptAnchorProjectionVersion,
                    transcriptAnchorMinSeq: row.transcriptAnchorMinSeq,
                    transcriptAnchorMaxSeq: row.transcriptAnchorMaxSeq,
                },
                data: projection,
            });
            updated += result.count;
        }
    }

    return {
        processed: rows.length,
        updated,
        nextAfterId: rows.length === limit ? rows.at(-1)?.id ?? null : null,
    };
}

/**
 * Prepare only an admitted Session, outside the transcript read snapshot. Each
 * page commits independently using the converter's existing transaction bound.
 * Current writers publish JSON and v1 scalars together, so the indexed v0 range
 * contains only predecessor rows; interrupted requests resume on their next read.
 */
export async function ensureSessionTurnTranscriptAnchorProjection(sessionId: string, signal?: AbortSignal): Promise<void> {
    const limit = resolvePageLimit(undefined);
    let afterId: string | undefined;
    while (true) {
        signal?.throwIfAborted();
        const rows = await inReadSnapshot(tx => readProjectionRows({ db: tx, sessionId, afterId, limit }), {
            singleStatementRead: true,
            signal,
        });
        signal?.throwIfAborted();
        if (rows.length === 0) return;
        const page = await inTx(tx => writeProjectionRows({ db: tx, sessionId, rows, limit }));
        signal?.throwIfAborted();
        if (page.nextAfterId === null) return;
        afterId = page.nextAfterId;
    }
}
