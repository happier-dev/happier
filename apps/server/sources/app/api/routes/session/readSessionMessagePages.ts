import { decodeStoredSessionMessages } from "@/storage/sessionMessageContent";
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { SESSION_ACCESS_SESSION_BATCH_SIZE } from '@/app/session/access/sessionAccess';
import { readSessionTranscriptRowsInTx, sessionTranscriptReadDenial, type SessionTranscriptAccessWitness } from '@/app/session/access/readSessionTranscriptRows';
import { resolveSessionTranscriptPublicationCeiling } from '@/app/session/sessionTranscriptPublicationPolicy';
import { projectSessionMessageAccountActors } from '@/app/session/messages/projectSessionMessageAccountActors';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { readSessionMessagePage } from './readSessionMessagePage';
import { SESSION_BATCH_MESSAGE_ROLES, SESSION_MESSAGE_PAGE_DEFAULT_LIMIT, SESSION_MESSAGE_PAGE_ROW_SELECT, buildRequestedMessageRoleWhere, isAdmittedSessionListPreviewRequest, findAvailableSessionToolOutputs, projectSessionMessagePage, POSTGRES_SESSION_MESSAGE_PAGE_COLUMNS_SQL, getPostgresSessionMessageRawReader, normalizePostgresSessionMessageRawRow, collectAvailableSessionToolOutputsFromProjection, type PostgresSessionMessagePageRawRow, type SessionMessagePageResponse, type SessionMessagePageRow, } from './sessionMessagePageProjection';
import { SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1 } from '@happier-dev/protocol/sessions/messages/sessionTranscriptPageLimits';
import { SESSION_LIST_PREVIEW_MESSAGE_ROLES } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import { PRESENT_USER_REQUIRED_ERROR } from '@/app/api/utils/apiTokenRouteAdmission';
import { readMessageReactionsForTargetsInTx } from '@/app/expressions/messageReactions';
export type { SessionTranscriptAccessWitness } from '@/app/session/access/readSessionTranscriptRows';

/** Read one bounded first page per admitted Session in the containing snapshot. */
export async function readSessionMessagePages(input: Readonly<{
    userId: string;
    sessionIds: readonly string[];
    authentication: SessionAccessAuthentication;
    /** Derived evidence consumers do not need transcript author presentation. */
    includeAccountActors?: boolean;
    latestMessageOnly?: true;
    messageAfterSeqBySessionId?: ReadonlyMap<string, number>;
    /** Initial detail pages use the scalar route's default main-chain scope and role selection. */
    scope?: 'main';
    previewRequest?: Parameters<typeof readSessionMessagePage>[0]['previewRequest'];
}>, snapshot?: Readonly<{
    tx?: Tx;
    /** Present entries carry the admitted transcript decision, including an absent Session. */
    transcriptAccess?: ReadonlyMap<string, SessionTranscriptAccessWitness>;
}>): Promise<ReadonlyMap<string, PromiseSettledResult<SessionMessagePageResponse>>> {
    const ids = [...new Set(input.sessionIds)];
    const results = new Map<string, PromiseSettledResult<SessionMessagePageResponse>>();
    const { latestMessageOnly, messageAfterSeqBySessionId } = input;
    const forward = messageAfterSeqBySessionId !== undefined;
    const direction = forward ? 'asc' : 'desc';
    const mainChainOnly = latestMessageOnly || input.scope === 'main';
    const roles = latestMessageOnly ? SESSION_LIST_PREVIEW_MESSAGE_ROLES : forward || input.scope === 'main' ? [] : SESSION_BATCH_MESSAGE_ROLES;
    const limit = latestMessageOnly ? 1 : forward ? SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1 : SESSION_MESSAGE_PAGE_DEFAULT_LIMIT;
    const readLimit = latestMessageOnly ? limit : limit + 1;
    const includeAccountActors = !latestMessageOnly && input.includeAccountActors !== false;
    const admittedIds = ids.filter(sessionId => {
        const query = input.scope === 'main' ? { scope: 'main' } : forward
            ? { scope: 'all', afterSeq: messageAfterSeqBySessionId.get(sessionId) }
            : { scope: 'all', roles: SESSION_BATCH_MESSAGE_ROLES.join(',') };
        if (!isAdmittedSessionListPreviewRequest({ sessionId, query, request: input.previewRequest ?? {} })) {
            results.set(sessionId, { status: 'fulfilled', value: { status: 403, body: { error: PRESENT_USER_REQUIRED_ERROR } } });
            return false;
        }
        return true;
    });
    if (!admittedIds.length)
        return results;
    const capture = <T>(read: (tx: Tx) => Promise<T>) => snapshot?.tx ? read(snapshot.tx) : inReadSnapshot(read);
    const transcriptAccess = snapshot?.transcriptAccess;
    for (let offset = 0; offset < admittedIds.length; offset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
        const batch = admittedIds.slice(offset, offset + SESSION_ACCESS_SESSION_BATCH_SIZE);
        try {
            const captured = await capture(async (tx) => {
                const pages = new Map<string, {
                    rows: SessionMessagePageRow[];
                    actors: Awaited<ReturnType<typeof projectSessionMessageAccountActors>> | undefined;
                    availableToolOutputIds: ReadonlySet<string> | undefined;
                }>();
                let reactionFactsByTarget: Awaited<ReturnType<typeof readMessageReactionsForTargetsInTx>> | undefined;
                const denials = new Map<string, SessionMessagePageResponse>();
                const failures = new Map<string, PromiseRejectedResult>();
                // SQL identifiers are static here; only values enter the parameterized query.
                const mysql = getDbProviderFromEnv(process.env, 'postgres') === 'mysql';
                const column = (name: 'SessionMessage' | 'sessionId' | 'seq' | 'messageRole' | 'sidechainId') => prismaRuntime.raw(mysql ? '`' + name + '`' : '"' + name + '"');
                const table = column('SessionMessage'), sid = column('sessionId'), seq = column('seq'), role = column('messageRole');
                const sidechainId = column('sidechainId');
                const roleWhere = buildRequestedMessageRoleWhere(roles);
                const unreadIds = transcriptAccess ? batch.filter(id => !transcriptAccess.has(id)) : batch;
                const access = unreadIds.length ? await readSessionTranscriptRowsInTx(tx, {
                    accountId: input.userId, sessionIds: unreadIds, authentication: input.authentication,
                }) : undefined;
                const allowed = batch.flatMap(sessionId => {
                    const witness = transcriptAccess?.get(sessionId);
                    const decision = witness === undefined ? access?.decisions.get(sessionId) : witness?.decision;
                    if (decision?.status === 'allowed')
                        return [witness?.row ?? access!.rows.get(sessionId)!];
                    denials.set(sessionId, sessionTranscriptReadDenial(decision));
                    return [];
                });
                // Each indexed subquery reads at most the existing page + lookahead.
                // On PostgreSQL, one UNION ALL query returns the bounded rows and
                // inline `hasToolOutput` boolean directly, replacing the 3-query
                // range + findMany + findAvailableSessionToolOutputs pipeline.
                const pgMessageReader = getPostgresSessionMessageRawReader(tx);
                for (const chunk of portableQueryChunks({ values: allowed, bindingsPerValue: roles.length + (forward ? 4 : 3) })) {
                    if (pgMessageReader) {
                        const params: unknown[] = [];
                        const orderSql = forward ? 'ASC' : 'DESC';
                        const branches = chunk.map(session => {
                            const ceiling = resolveSessionTranscriptPublicationCeiling(session);
                            const afterSeq = messageAfterSeqBySessionId?.get(session.id);
                            params.push(session.id);
                            const clauses: string[] = [`"sessionId" = $${params.length}`];
                            if (roles.length > 0) {
                                params.push([...roles]);
                                clauses.push(`("messageRole" = ANY($${params.length}::text[]) OR "messageRole" IS NULL)`);
                            }
                            if (mainChainOnly) {
                                clauses.push('"sidechainId" IS NULL');
                            }
                            if (ceiling !== null) {
                                params.push(ceiling);
                                clauses.push(`"seq" <= $${params.length}`);
                            }
                            if (afterSeq !== undefined) {
                                params.push(afterSeq);
                                clauses.push(`"seq" > $${params.length}`);
                            }
                            params.push(readLimit);
                            return `(SELECT ${POSTGRES_SESSION_MESSAGE_PAGE_COLUMNS_SQL} FROM "SessionMessage" WHERE ${clauses.join(' AND ')} ORDER BY "seq" ${orderSql} LIMIT $${params.length})`;
                        });
                        const batchSql = branches.length === 1
                            ? branches[0]!.slice(1, -1)
                            : `SELECT * FROM (${branches.join(' UNION ALL ')}) AS session_message_batch`;
                        const rawRows = await pgMessageReader.$queryRawUnsafe<PostgresSessionMessagePageRawRow[]>(
                            batchSql,
                            ...params,
                        );
                        if (!rawRows.length) continue;
                        const bySession = new Map<string, ReturnType<typeof normalizePostgresSessionMessageRawRow>[]>();
                        for (const rawRow of rawRows) {
                            const normalized = normalizePostgresSessionMessageRawRow(rawRow);
                            const sessionRows = bySession.get(normalized.sessionId) ?? [];
                            sessionRows.push(normalized);
                            bySession.set(normalized.sessionId, sessionRows);
                        }
                        const visible = new Map<string, (SessionMessagePageRow & Readonly<{ hasToolOutput: boolean }>)[]>();
                        for (const [sessionId, sessionRows] of bySession) {
                            sessionRows.sort((left, right) => forward ? left.seq - right.seq : right.seq - left.seq);
                            try {
                                visible.set(sessionId, decodeStoredSessionMessages(sessionRows));
                            } catch (reason) {
                                failures.set(sessionId, { status: 'rejected', reason });
                            }
                        }
                        const pageRows = latestMessageOnly ? [] : [...visible.values()].flatMap(rows => rows.slice(0, limit));
                        const availableToolOutputIds = latestMessageOnly
                            ? undefined
                            : collectAvailableSessionToolOutputsFromProjection(pageRows);
                        const actors = includeAccountActors ? await projectSessionMessageAccountActors(tx, pageRows) : undefined;
                        // The scalar page's reaction projection, read once for the whole batch; list previews carry none.
                        reactionFactsByTarget = latestMessageOnly ? undefined : await readMessageReactionsForTargetsInTx(tx, 'session_message', pageRows.map(row => row.id));
                        let actorIndex = 0;
                        for (const [sessionId, rows] of visible) {
                            const count = Math.min(rows.length, limit);
                            pages.set(sessionId, { rows, actors: actors?.slice(actorIndex, actorIndex + count), availableToolOutputIds });
                            actorIndex += count;
                        }
                        continue;
                    }
                    const ranges = await tx.$queryRaw<Array<{
                        session_id: string;
                        min_seq: number | bigint;
                        max_seq: number | bigint;
                    }>>(prismaRuntime.sql `
                        SELECT session_id, MIN(page_seq) AS min_seq, MAX(page_seq) AS max_seq FROM (
                            ${prismaRuntime.join(chunk.map(session => {
                        const ceiling = resolveSessionTranscriptPublicationCeiling(session);
                        const afterSeq = messageAfterSeqBySessionId?.get(session.id);
                        return prismaRuntime.sql `SELECT * FROM (
                                    SELECT ${sid} AS session_id, ${seq} AS page_seq FROM ${table}
                                    WHERE ${sid} = ${session.id}
                                    ${roles.length ? prismaRuntime.sql`AND (${role} IN (${prismaRuntime.join([...roles])}) OR ${role} IS NULL)` : prismaRuntime.empty}
                                    ${mainChainOnly ? prismaRuntime.sql`AND ${sidechainId} IS NULL` : prismaRuntime.empty}
                                    ${ceiling === null ? prismaRuntime.empty : prismaRuntime.sql `AND ${seq} <= ${ceiling}`}
                                    ${afterSeq === undefined ? prismaRuntime.empty : prismaRuntime.sql`AND ${seq} > ${afterSeq}`}
                                    ORDER BY ${seq} ${prismaRuntime.raw(forward ? 'ASC' : 'DESC')} LIMIT ${readLimit}
                                ) session_page`;
                    }), ' UNION ALL ')}
                        ) session_pages GROUP BY session_id`);
                    if (!ranges.length)
                        continue;
                    const rows = await tx.sessionMessage.findMany({ where: {
                            sessionId: { in: chunk.map(session => session.id) },
                            ...(mainChainOnly ? { sidechainId: null } : {}),
                            AND: [roleWhere ?? {}, { OR: ranges.map(range => ({ sessionId: range.session_id,
                                        seq: { gte: Number(range.min_seq), lte: Number(range.max_seq) } })) }],
                        }, orderBy: { seq: direction }, select: SESSION_MESSAGE_PAGE_ROW_SELECT });
                    const bySession = new Map<string, typeof rows>();
                    for (const row of rows) {
                        const sessionRows = bySession.get(row.sessionId) ?? [];
                        sessionRows.push(row);
                        bySession.set(row.sessionId, sessionRows);
                    }
                    const visible = new Map<string, SessionMessagePageRow[]>();
                    for (const [sessionId, sessionRows] of bySession) {
                        try {
                            visible.set(sessionId, decodeStoredSessionMessages(sessionRows));
                        } catch (reason) {
                            failures.set(sessionId, { status: 'rejected', reason });
                        }
                    }
                    const pageRows = latestMessageOnly ? [] : [...visible.values()].flatMap(rows => rows.slice(0, limit));
                    const availableToolOutputIds = latestMessageOnly ? undefined : await findAvailableSessionToolOutputs(tx, pageRows);
                    const actors = includeAccountActors ? await projectSessionMessageAccountActors(tx, pageRows) : undefined;
                    // The scalar page's reaction projection, read once for the whole batch; list previews carry none.
                    reactionFactsByTarget = latestMessageOnly ? undefined : await readMessageReactionsForTargetsInTx(tx, 'session_message', pageRows.map(row => row.id));
                    let actorIndex = 0;
                    for (const [sessionId, rows] of visible) {
                        const count = Math.min(rows.length, limit);
                        pages.set(sessionId, { rows, actors: actors?.slice(actorIndex, actorIndex + count), availableToolOutputIds });
                        actorIndex += count;
                    }
                }
                return { pages, denials, failures, reactionFactsByTarget };
            });
            for (const sessionId of batch) {
                try {
                    const denied = captured.denials.get(sessionId);
                    const page = captured.pages.get(sessionId);
                    results.set(sessionId, captured.failures.get(sessionId) ?? { status: 'fulfilled', value: denied ?? projectSessionMessagePage({
                            sessionId, afterSeq: messageAfterSeqBySessionId?.get(sessionId), resultMessages: page?.rows.slice(0, limit) ?? [],
                            hasMore: (page?.rows.length ?? 0) > limit,
                            availableToolOutputIds: page?.availableToolOutputIds,
                            reactionFactsByTarget: captured.reactionFactsByTarget,
                            turnProjectionNextBeforeSeq: null, pageAccountActors: includeAccountActors ? page?.actors ?? [] : undefined,
                            sessionListPreviewProjection: latestMessageOnly === true, externalShareableProjection: false, turnProjection: false,
                        }) });
                }
                catch (reason) {
                    results.set(sessionId, { status: 'rejected', reason });
                }
            }
        } catch (reason) {
            for (const sessionId of batch) results.set(sessionId, { status: 'rejected', reason });
        }
    }
    return results;
}
