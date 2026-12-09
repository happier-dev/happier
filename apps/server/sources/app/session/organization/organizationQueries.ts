import { artifactReceivedCandidateArms, readArtifactCandidateAccessInTx } from '@/app/artifacts/artifactAccessService';
import { readAccessibleArtifactIdsInTx } from '@/app/artifacts/artifactGrantStorageAdapter';
import { artifactVisibleWhere } from '@/app/artifacts/artifactClassification';
import type { Prisma } from "@prisma/client";
import { type SessionOrganizationSnapshotRequest } from '@happier-dev/protocol/sessions/organization/snapshot';

import { inReadSnapshot, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { captureReadSnapshot } from "@/storage/captureReadSnapshot";
import { getDbProviderFromEnv, resolveDbSqlDialect } from "@/config/databaseProvider";
import { deriveAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountContentKeyAdmission";
import { buildSessionAccessWhere } from "@/app/session/access/sessionAccessWhere";
import { SESSION_ACCESS_SESSION_BATCH_SIZE } from "@/app/session/access/sessionAccess";
import {
    createSessionOrganizationSnapshot,
    mapSessionAttentionStanding,
    mapSessionAppearance,
    mapSessionOrganizationFolder,
    mapSessionOrganizationLabel,
    mapSessionOrganizationOrderEntry,
    mapSessionOrganizationPin,
    mapSessionOrganizationTag,
} from "./organizationSnapshot";
import { hashSessionOrganizationKey } from "./hashKeys";
import { filterValidSessionOrganizationOrderEntries } from "./organizationOrderValidation";
import { buildReadableOrganizationSessionWhere, createVisibleUnarchivedOrganizationSessionWhere, visibleUnarchivedOrganizationSessionWhere } from "./sessionVisibility";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";

export type SessionFolderAssignmentRecord = Readonly<{
    sessionId: string;
    folderId: string;
}>;

/** Listing has already admitted these Sessions in this read snapshot. */
export async function fetchSessionTagAssignmentsForAdmittedSessionsInTx(
    reader: Pick<Tx, 'sessionTagAssignment'>,
    accountId: string,
    sessionIds: readonly string[],
): Promise<ReadonlyMap<string, readonly string[]>> {
    const result = new Map<string, string[]>();
    const ids = [...new Set(sessionIds)].sort();
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 3 })) {
        const assignments = await reader.sessionTagAssignment.findMany({
            where: { accountId, sessionId: { in: [...chunk] } },
            orderBy: [{ sessionId: 'asc' }, { tagId: 'asc' }],
            select: { sessionId: true, tagId: true },
        });
        for (const assignment of assignments) {
            const tags = result.get(assignment.sessionId) ?? [];
            tags.push(assignment.tagId);
            result.set(assignment.sessionId, tags);
        }
    }
    return result;
}

/** List membership and personal order stay here; listing supplies its admitted corpus. */
export async function fetchSessionOrganizationPinnedSessionIds(
    accountId: string,
    authentication: SessionAccessAuthentication,
    admittedRead?: Readonly<{ reader: Pick<Tx, "sessionPin">; sessionWhere: Prisma.SessionWhereInput }>,
): Promise<string[]> {
    const readPins = async (reader: Pick<Tx, "sessionPin">, sessionWhere: Prisma.SessionWhereInput) => {
        const pins = await reader.sessionPin.findMany({
            where: {
                accountId,
                listPinned: true,
                session: sessionWhere,
            },
            orderBy: [{ sortKey: "asc" }, { pinnedAt: "asc" }],
            select: { sessionId: true, sortKey: true, pinnedAt: true },
        });
        return pins.map((pin) => pin.sessionId);
    };
    if (admittedRead) return await readPins(admittedRead.reader, admittedRead.sessionWhere);
    return await captureReadSnapshot(async (tx) => await readPins(
        tx,
        await createVisibleUnarchivedOrganizationSessionWhere(tx, accountId, authentication),
    ));
}

export async function fetchSessionFolderAssignmentsForSessions(params: Readonly<{
    accountId: string;
    sessionIds: readonly string[];
    authentication: SessionAccessAuthentication;
}>): Promise<SessionFolderAssignmentRecord[]> {
    if (params.sessionIds.length === 0) return [];

    return await captureReadSnapshot(async (tx) => {
        const sessionWhere = await buildSessionAccessWhere({ tx, accountId: params.accountId, capability: 'readTranscript', mode: 'effective_access_v1', authentication: params.authentication });
        const ids = [...new Set(params.sessionIds)].sort();
        const assignments: SessionFolderAssignmentRecord[] = [];
        for (let offset = 0; offset < ids.length; offset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
            assignments.push(...await tx.sessionFolderAssignment.findMany({
                where: {
                    accountId: params.accountId,
                    sessionId: { in: ids.slice(offset, offset + SESSION_ACCESS_SESSION_BATCH_SIZE) },
                    session: sessionWhere,
                },
                orderBy: { sessionId: "asc" },
                select: { sessionId: true, folderId: true },
            }));
        }
        return assignments;
    });
}

export function createSessionFolderAssignmentSessionWhere(params: Readonly<{
    accountId: string;
    folderIds: readonly string[];
    archived: boolean;
    cursorWhere?: Prisma.SessionWhereInput;
}>): Prisma.SessionWhereInput {
    return {
        archivedAt: params.archived ? { not: null } : null,
        ...(params.cursorWhere ?? {}),
        sessionFolderAssignments: {
            some: {
                accountId: params.accountId,
                folderId: { in: [...params.folderIds] },
            },
        },
    };
}

function createFolderAssignmentWhere(sessionWhere: Prisma.SessionWhereInput, params: Readonly<{
    accountId: string;
    request: SessionOrganizationSnapshotRequest;
    authentication: SessionAccessAuthentication;
}>): Prisma.SessionFolderAssignmentWhereInput {
    const sessionIds = params.request.assignmentSessionIds;
    const folderIds = params.request.folderIds;
    const scopedPredicates: Prisma.SessionFolderAssignmentWhereInput[] = [
        ...(sessionIds.length > 0 ? [{ sessionId: { in: [...sessionIds] } }] : []),
        ...(folderIds.length > 0 ? [{ folderId: { in: [...folderIds] } }] : []),
    ];
    return {
        accountId: params.accountId,
        session: sessionWhere,
        ...(params.request.includeAllFolderAssignments
            ? {}
            : scopedPredicates.length > 0
                ? { OR: scopedPredicates }
                : { sessionId: { in: [] } }),
    };
}

function createTagAssignmentWhere(sessionWhere: Prisma.SessionWhereInput, params: Readonly<{
    accountId: string;
    request: SessionOrganizationSnapshotRequest;
}>): Prisma.SessionTagAssignmentWhereInput {
    const sessionIds = params.request.assignmentSessionIds;
    const tagIds = params.request.tagIds;
    const scopedPredicates: Prisma.SessionTagAssignmentWhereInput[] = [
        ...(sessionIds.length > 0 ? [{ sessionId: { in: [...sessionIds] } }] : []),
        ...(tagIds.length > 0 ? [{ tagId: { in: [...tagIds] } }] : []),
    ];
    return {
        accountId: params.accountId,
        session: sessionWhere,
        ...(params.request.includeAllTagAssignments
            ? {}
            : scopedPredicates.length > 0
                ? { OR: scopedPredicates }
                : { sessionId: { in: [] } }),
    };
}

async function readScopedOrganizationAssignments<Row>(input: Readonly<{
    sessionIds: readonly string[];
    selectedIds: readonly string[];
    includeAll: boolean;
    read(sessionIds: string[], selectedIds: string[]): Promise<Row[]>;
    identity(row: Row): string;
    compare(left: Row, right: Row): number;
}>): Promise<Row[]> {
    if (input.includeAll) return await input.read([], []);
    const distinctSessionIds = [...new Set(input.sessionIds)];
    const distinctSelectedIds = [...new Set(input.selectedIds)];
    if (distinctSessionIds.length + distinctSelectedIds.length <= SESSION_ACCESS_SESSION_BATCH_SIZE) {
        return await input.read(distinctSessionIds, distinctSelectedIds);
    }
    const selectors = [
        ...distinctSessionIds.map(id => ({ kind: "session" as const, id })),
        ...distinctSelectedIds.map(id => ({ kind: "scope" as const, id })),
    ];

    const rows = new Map<string, Row>();
    for (let offset = 0; offset < selectors.length; offset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
        const sessionIds: string[] = [];
        const selectedIds: string[] = [];
        for (const selector of selectors.slice(offset, offset + SESSION_ACCESS_SESSION_BATCH_SIZE)) {
            (selector.kind === "session" ? sessionIds : selectedIds).push(selector.id);
        }
        for (const row of await input.read(sessionIds, selectedIds)) rows.set(input.identity(row), row);
    }
    return [...rows.values()].sort(input.compare);
}

async function readOrganizationOrderEntriesInTx(tx: Tx, accountId: string, orderScopes: SessionOrganizationSnapshotRequest["orderScopes"]) {
    const read = (scopes?: Prisma.SessionOrganizationOrderEntryWhereInput[]) => tx.sessionOrganizationOrderEntry.findMany({
        where: { accountId, ...(scopes ? { OR: scopes } : {}) },
        orderBy: [{ scopeKind: "asc" }, { scopeHash: "asc" }, { sortKey: "asc" }],
        select: { scopeKind: true, scopeKey: true, itemKind: true, itemKey: true, sortKey: true },
    });
    if (orderScopes.length === 0) return await read();

    const scopes = [...new Map(orderScopes.map(({ scopeKind, scopeKey }) => {
        const scopeHash = hashSessionOrganizationKey(scopeKey);
        return [JSON.stringify([scopeKind, scopeKey]), { scopeKind, scopeHash, scopeKey }] as const;
    })).values()];
    scopes.sort((left, right) => left.scopeKind.localeCompare(right.scopeKind) ||
        (left.scopeHash < right.scopeHash ? -1 : left.scopeHash > right.scopeHash ? 1 : 0));
    const entries: Awaited<ReturnType<typeof read>> = [];
    // Three exact scope operands, plus the Account and Prisma's pagination operand.
    for (const batch of portableQueryChunks({ values: scopes, bindingsPerValue: 3, fixedBindings: 2 })) {
        entries.push(...await read([...batch]));
    }
    return entries;
}

async function readOrganizationFolders(tx: Tx, accountId: string) {
    return await tx.sessionOrganizationFolder.findMany({
        where: { accountId, archivedAt: null },
        orderBy: [{ parentHash: 'asc' }, { sortKey: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, folderKey: true, parentKey: true, sortKey: true, displayDbValue: true,
            archivedAt: true, createdAt: true, updatedAt: true },
    });
}

function projectOrganizationFolders(folders: Awaited<ReturnType<typeof readOrganizationFolders>>, accountMode: Parameters<typeof mapSessionOrganizationFolder>[2]) {
    const folderIdsByKey = new Map(folders.map(folder => [folder.folderKey, folder.id]));
    return folders.map(folder => mapSessionOrganizationFolder(folder,
        folder.parentKey ? folderIdsByKey.get(folder.parentKey) ?? null : null, accountMode));
}

type PostgresOrgFolderJson = Readonly<{
    id: string;
    folderKey: string;
    parentKey: string | null;
    sortKey: string | null;
    displayDbValue: string | null;
    createdAtIso: string;
    updatedAtIso: string;
}>;

type PostgresOrgTagJson = Readonly<{
    id: string;
    tagKey: string;
    sortKey: string | null;
    displayDbValue: string | null;
    createdAtIso: string;
    updatedAtIso: string;
}>;

type PostgresOrgLabelJson = Readonly<{
    labelKind: string;
    scopeKey: string;
    displayDbValue: string | null;
    createdAtIso: string;
    updatedAtIso: string;
}>;

type PostgresOrgOrderEntryJson = Readonly<{
    scopeKind: string;
    scopeKey: string;
    itemKind: string;
    itemKey: string;
    sortKey: string;
}>;

type PostgresOrgPinJson = Readonly<{
    sessionId: string;
    sortKey: string | null;
    pinnedAtIso: string;
    listPinned: boolean;
    railPinned: boolean;
}>;

type PostgresOrgFolderAssignmentJson = Readonly<{
    sessionId: string;
    folderId: string;
}>;

type PostgresOrgTagAssignmentJson = Readonly<{
    sessionId: string;
    tagId: string;
}>;

type PostgresOrgAttentionStandingJson = Readonly<{
    sessionId: string;
    standing: boolean;
    remindAtIso: string | null;
    updatedAtIso: string;
}>;

type PostgresOrgAppearanceJson = Readonly<{
    sessionId: string;
    displayDbValue: string;
    updatedAtIso: string;
}>;

type PostgresOrgAccountBundleRow = Readonly<{
    publicKey: string | null;
    encryptionMode: string;
    contentPublicKey: Uint8Array | null;
    contentPublicKeySig: Uint8Array | null;
    checkpointVersion: number | bigint | null;
    folders: readonly PostgresOrgFolderJson[] | null;
    tags: readonly PostgresOrgTagJson[] | null;
    labels: readonly PostgresOrgLabelJson[] | null;
    orderEntries: readonly PostgresOrgOrderEntryJson[] | null;
}>;

type PostgresOrgSingleStatementSnapshotRow = PostgresOrgAccountBundleRow & Readonly<{
    hasTeamMemberships: boolean;
    pins: readonly PostgresOrgPinJson[] | null;
    folderAssignments: readonly PostgresOrgFolderAssignmentJson[] | null;
    tagAssignments: readonly PostgresOrgTagAssignmentJson[] | null;
    attentionStandings: readonly PostgresOrgAttentionStandingJson[] | null;
    sessionAppearances: readonly PostgresOrgAppearanceJson[] | null;
}>;

const POSTGRES_READABLE_NON_TEAM_SESSION_PREDICATE = `(
    a."status" = 'active'
    AND (
        s."accountId" = a."id"
        OR (
            s."accountId" <> a."id"
            AND (
                s."currentStorageState" = 'hosted'
                OR (
                    s."currentStorageState" = 'snapshot_complete'
                    AND s."materializationPublicationId" IS NOT NULL
                    AND s."materializationPublicationId" <> ''
                    AND s."materializedThroughSourceAt" IS NOT NULL
                    AND s."materializedThroughSourceAt" >= 0
                    AND s."materializedThroughSourceAt" <= 9007199254740991
                    AND s."publishedThroughServerSeq" IS NOT NULL
                    AND s."publishedThroughServerSeq" >= 0
                    AND s."publishedThroughServerSeq" <= s."seq"
                )
            )
            AND EXISTS (
                SELECT 1
                FROM "SessionShare" g
                WHERE g."sessionId" = s."id"
                  AND g."principalKind" = 'account'
                  AND g."sharedWithUserId" = a."id"
                  AND CAST(g."accessLevel" AS TEXT) IN ('view', 'edit', 'admin')
            )
        )
    )
)`;

/**
 * Single-statement PostgreSQL MVCC CTE for ordinary personal & direct-shared
 * organization snapshots (0 interactive TXs, 1 SQL statement, 0 predicate locks).
 * Falls back cleanly to `captureReadSnapshot` when the Account has any
 * TeamMembership, any persisted order entries needing multi-table validation,
 * scoped orderScopes, workflow entityKind, or restricted/runtime auth.
 */
async function tryReadPostgresSingleStatementOrganizationSnapshot(params: Readonly<{
    accountId: string;
    request: SessionOrganizationSnapshotRequest;
    authentication: SessionAccessAuthentication;
}>) {
    if (
        resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) !== 'postgres'
        || params.request.entityKind === 'workflow'
        || params.request.orderScopes.length > 0
        || Boolean(params.authentication.sessionRuntimePrincipal)
        || Boolean(params.authentication.apiTokenGrant)
        || Boolean(params.authentication.contentDisclosureSessionId)
    ) {
        return null;
    }

    const shouldReadFolderAssignments = params.request.includeAllFolderAssignments
        || params.request.assignmentSessionIds.length > 0
        || params.request.folderIds.length > 0;
    const shouldReadTagAssignments = params.request.includeAllTagAssignments
        || params.request.assignmentSessionIds.length > 0
        || params.request.tagIds.length > 0;

    const rows = await inReadSnapshot(async (tx) => {
        if (typeof tx.$queryRawUnsafe !== 'function') return null;
        return await tx.$queryRawUnsafe<PostgresOrgSingleStatementSnapshotRow[]>(
            `SELECT
                a."publicKey",
                a."encryptionMode",
                a."contentPublicKey",
                a."contentPublicKeySig",
                EXISTS (
                    SELECT 1 FROM "TeamMembership" tm WHERE tm."accountId" = a."id"
                ) AS "hasTeamMemberships",
                (SELECT c."version" FROM "SessionOrganizationCheckpoint" c WHERE c."accountId" = a."id") AS "checkpointVersion",
                CASE WHEN $2::boolean THEN COALESCE(
                    (SELECT jsonb_agg(jsonb_build_object(
                        'id', f."id",
                        'folderKey', f."folderKey",
                        'parentKey', f."parentKey",
                        'sortKey', f."sortKey",
                        'displayDbValue', f."displayDbValue",
                        'createdAtIso', to_char(f."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                        'updatedAtIso', to_char(f."updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                    ) ORDER BY f."parentHash" ASC, f."sortKey" ASC, f."createdAt" ASC)
                     FROM "SessionOrganizationFolder" f
                     WHERE f."accountId" = a."id" AND f."archivedAt" IS NULL),
                    '[]'::jsonb
                ) ELSE '[]'::jsonb END AS "folders",
                CASE WHEN $3::boolean THEN COALESCE(
                    (SELECT jsonb_agg(jsonb_build_object(
                        'id', t."id",
                        'tagKey', t."tagKey",
                        'sortKey', t."sortKey",
                        'displayDbValue', t."displayDbValue",
                        'createdAtIso', to_char(t."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                        'updatedAtIso', to_char(t."updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                    ) ORDER BY t."sortKey" ASC, t."createdAt" ASC)
                     FROM "SessionOrganizationTag" t
                     WHERE t."accountId" = a."id" AND t."archivedAt" IS NULL),
                    '[]'::jsonb
                ) ELSE '[]'::jsonb END AS "tags",
                CASE WHEN $4::boolean THEN COALESCE(
                    (SELECT jsonb_agg(jsonb_build_object(
                        'labelKind', l."labelKind",
                        'scopeKey', l."scopeKey",
                        'displayDbValue', l."displayDbValue",
                        'createdAtIso', to_char(l."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                        'updatedAtIso', to_char(l."updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                    ) ORDER BY l."labelKind" ASC, l."scopeHash" ASC)
                     FROM "SessionOrganizationLabel" l
                     WHERE l."accountId" = a."id" AND l."archivedAt" IS NULL),
                    '[]'::jsonb
                ) ELSE '[]'::jsonb END AS "labels",
                COALESCE(
                    (SELECT jsonb_agg(jsonb_build_object(
                        'scopeKind', o."scopeKind",
                        'scopeKey', o."scopeKey",
                        'itemKind', o."itemKind",
                        'itemKey', o."itemKey",
                        'sortKey', o."sortKey"
                    ) ORDER BY o."scopeKind" ASC, o."scopeHash" ASC, o."sortKey" ASC)
                     FROM "SessionOrganizationOrderEntry" o
                     WHERE o."accountId" = a."id"),
                    '[]'::jsonb
                ) AS "orderEntries",
                COALESCE(
                    (SELECT jsonb_agg(jsonb_build_object(
                        'sessionId', p."sessionId",
                        'sortKey', p."sortKey",
                        'pinnedAtIso', to_char(p."pinnedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                        'listPinned', p."listPinned",
                        'railPinned', p."railPinned"
                    ) ORDER BY p."sortKey" ASC, p."pinnedAt" ASC)
                     FROM "SessionPin" p
                     INNER JOIN "Session" s ON s."id" = p."sessionId"
                     WHERE p."accountId" = a."id"
                       AND s."archivedAt" IS NULL
                       AND ${POSTGRES_READABLE_NON_TEAM_SESSION_PREDICATE}),
                    '[]'::jsonb
                ) AS "pins",
                CASE WHEN $5::boolean THEN COALESCE(
                    (SELECT jsonb_agg(jsonb_build_object(
                        'sessionId', fa."sessionId",
                        'folderId', fa."folderId"
                    ) ORDER BY fa."sessionId" ASC)
                     FROM "SessionFolderAssignment" fa
                     INNER JOIN "Session" s ON s."id" = fa."sessionId"
                     WHERE fa."accountId" = a."id"
                       AND ($6::boolean OR fa."sessionId" = ANY($7::text[]) OR fa."folderId" = ANY($8::text[]))
                       AND ${POSTGRES_READABLE_NON_TEAM_SESSION_PREDICATE}),
                    '[]'::jsonb
                ) ELSE '[]'::jsonb END AS "folderAssignments",
                CASE WHEN $9::boolean THEN COALESCE(
                    (SELECT jsonb_agg(jsonb_build_object(
                        'sessionId', ta."sessionId",
                        'tagId', ta."tagId"
                    ) ORDER BY ta."sessionId" ASC, ta."tagId" ASC)
                     FROM "SessionTagAssignment" ta
                     INNER JOIN "Session" s ON s."id" = ta."sessionId"
                     WHERE ta."accountId" = a."id"
                       AND ($10::boolean OR ta."sessionId" = ANY($7::text[]) OR ta."tagId" = ANY($11::text[]))
                       AND ${POSTGRES_READABLE_NON_TEAM_SESSION_PREDICATE}),
                    '[]'::jsonb
                ) ELSE '[]'::jsonb END AS "tagAssignments",
                CASE WHEN $12::boolean THEN COALESCE(
                    (SELECT jsonb_agg(jsonb_build_object(
                        'sessionId', st."sessionId",
                        'standing', st."standing",
                        'remindAtIso', CASE WHEN st."remindAt" IS NULL THEN NULL ELSE to_char(st."remindAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
                        'updatedAtIso', to_char(st."updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                    ) ORDER BY st."sessionId" ASC)
                     FROM "SessionAttentionStanding" st
                     INNER JOIN "Session" s ON s."id" = st."sessionId"
                     WHERE st."accountId" = a."id"
                       AND s."archivedAt" IS NULL
                       AND ${POSTGRES_READABLE_NON_TEAM_SESSION_PREDICATE}),
                    '[]'::jsonb
                ) ELSE NULL END AS "attentionStandings",
                CASE WHEN $13::boolean THEN COALESCE(
                    (SELECT jsonb_agg(jsonb_build_object(
                        'sessionId', ap."sessionId",
                        'displayDbValue', ap."displayDbValue",
                        'updatedAtIso', to_char(ap."updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                    ) ORDER BY ap."sessionId" ASC)
                     FROM "SessionAppearance" ap
                     INNER JOIN "Session" s ON s."id" = ap."sessionId"
                     WHERE ap."accountId" = a."id"
                       AND s."archivedAt" IS NULL
                       AND ${POSTGRES_READABLE_NON_TEAM_SESSION_PREDICATE}),
                    '[]'::jsonb
                ) ELSE NULL END AS "sessionAppearances"
             FROM "Account" a
             WHERE a."id" = $1`,
            params.accountId,
            params.request.includeFolders,
            params.request.includeTags,
            params.request.includeLabels,
            shouldReadFolderAssignments,
            params.request.includeAllFolderAssignments,
            [...params.request.assignmentSessionIds],
            [...params.request.folderIds],
            shouldReadTagAssignments,
            params.request.includeAllTagAssignments,
            [...params.request.tagIds],
            params.request.includeAttentionStandings,
            params.request.includeSessionAppearances,
        );
    }, { singleStatementRead: true });

    if (!Array.isArray(rows)) return null;
    const row = rows[0];
    if (!row) {
        return createSessionOrganizationSnapshot({
            version: 0,
            pins: [],
            folders: [],
            folderAssignments: [],
            tags: [],
            tagAssignments: [],
            orderEntries: [],
            labels: [],
            ...(params.request.includeSessionAppearances ? { sessionAppearances: [] } : {}),
            ...(params.request.includeAttentionStandings ? { attentionStandings: [] } : {}),
        });
    }
    if (typeof row.encryptionMode !== 'string') return null;
    const rawOrderEntries = Array.isArray(row.orderEntries) ? row.orderEntries : [];
    if (row.hasTeamMemberships || rawOrderEntries.length > 0) {
        return null;
    }

    const accountCurrentness = deriveAccountEncryptionCurrentnessFromRow({
        publicKey: row.publicKey,
        encryptionMode: row.encryptionMode,
        contentPublicKey: row.contentPublicKey,
        contentPublicKeySig: row.contentPublicKeySig,
    });
    const accountMode = accountCurrentness.status === "ready"
        ? accountCurrentness.currentness.encryptionMode
        : null;

    const folders = (Array.isArray(row.folders) ? row.folders : []).map(folder => ({
        id: folder.id,
        folderKey: folder.folderKey,
        parentKey: folder.parentKey,
        sortKey: folder.sortKey,
        displayDbValue: folder.displayDbValue,
        archivedAt: null as Date | null,
        createdAt: new Date(folder.createdAtIso),
        updatedAt: new Date(folder.updatedAtIso),
    }));
    const tags = (Array.isArray(row.tags) ? row.tags : []).map(tag => ({
        id: tag.id,
        tagKey: tag.tagKey,
        sortKey: tag.sortKey,
        displayDbValue: tag.displayDbValue,
        archivedAt: null as Date | null,
        createdAt: new Date(tag.createdAtIso),
        updatedAt: new Date(tag.updatedAtIso),
    }));
    const labels = (Array.isArray(row.labels) ? row.labels : []).map(label => ({
        labelKind: label.labelKind,
        scopeKey: label.scopeKey,
        displayDbValue: label.displayDbValue,
        archivedAt: null as Date | null,
        createdAt: new Date(label.createdAtIso),
        updatedAt: new Date(label.updatedAtIso),
    }));
    const pins = (Array.isArray(row.pins) ? row.pins : []).map(pin => ({
        sessionId: pin.sessionId,
        sortKey: pin.sortKey,
        pinnedAt: new Date(pin.pinnedAtIso),
        listPinned: pin.listPinned,
        railPinned: pin.railPinned,
    }));
    const folderAssignments = Array.isArray(row.folderAssignments) ? [...row.folderAssignments] : [];
    const tagAssignments = Array.isArray(row.tagAssignments) ? row.tagAssignments : [];
    const groupedTagAssignments = new Map<string, string[]>();
    for (const assignment of tagAssignments) {
        const tagIds = groupedTagAssignments.get(assignment.sessionId) ?? [];
        tagIds.push(assignment.tagId);
        groupedTagAssignments.set(assignment.sessionId, tagIds);
    }
    const attentionStandings = params.request.includeAttentionStandings
        ? (Array.isArray(row.attentionStandings) ? row.attentionStandings : []).map(standing => ({
            sessionId: standing.sessionId,
            standing: standing.standing,
            remindAt: standing.remindAtIso ? new Date(standing.remindAtIso) : null,
            updatedAt: new Date(standing.updatedAtIso),
        }))
        : null;
    const sessionAppearances = params.request.includeSessionAppearances
        ? (Array.isArray(row.sessionAppearances) ? row.sessionAppearances : []).map(appearance => ({
            sessionId: appearance.sessionId,
            displayDbValue: appearance.displayDbValue,
            updatedAt: new Date(appearance.updatedAtIso),
        }))
        : null;

    return createSessionOrganizationSnapshot({
        version: row.checkpointVersion === null ? 0 : Number(row.checkpointVersion),
        pins: pins.map(mapSessionOrganizationPin),
        folders: projectOrganizationFolders(folders, accountMode),
        folderAssignments,
        tags: tags.map((tag) => mapSessionOrganizationTag(tag, accountMode)),
        tagAssignments: [...groupedTagAssignments.entries()].map(([sessionId, tagIds]) => ({ sessionId, tagIds })),
        orderEntries: [],
        labels: labels.map((label) => mapSessionOrganizationLabel(label, accountMode)),
        ...(sessionAppearances ? { sessionAppearances: sessionAppearances.map(entry => mapSessionAppearance(entry, accountMode)) } : {}),
        ...(attentionStandings ? { attentionStandings: attentionStandings.map((entry) => {
            const mapped = mapSessionAttentionStanding(entry);
            if (params.request.includeAttentionReminderTimes) return mapped;
            return { sessionId: mapped.sessionId, standing: entry.remindAt && entry.remindAt.getTime() > Date.now() ? false : mapped.standing, updatedAt: mapped.updatedAt };
        }) } : {}),
    });
}

/**
 * Single-query PostgreSQL bundle for all account-scoped organization tables
 * (Account, SessionOrganizationCheckpoint, Folders, Tags, Labels, and unscoped OrderEntries),
 * shrinking the interactive snapshot hold time from 6 sequential round-trips to 1.
 */
async function tryReadPostgresOrganizationAccountBundleInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        includeFolders: boolean;
        includeTags: boolean;
        includeLabels: boolean;
        includeAllOrderEntries: boolean;
    }>,
) {
    if (
        resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) !== 'postgres'
        || typeof tx.$queryRawUnsafe !== 'function'
    ) {
        return null;
    }
    const rows = await tx.$queryRawUnsafe<PostgresOrgAccountBundleRow[]>(
        `SELECT
            a."publicKey",
            a."encryptionMode",
            a."contentPublicKey",
            a."contentPublicKeySig",
            (SELECT c."version" FROM "SessionOrganizationCheckpoint" c WHERE c."accountId" = a."id") AS "checkpointVersion",
            CASE WHEN $2::boolean THEN COALESCE(
                (SELECT jsonb_agg(jsonb_build_object(
                    'id', f."id",
                    'folderKey', f."folderKey",
                    'parentKey', f."parentKey",
                    'sortKey', f."sortKey",
                    'displayDbValue', f."displayDbValue",
                    'createdAtIso', to_char(f."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                    'updatedAtIso', to_char(f."updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                ) ORDER BY f."parentHash" ASC, f."sortKey" ASC, f."createdAt" ASC)
                 FROM "SessionOrganizationFolder" f
                 WHERE f."accountId" = a."id" AND f."archivedAt" IS NULL),
                '[]'::jsonb
            ) ELSE '[]'::jsonb END AS "folders",
            CASE WHEN $3::boolean THEN COALESCE(
                (SELECT jsonb_agg(jsonb_build_object(
                    'id', t."id",
                    'tagKey', t."tagKey",
                    'sortKey', t."sortKey",
                    'displayDbValue', t."displayDbValue",
                    'createdAtIso', to_char(t."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                    'updatedAtIso', to_char(t."updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                ) ORDER BY t."sortKey" ASC, t."createdAt" ASC)
                 FROM "SessionOrganizationTag" t
                 WHERE t."accountId" = a."id" AND t."archivedAt" IS NULL),
                '[]'::jsonb
            ) ELSE '[]'::jsonb END AS "tags",
            CASE WHEN $4::boolean THEN COALESCE(
                (SELECT jsonb_agg(jsonb_build_object(
                    'labelKind', l."labelKind",
                    'scopeKey', l."scopeKey",
                    'displayDbValue', l."displayDbValue",
                    'createdAtIso', to_char(l."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                    'updatedAtIso', to_char(l."updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                ) ORDER BY l."labelKind" ASC, l."scopeHash" ASC)
                 FROM "SessionOrganizationLabel" l
                 WHERE l."accountId" = a."id" AND l."archivedAt" IS NULL),
                '[]'::jsonb
            ) ELSE '[]'::jsonb END AS "labels",
            CASE WHEN $5::boolean THEN COALESCE(
                (SELECT jsonb_agg(jsonb_build_object(
                    'scopeKind', o."scopeKind",
                    'scopeKey', o."scopeKey",
                    'itemKind', o."itemKind",
                    'itemKey', o."itemKey",
                    'sortKey', o."sortKey"
                ) ORDER BY o."scopeKind" ASC, o."scopeHash" ASC, o."sortKey" ASC)
                 FROM "SessionOrganizationOrderEntry" o
                 WHERE o."accountId" = a."id"),
                '[]'::jsonb
            ) ELSE '[]'::jsonb END AS "orderEntries"
         FROM "Account" a
         WHERE a."id" = $1`,
        params.accountId,
        params.includeFolders,
        params.includeTags,
        params.includeLabels,
        params.includeAllOrderEntries,
    );
    if (!Array.isArray(rows)) return null;
    const row = rows[0];
    if (!row) {
        return {
            account: null,
            checkpoint: null,
            folders: [] as Awaited<ReturnType<typeof readOrganizationFolders>>,
            tags: [] as Array<{
                id: string; tagKey: string; sortKey: string | null; displayDbValue: string | null;
                archivedAt: Date | null; createdAt: Date; updatedAt: Date;
            }>,
            labels: [] as Array<{
                labelKind: string; scopeKey: string; displayDbValue: string | null;
                archivedAt: Date | null; createdAt: Date; updatedAt: Date;
            }>,
            orderEntries: [] as Array<{
                scopeKind: string; scopeKey: string; itemKind: string; itemKey: string; sortKey: string;
            }>,
        };
    }
    return {
        account: {
            publicKey: row.publicKey,
            encryptionMode: row.encryptionMode,
            contentPublicKey: row.contentPublicKey,
            contentPublicKeySig: row.contentPublicKeySig,
        },
        checkpoint: row.checkpointVersion === null ? null : { version: Number(row.checkpointVersion) },
        folders: (Array.isArray(row.folders) ? row.folders : []).map(folder => ({
            id: folder.id,
            folderKey: folder.folderKey,
            parentKey: folder.parentKey,
            sortKey: folder.sortKey,
            displayDbValue: folder.displayDbValue,
            archivedAt: null as Date | null,
            createdAt: new Date(folder.createdAtIso),
            updatedAt: new Date(folder.updatedAtIso),
        })),
        tags: (Array.isArray(row.tags) ? row.tags : []).map(tag => ({
            id: tag.id,
            tagKey: tag.tagKey,
            sortKey: tag.sortKey,
            displayDbValue: tag.displayDbValue,
            archivedAt: null as Date | null,
            createdAt: new Date(tag.createdAtIso),
            updatedAt: new Date(tag.updatedAtIso),
        })),
        labels: (Array.isArray(row.labels) ? row.labels : []).map(label => ({
            labelKind: label.labelKind,
            scopeKey: label.scopeKey,
            displayDbValue: label.displayDbValue,
            archivedAt: null as Date | null,
            createdAt: new Date(label.createdAtIso),
            updatedAt: new Date(label.updatedAtIso),
        })),
        orderEntries: Array.isArray(row.orderEntries) ? [...row.orderEntries] : [],
    };
}

export async function fetchSessionOrganizationSnapshot(params: Readonly<{
    accountId: string;
    request: SessionOrganizationSnapshotRequest;
    authentication: SessionAccessAuthentication;
}>) {
    const singleStatementSnapshot = await tryReadPostgresSingleStatementOrganizationSnapshot(params);
    if (singleStatementSnapshot !== null) {
        return singleStatementSnapshot;
    }

    return await captureReadSnapshot(async (tx) => {
        if (params.request.entityKind === 'workflow') {
            const account = await tx.account.findUnique({
                where: { id: params.accountId },
                select: {
                    publicKey: true,
                    encryptionMode: true,
                    contentPublicKey: true,
                    contentPublicKeySig: true,
                },
            });
            const accountCurrentness = account
                ? deriveAccountEncryptionCurrentnessFromRow(account)
                : null;
            const accountMode = accountCurrentness?.status === "ready"
                ? accountCurrentness.currentness.encryptionMode
                : null;
            // Only the viewer's own organizer is readable. The complete read keeps the URL independent of library size.
            const entityIds = params.request.assignmentEntityIds ?? [];
            const includeAll = params.request.includeAllFolderAssignments;
            const uniqueEntityIds = includeAll ? [] : [...new Set(entityIds)];
            const [checkpoint, folders, assignments] = await Promise.all([
                tx.sessionOrganizationCheckpoint.findUnique({ where: { accountId: params.accountId }, select: { version: true } }),
                params.request.includeFolders ? readOrganizationFolders(tx, params.accountId) : [],
                includeAll
                    ? tx.organizationFolderAssignment.findMany({
                        where: { accountId: params.accountId, entityKind: 'workflow' },
                        select: { entityId: true, folderId: true },
                    })
                    : (async () => {
                        const rows: Array<{ entityId: string; folderId: string }> = [];
                        for (const chunk of portableQueryChunks({ values: uniqueEntityIds, bindingsPerValue: 1, fixedBindings: 3 })) {
                            rows.push(...await tx.organizationFolderAssignment.findMany({
                                where: { accountId: params.accountId, entityKind: 'workflow', entityId: { in: [...chunk] } },
                                select: { entityId: true, folderId: true },
                            }));
                        }
                        return rows;
                    })(),
            ]);
            return createSessionOrganizationSnapshot({ version: checkpoint?.version ?? 0,
                folders: projectOrganizationFolders(folders, accountMode),
                entityFolderAssignments: assignments.map(row => ({ ...row, entityKind: 'workflow' })),
                folderAssignments: [], pins: [], tags: [], tagAssignments: [], orderEntries: [], labels: [],
            });
        }

        const includeAllOrderEntries = params.request.orderScopes.length === 0;
        const pgBundle = await tryReadPostgresOrganizationAccountBundleInTx(tx, {
            accountId: params.accountId,
            includeFolders: params.request.includeFolders,
            includeTags: params.request.includeTags,
            includeLabels: params.request.includeLabels,
            includeAllOrderEntries,
        });
        const account = pgBundle ? pgBundle.account : await tx.account.findUnique({
            where: { id: params.accountId },
            select: {
                publicKey: true,
                encryptionMode: true,
                contentPublicKey: true,
                contentPublicKeySig: true,
            },
        });
        const accountCurrentness = account
            ? deriveAccountEncryptionCurrentnessFromRow(account)
            : null;
        const accountMode = accountCurrentness?.status === "ready"
            ? accountCurrentness.currentness.encryptionMode
            : null;

        // One access resolution per Session snapshot: pins and appearances read the unarchived subset.
        const sessionWhere = await buildReadableOrganizationSessionWhere(tx, params.accountId, params.authentication);
        const visibleSessionWhere = visibleUnarchivedOrganizationSessionWhere(sessionWhere);

        const shouldReadFolderAssignments = params.request.includeAllFolderAssignments
            || params.request.assignmentSessionIds.length > 0
            || params.request.folderIds.length > 0;
        const shouldReadTagAssignments = params.request.includeAllTagAssignments
            || params.request.assignmentSessionIds.length > 0
            || params.request.tagIds.length > 0;

        const [
            checkpoint,
            pins,
            folders,
            folderAssignments,
            tags,
            tagAssignments,
            orderEntries,
            labels,
            attentionStandings,
            sessionAppearances,
        ] = await Promise.all([
            pgBundle
                ? Promise.resolve(pgBundle.checkpoint)
                : tx.sessionOrganizationCheckpoint.findUnique({
                    where: { accountId: params.accountId },
                    select: { version: true },
                }),
            tx.sessionPin.findMany({
                where: {
                    accountId: params.accountId,
                    session: visibleSessionWhere,
                },
                orderBy: [{ sortKey: "asc" }, { pinnedAt: "asc" }],
                select: { sessionId: true, sortKey: true, pinnedAt: true, listPinned: true, railPinned: true },
            }),
            pgBundle
                ? Promise.resolve(pgBundle.folders)
                : params.request.includeFolders
                    ? readOrganizationFolders(tx, params.accountId)
                    : Promise.resolve([]),
            shouldReadFolderAssignments
                ? readScopedOrganizationAssignments({
                    sessionIds: params.request.assignmentSessionIds,
                    selectedIds: params.request.folderIds,
                    includeAll: params.request.includeAllFolderAssignments,
                    read: (assignmentSessionIds, folderIds) => tx.sessionFolderAssignment.findMany({
                        where: createFolderAssignmentWhere(sessionWhere, { ...params, request: { ...params.request, assignmentSessionIds, folderIds } }),
                        orderBy: { sessionId: "asc" },
                        select: { sessionId: true, folderId: true },
                    }),
                    identity: row => row.sessionId,
                    compare: (left, right) => left.sessionId.localeCompare(right.sessionId),
                })
                : Promise.resolve([]),
            pgBundle
                ? Promise.resolve(pgBundle.tags)
                : params.request.includeTags
                    ? tx.sessionOrganizationTag.findMany({
                        where: { accountId: params.accountId, archivedAt: null },
                        orderBy: [{ sortKey: "asc" }, { createdAt: "asc" }],
                        select: {
                            id: true,
                            tagKey: true,
                            sortKey: true,
                            displayDbValue: true,
                            archivedAt: true,
                            createdAt: true,
                            updatedAt: true,
                        },
                    })
                    : Promise.resolve([]),
            shouldReadTagAssignments
                ? readScopedOrganizationAssignments({
                    sessionIds: params.request.assignmentSessionIds,
                    selectedIds: params.request.tagIds,
                    includeAll: params.request.includeAllTagAssignments,
                    read: (assignmentSessionIds, tagIds) => tx.sessionTagAssignment.findMany({
                        where: createTagAssignmentWhere(sessionWhere, { ...params, request: { ...params.request, assignmentSessionIds, tagIds } }),
                        orderBy: [{ sessionId: "asc" }, { tagId: "asc" }],
                        select: { sessionId: true, tagId: true },
                    }),
                    identity: row => JSON.stringify([row.sessionId, row.tagId]),
                    compare: (left, right) => left.sessionId.localeCompare(right.sessionId) || left.tagId.localeCompare(right.tagId),
                })
                : Promise.resolve([]),
            pgBundle && includeAllOrderEntries
                ? Promise.resolve(pgBundle.orderEntries)
                : readOrganizationOrderEntriesInTx(tx, params.accountId, params.request.orderScopes),
            pgBundle
                ? Promise.resolve(pgBundle.labels)
                : params.request.includeLabels
                    ? tx.sessionOrganizationLabel.findMany({
                        where: { accountId: params.accountId, archivedAt: null },
                        orderBy: [{ labelKind: "asc" }, { scopeHash: "asc" }],
                        select: {
                            labelKind: true,
                            scopeKey: true,
                            displayDbValue: true,
                            archivedAt: true,
                            createdAt: true,
                            updatedAt: true,
                        },
                    })
                    : Promise.resolve([]),
            params.request.includeAttentionStandings
                ? tx.sessionAttentionStanding.findMany({
                    where: {
                        accountId: params.accountId,
                        session: visibleSessionWhere,
                    },
                    orderBy: { sessionId: "asc" },
                    select: { sessionId: true, standing: true, remindAt: true, updatedAt: true },
                })
                : Promise.resolve(null),
            params.request.includeSessionAppearances
                ? tx.sessionAppearance.findMany({
                    where: { accountId: params.accountId, session: visibleSessionWhere },
                    orderBy: { sessionId: "asc" },
                    select: { sessionId: true, displayDbValue: true, updatedAt: true },
                })
                : Promise.resolve(null),
        ]);

        const groupedTagAssignments = new Map<string, string[]>();
        for (const assignment of tagAssignments) {
            const tagIds = groupedTagAssignments.get(assignment.sessionId) ?? [];
            tagIds.push(assignment.tagId);
            groupedTagAssignments.set(assignment.sessionId, tagIds);
        }
        const knownReadableSessionIds = new Set<string>();
        for (const pin of pins) knownReadableSessionIds.add(pin.sessionId);
        for (const assignment of folderAssignments) knownReadableSessionIds.add(assignment.sessionId);
        for (const assignment of tagAssignments) knownReadableSessionIds.add(assignment.sessionId);
        if (attentionStandings) {
            for (const standing of attentionStandings) knownReadableSessionIds.add(standing.sessionId);
        }
        if (sessionAppearances) {
            for (const appearance of sessionAppearances) knownReadableSessionIds.add(appearance.sessionId);
        }
        const validOrderEntries = await filterValidSessionOrganizationOrderEntries({
            accountId: params.accountId,
            entries: orderEntries,
            reader: tx,
            authentication: params.authentication,
            sessionWhere,
            knownReadableSessionIds,
            ...(params.request.includeFolders ? { activeFolderIds: new Set(folders.map((folder) => folder.id)) } : {}),
            ...(params.request.includeTags ? { activeTagIds: new Set(tags.map((tag) => tag.id)) } : {}),
        });

        return createSessionOrganizationSnapshot({
            version: checkpoint?.version ?? 0,
            pins: pins.map(mapSessionOrganizationPin),
            folders: projectOrganizationFolders(folders, accountMode),
            folderAssignments,
            tags: tags.map((tag) => mapSessionOrganizationTag(tag, accountMode)),
            tagAssignments: [...groupedTagAssignments.entries()].map(([sessionId, tagIds]) => ({ sessionId, tagIds })),
            orderEntries: validOrderEntries.map(mapSessionOrganizationOrderEntry),
            labels: labels.map((label) => mapSessionOrganizationLabel(label, accountMode)),
            ...(sessionAppearances ? { sessionAppearances: sessionAppearances.map(row => mapSessionAppearance(row, accountMode)) } : {}),
            ...(attentionStandings ? { attentionStandings: attentionStandings.map((row) => {
                const mapped = mapSessionAttentionStanding(row);
                if (params.request.includeAttentionReminderTimes) return mapped;
                return { sessionId: mapped.sessionId, standing: row.remindAt && row.remindAt.getTime() > Date.now() ? false : mapped.standing, updatedAt: mapped.updatedAt };
            }) } : {}),
        });
    });
}

/** The caller composes this personal predicate with grant admission before taking a page. */
export function createArtifactResourceSpaceMembershipWhere({ accountId, spaceId }: Readonly<{ accountId: string; spaceId: string }>): Prisma.ArtifactWhereInput {
    return { resourceSpaceMemberships: { some: { accountId, spaceId, resourceKind: 'artifact' } } };
}

/** Read only the demanded Space's accessible opaque ids; personal organization never admits access. */
export async function fetchResourceSpaceMemberships(params: Readonly<{
    accountId: string; spaceId: string;
}>): Promise<Readonly<{ resourceIds: string[] }>> {
    return await captureReadSnapshot(async tx => {
        const access = await readArtifactCandidateAccessInTx(tx, params.accountId);
        const arms = [...(access.owned ? [access.owned] : []), ...artifactReceivedCandidateArms(access, params.accountId, 3)];
        const pages = await Promise.all(arms.map(arm => tx.artifact.findMany({
            where: { AND: [arm, artifactVisibleWhere, createArtifactResourceSpaceMembershipWhere(params)] },
            select: { id: true }, orderBy: { id: 'asc' },
        })));
        const ids = await readAccessibleArtifactIdsInTx(tx, { actorAccountId: params.accountId,
            artifactIds: pages.flatMap(rows => rows.map(row => row.id)) });
        return { resourceIds: [...ids].sort() };
    });
}
