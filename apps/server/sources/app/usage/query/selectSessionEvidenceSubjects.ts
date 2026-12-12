import { expandAgentRoutingIdAliases } from '@happier-dev/agents/runtime/identity/routing';
import type { UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsageQueryPeriod } from '@happier-dev/protocol/inputs/usageQuery';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { resolveSessionAccessDecisionsForSessionsInTx } from '@/app/session/access/sessionAccess';
import { resolveEffectiveSessionAccessWhere } from '@/app/session/access/sessionAccessWhere';
import type { Tx } from '@/storage/inTx';
import { prismaRuntime } from '@/storage/prisma';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { sessionEvidenceSql } from './sessionEvidenceSql';

/** Named wakes admit only their exact candidate headers. */
export async function readSessionEvidenceCandidateIdsInTx(tx: Tx, input: Readonly<{
    accountId: string; authentication: SessionAccessAuthentication; candidateIds: readonly string[];
}>): Promise<string[]> {
    const decisions = await resolveSessionAccessDecisionsForSessionsInTx(tx, {
        accountId: input.accountId, authentication: input.authentication,
        capability: 'readTranscript', sessionIds: input.candidateIds,
    });
    return [...decisions].flatMap(([id, decision]) => decision.status === 'allowed' ? [id] : []);
}

/** Keep the access snapshot shared by cold demands in this read transaction. */
export function createSessionEvidenceWindowSelectorInTx(tx: Tx, input: Readonly<{
    accountId: string; authentication: SessionAccessAuthentication; nowMs: number;
}>): (query: UsageQuery) => Promise<string[]> {
    const readScope = async () => {
        const access = await resolveEffectiveSessionAccessWhere({ tx, accountId: input.accountId,
            authentication: input.authentication, capability: 'readTranscript', mode: 'effective_access_v1' });
        if (!access.ownedScope) return undefined;
        // Recipient time is intentionally conservative. Keep the publication and grant
        // predicates with Session access, and give the window selector just their IDs.
        const recipients = access.recipientWhere
            ? await tx.session.findMany({ where: access.recipientWhere, select: { id: true } }) : [];
        return { owned: access.ownedScope, recipientIds: recipients.map(row => row.id) };
    };
    let scope: ReturnType<typeof readScope> | undefined;
    const windows = new Map<string, string[]>();
    return async query => {
        const window = resolveEvidenceWindow(query, input.nowMs);
        const key = JSON.stringify(window);
        const selected = windows.get(key);
        if (selected) return selected;
        const accessScope = await (scope ??= readScope());
        const ids = accessScope ? await readSessionEvidenceSubjectsInWindowInTx(tx, {
            accountId: input.accountId, accessScope, ...window,
        }) : [];
        windows.set(key, ids);
        return ids;
    };
}

type EvidenceSubjectScope =
    | Readonly<{ candidateIds: readonly string[] }>
    | Readonly<{ accessScope: {
        owned: Readonly<{ accountId: string; sessionId?: string }>;
        recipientIds: readonly string[];
    } }>;

/** Bind each selector set once. MySQL uses the same collation as the destination expression. */
function evidenceIdSetSubquery(dialect: ReturnType<typeof sessionEvidenceSql>['dialect'], ids: readonly string[],
    mysqlCollation: 'utf8mb4_unicode_ci' | 'utf8mb4_bin') {
    const input = JSON.stringify(ids);
    if (dialect === 'postgres') return prismaRuntime.sql`SELECT jsonb_array_elements_text(${input}::jsonb)`;
    if (dialect === 'mysql') return prismaRuntime.sql`SELECT JSON_UNQUOTE(selector.value) COLLATE ${prismaRuntime.raw(mysqlCollation)}
        FROM JSON_TABLE(${input}, '$[*]' COLUMNS (value JSON PATH '$')) AS selector`;
    return prismaRuntime.sql`SELECT value FROM json_each(${input})`;
}

/** Window predicates use producer timing; unrelated protected bodies stay in storage. */
export async function selectSessionEvidenceSubjectsInTx(tx: Tx, input: Readonly<{
    accountId: string; query: UsageQuery; nowMs: number;
}> & EvidenceSubjectScope): Promise<string[]> {
    return readSessionEvidenceSubjectsInWindowInTx(tx, { ...input, ...resolveEvidenceWindow(input.query, input.nowMs) });
}

function resolveEvidenceWindow(query: UsageQuery, nowMs: number) {
    const period = resolveUsageQueryPeriod(query, nowMs);
    return { start: period.startMs ?? 0, end: period.endMs ?? nowMs,
        query: { agents: query.agents, machines: query.machines } };
}

async function readSessionEvidenceSubjectsInWindowInTx(tx: Tx, input: Readonly<{ accountId: string }>
    & ReturnType<typeof resolveEvidenceWindow> & EvidenceSubjectScope): Promise<string[]> {
    const j = sessionEvidenceSql();
    const c = (alias: string, key: string) => alias + '.' + j.column(key);
    const { start, end } = input;
    const inWindow = (expression: string) => prismaRuntime.sql`(${prismaRuntime.raw(expression)} >= ${start} AND ${prismaRuntime.raw(expression)} < ${end})`;
    const numeric = (value: string) => `CASE WHEN ${j.type(value)} IN ('number','integer','real','double','decimal')
        THEN CAST(${j.text(value)} AS ${j.dialect === 'postgres' ? 'double precision' : j.dialect === 'mysql' ? 'DECIMAL(65,10)' : 'REAL'}) ELSE NULL END`;
    const dateMs = (value: string) => j.dialect === 'postgres' ? `(EXTRACT(EPOCH FROM ${value})*1000)`
        : j.dialect === 'mysql' ? `(UNIX_TIMESTAMP(${value})*1000)` : value;
    // Identity filters still consume the canonical physical metadata paths.
    const metadata = j.parseText(c('s', 'metadata'));
    const ownerEnvelope = j.parseText(c('s', 'ownerMetadata'));
    const timing = j.nativeJson(c('s', 'usageTimingV1'));
    const activityWindow = prismaRuntime.sql`(${prismaRuntime.raw(dateMs(c('s', 'updatedAt')))}>=${start}
        OR ${prismaRuntime.raw(dateMs(c('s', 'lastActiveAt')))}>=${start})`;
    // This is an unknown-coverage fallback, never a substitute timing proof.
    // The owner accepts omitting orphaned legacy waits in silent old Sessions;
    // the independent Turn predicate below still retains overlapping live work.
    const boundsRelevant = (value: string, unknownWindow = activityWindow) => prismaRuntime.sql`(CASE
        WHEN ${prismaRuntime.raw(j.type(value))} IS NULL OR ${prismaRuntime.raw(j.type(value))}<>'object'
            OR COALESCE(${prismaRuntime.raw(numeric(j.json(value, 'v')))},0)<>1 THEN ${unknownWindow}
        WHEN ${prismaRuntime.raw(j.text(value, 'minMs'))} IS NULL AND ${prismaRuntime.raw(j.text(value, 'maxMs'))} IS NULL THEN FALSE
        WHEN ${prismaRuntime.raw(j.type(j.json(value, 'minMs')))} IN ('number','integer','real','double','decimal')
            THEN (${prismaRuntime.raw(numeric(j.json(value, 'minMs')))}<${end}
                AND (${prismaRuntime.raw(j.text(value, 'maxMs'))} IS NULL
                    OR ${prismaRuntime.raw(numeric(j.json(value, 'maxMs')))}>=${start}))
        ELSE ${unknownWindow} END)`;
    const metadataWindow = boundsRelevant(j.json(timing, 'metadata'));
    const stateWindow = boundsRelevant(j.json(timing, 'agentState'));
    // Recipients cannot observe owner-private timing through membership. Finite
    // publication may also hide live row activity, so keep them conservative.
    const privateDocumentsWindow = prismaRuntime.sql`(${prismaRuntime.raw(c('s', 'accountId'))}<>${input.accountId}
        OR ${metadataWindow} OR ${stateWindow})`;
    const messageWindow = prismaRuntime.sql`EXISTS (SELECT 1 FROM ${prismaRuntime.raw(j.column('SessionMessage'))} m
        WHERE ${prismaRuntime.raw(c('m', 'sessionId'))}=${prismaRuntime.raw(c('s', 'id'))}
        AND (${inWindow(dateMs(c('m', 'createdAt')))} OR ${boundsRelevant(j.nativeJson(c('m', 'usageTimingV1')),
            prismaRuntime.sql`(${activityWindow} OR ${prismaRuntime.raw(dateMs(c('m', 'updatedAt')))}>=${start})`)}))`;
    const turnWindow = prismaRuntime.sql`EXISTS (SELECT 1 FROM ${prismaRuntime.raw(j.column('SessionTurn'))} t
        WHERE ${prismaRuntime.raw(c('t', 'sessionId'))}=${prismaRuntime.raw(c('s', 'id'))}
        AND ${prismaRuntime.raw(c('t', 'startedAt'))}<${end}
        AND (${prismaRuntime.raw(c('t', 'terminalAt'))} IS NULL OR ${prismaRuntime.raw(c('t', 'terminalAt'))}>${start}))`;
    const createdOrigin = prismaRuntime.sql`(${prismaRuntime.raw(c('s', 'originKind'))} IN ('session','execution_run')
        AND ${inWindow(dateMs(c('s', 'createdAt')))})`;
    // Manager reports are intentionally untimed in the canonical Usage fold.
    const managerReport = prismaRuntime.sql`EXISTS (SELECT 1 FROM ${prismaRuntime.raw(j.column('SessionFollowEdge'))} manager
        WHERE ${prismaRuntime.raw(c('manager', 'managerSourceSessionId'))}=${prismaRuntime.raw(c('s', 'id'))})`;
    // Content mode and owner-document encryption independently hide filter identity.
    const opaqueFacts = prismaRuntime.sql`(${prismaRuntime.raw(c('s', 'encryptionMode'))}<>'plain'
        OR (${prismaRuntime.raw(c('s', 'metadataLayoutVersion'))}=1 AND ${prismaRuntime.raw(j.text(ownerEnvelope, 't'))}='encrypted'))`;
    const agentFilter = input.query.agents.length ? prismaRuntime.sql`AND (${opaqueFacts} OR EXISTS (SELECT 1 FROM ${prismaRuntime.raw(j.column('SessionTurn'))} a
        WHERE ${prismaRuntime.raw(c('a', 'sessionId'))}=${prismaRuntime.raw(c('s', 'id'))}
        AND ${prismaRuntime.raw(c('a', 'agentId'))} IN (${evidenceIdSetSubquery(j.dialect, expandAgentRoutingIdAliases(input.query.agents), 'utf8mb4_unicode_ci')})))` : prismaRuntime.empty;
    const machineFilter = input.query.machines.length ? prismaRuntime.sql`AND (
        ${opaqueFacts}
        OR (${prismaRuntime.raw(j.machineId(metadata, ownerEnvelope, c('s', 'metadataLayoutVersion')))})
            IN (${evidenceIdSetSubquery(j.dialect, input.query.machines, 'utf8mb4_bin')}))` : prismaRuntime.empty;
    const filters = prismaRuntime.sql`${agentFilter} ${machineFilter}`;
    // Known bounds retain exact handling in both modes; only unknowns use activity.
    const predicate = prismaRuntime.join([privateDocumentsWindow, turnWindow, messageWindow, createdOrigin, managerReport], ' OR ');
    const idColumn = prismaRuntime.raw(j.column('id'));
    const id = prismaRuntime.raw(c('s', 'id'));
    const select = (scope: ReturnType<typeof prismaRuntime.sql>) => prismaRuntime.sql`
        SELECT ${id} AS ${idColumn}
        FROM ${prismaRuntime.raw(j.column('Session'))} s
        WHERE ${scope} AND (${predicate}) ${filters}`;
    const read = async (scopes: readonly ReturnType<typeof prismaRuntime.sql>[]) => {
        const rows = await tx.$queryRaw<{ id: string }[]>(prismaRuntime.sql`
            ${prismaRuntime.join(scopes.map(select), ' UNION ALL ')} ORDER BY ${idColumn}`);
        return rows.map(row => row.id);
    };
    if ('accessScope' in input) {
        const { owned, recipientIds } = input.accessScope;
        const exact = owned.sessionId === undefined ? prismaRuntime.empty : prismaRuntime.sql`AND ${id}=${owned.sessionId}`;
        const owner = prismaRuntime.sql`${prismaRuntime.raw(c('s', 'accountId'))}=${owned.accountId} ${exact}`;
        // Disjoint owner and recipient arms can use their own indexes. Passing
        // the admitted recipient IDs as one set avoids per-chunk window reads.
        return read(recipientIds.length === 0 ? [owner]
            : [owner, prismaRuntime.sql`${id} IN (${evidenceIdSetSubquery(j.dialect, recipientIds, 'utf8mb4_unicode_ci')})`]);
    }

    const selected: string[] = [];
    // The fixed binds are period predicates, not a product subject cap.
    for (const chunk of portableQueryChunks({ values: input.candidateIds, bindingsPerValue: 1,
        fixedBindings: predicate.values.length + filters.values.length })) {
        const ids = await read([prismaRuntime.sql`${id} IN (${prismaRuntime.join(chunk)})`]);
        for (const selectedId of ids) selected.push(selectedId);
    }
    return selected;
}
