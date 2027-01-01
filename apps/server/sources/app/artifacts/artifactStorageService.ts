import { inReadSnapshot, type Tx } from "@/storage/inTx";
import { isApprovalRequestV2TerminalStatus } from '@happier-dev/protocol/approvals/approvalRequestStatus';
import { portableQueryChunks, portableQueryMaxChunkSize } from "@/storage/portableQueryChunks";
import { sqlTextSetSubquery, storageSql, storedDateTimestamp } from "@/storage/storageSql";
import { readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import { resolveTeamMembershipCapabilities } from '@/app/teams/memberships/capabilities';
import { qualifySessionTeamAuthenticationsInTx, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { winningTeamAccountIdsSql } from "@/app/plans/accountEntitlementSql";
import { readAccountPlanEntitlementInTx, readTeamLimitsInTx } from "@/app/plans/accountPlanEntitlement";
import { resolveLimitTable } from "@/app/plans/accountLimits";
import { readArtifactStorageEnv } from "@/app/features/catalog/readFeatureEnv";
import { approvalStoredKindPrefixes, approvalStoredKinds, artifactOrdinarySqlPredicate, artifactVisibleWhere,
    isApprovalStoredKind, viewerMayTrimArtifactRevisions } from "./artifactClassification";
import { decodeArtifactKindV1, DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { viewerMayRemoveDiscussionAttachment } from '@/app/discussions/attachmentRemovalAuthority';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { storePlainArtifactDbBytes, type ArtifactStorageOwner } from "./artifactStoredContent";
import { selectArtifactOrphanBlobs } from "./artifactOrphanBlobs";
import { addArtifactDesignBuildBlobIds, artifactDesignBuildBlobIndexContains } from './artifactDesignBuildReferences';
import { selectArtifactRevisionEvictions, type ArtifactRevisionTime } from "./revisionRetention";
import { accountAvatarObjectPrefix } from '@/app/account/profile/accountAvatar';
import { publicProfilePictureAppliedReuseKey, publicProfilePictureRejectedReuseKey,
    publicProfilePictureWritingReuseKey } from "@/storage/privateFiles/accountPrivateFileCustody";
import { z } from 'zod/mini';
import { StorageInventoryKindV1Schema, type ArtifactQuotaExceededV1, type ArtifactStorageUsageV1,
    type StorageInventoryItemV1, type StorageInventoryKindV1,
    type StorageInventoryContinuationV1, type StorageInventoryV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';

export type ArtifactQuotaExceeded = ArtifactQuotaExceededV1;

/**
 * A settled approval keeps no earlier version (owner 2026-11-23). The write's own stored
 * approval state decides it; a writer can only shorten its own record's history this way.
 */
function retainedRevisionCount(configuredCount: number, approvalState: string | null | undefined): number {
    return isApprovalRequestV2TerminalStatus(approvalState) ? 0 : configuredCount;
}

export class ArtifactStorageSizeUnavailableError extends Error {
    readonly code = 'storage_size_out_of_range';
    constructor() { super('Artifact storage size cannot be represented by the wire integer contract'); }
}

export function storageSize(value: bigint | number | string): number {
    const size = Number(value);
    if (!Number.isSafeInteger(size) || size < 0) throw new ArtifactStorageSizeUnavailableError();
    return size;
}

export { storageSql, storedDateTimestamp } from "@/storage/storageSql";

type Sql = ReturnType<ReturnType<typeof storageSql>['sql']['sql']>;
type ByteCount = bigint | number | string;

/** Reuse the stored approval classification in aggregates without opening content. */
function artifactKindBillsSql(dialect: ReturnType<typeof storageSql>, column: Sql): Sql {
    const { sql, mysql } = dialect;
    const stored = sql.sql`COALESCE(${column}, '')`;
    const kind = mysql ? sql.sql`BINARY ${stored}` : stored;
    const indexed = approvalStoredKindPrefixes.map(prefix =>
        sql.sql`(SUBSTR(${kind}, 1, ${prefix.length}) = ${prefix} AND LENGTH(${kind}) > ${prefix.length})`);
    return sql.sql`(${kind} NOT IN (${sql.join(approvalStoredKinds)}) AND NOT (${sql.join(indexed, ' OR ')}))`;
}

function artifactBillingSqlPredicate(dialect: ReturnType<typeof storageSql>) {
    const { sql, identifier, mysql } = dialect;
    return sql.sql`${sql.raw(artifactOrdinarySqlPredicate(mysql))} AND ${artifactKindBillsSql(dialect, sql.sql`a.${identifier("kind")}`)}`;
}

/** Each persisted blob contributes once, independently of how many versions reference it. */
function artifactByteRows(scope: Sql, splitHistory = false, includeDetails = true) {
    const dialect = storageSql();
    const { sql, identifier: name, bytes } = dialect;
    const detailBytes = (alias: "a" | "r") => includeDetails ? sql.sql` + COALESCE(${bytes("provenance", alias)}, 0)` : sql.empty;
    const historyHead = splitHistory ? sql.sql`, 0 AS history` : sql.empty;
    const historyRevision = splitHistory ? sql.sql`, 1` : sql.empty;
    const historyBlob = splitHistory ? sql.sql`, CASE WHEN
        (a.${name("currentBlobId")} IS NULL OR a.${name("currentBlobId")} <> b.${name("id")})
        AND EXISTS (SELECT 1 FROM ${name("ArtifactRevision")} retained
            WHERE retained.${name("artifactId")} = a.${name("id")} AND retained.${name("blobId")} = b.${name("id")})
        AND NOT EXISTS (SELECT 1 FROM ${name("ArtifactDesignBuild")} d
            WHERE d.${name("artifactId")} = a.${name("id")} AND d.${name("deletedAt")} IS NULL
            AND ${artifactDesignBuildBlobIndexContains(dialect, sql.sql`d.${name("blobIds")}`, sql.sql`b.${name("id")}`)})
        THEN 1 ELSE 0 END` : sql.empty;
    return sql.sql`
        SELECT a.${name("id")} AS ${name("artifactId")}, a.${name("accountId")} AS ${name("accountId")},
            ${bytes("header")} + ${bytes("body")}${detailBytes("a")} AS ${name("contentBytes")}
            ${historyHead}
        FROM ${name("Artifact")} a WHERE ${scope}
        UNION ALL
        SELECT r.${name("artifactId")}, a.${name("accountId")}, ${bytes("body", "r")}${detailBytes("r")} ${historyRevision}
        FROM ${name("ArtifactRevision")} r INNER JOIN ${name("Artifact")} a ON r.${name("artifactId")} = a.${name("id")}
        WHERE ${scope}
        UNION ALL
        SELECT b.${name("artifactId")}, a.${name("accountId")}, b.${name("storedSizeBytes")} ${historyBlob}
        FROM ${name("ArtifactBlob")} b INNER JOIN ${name("Artifact")} a ON b.${name("artifactId")} = a.${name("id")}
        WHERE ${scope}
        UNION ALL
        SELECT d.${name("artifactId")}, a.${name("accountId")}, d.${name("storedSizeBytes")} ${splitHistory ? sql.sql`, 0` : sql.empty}
        FROM ${name("ArtifactDesignBuild")} d INNER JOIN ${name("Artifact")} a ON d.${name("artifactId")} = a.${name("id")}
        WHERE d.${name("deletedAt")} IS NULL AND ${scope}`;
}

function communityListingByteRows(scope: Sql) {
    const { sql, identifier: name } = storageSql();
    return sql.sql`
        SELECT a.${name("publisherAccountId")} AS ${name("accountId")}, v.${name("byteSize")} AS ${name("contentBytes")}
        FROM ${name("CommunityIndexVersion")} v INNER JOIN ${name("CommunityIndexListing")} a
            ON v.${name("listingId")} = a.${name("id")}
        WHERE ${scope}
        UNION ALL
        SELECT a.${name("publisherAccountId")}, m.${name("byteSize")}
        FROM ${name("CommunityIndexListingMedia")} m INNER JOIN ${name("CommunityIndexListing")} a
            ON m.${name("listingId")} = a.${name("id")}
        WHERE ${scope}`;
}

function workflowRunFileByteRows(scope: Sql) {
    const { sql, identifier: name } = storageSql();
    return sql.sql`
        SELECT a.${name("accountId")} AS ${name("accountId")}, f.${name("storedSizeBytes")} AS ${name("contentBytes")}
        FROM ${name("WorkflowRunFile")} f INNER JOIN ${name("AutomationRun")} a ON f.${name("runId")} = a.${name("id")}
        WHERE ${scope}`;
}

/** Batch Account-scoped byte snapshot for the operator's daily background rollup. */
export async function readArtifactBytesByAccountInTx(tx: Tx, accountIds?: readonly string[]): Promise<Map<string, number>> {
    if (accountIds?.length === 0) return new Map();
    const dialect = storageSql();
    const { sql, identifier } = dialect;
    const billed = artifactBillingSqlPredicate(dialect);
    const queryScope = async (chunk?: readonly string[]) => {
        const accounts = chunk
            ? sql.sql`a.${identifier("accountId")} IN (${sql.join(chunk)})`
            : sql.sql`a.${identifier("accountId")} IS NOT NULL`;
        const scope = sql.sql`${accounts} AND ${billed}`;
        return tx.$queryRaw<Array<{ accountId: string; usedBytes: ByteCount }>>(sql.sql`
            SELECT ${identifier("accountId")}, COALESCE(SUM(${identifier("contentBytes")}), 0) AS ${identifier("usedBytes")}
            FROM (
                SELECT ${identifier("accountId")}, ${identifier("contentBytes")} FROM (${artifactByteRows(scope)}) artifact
                UNION ALL
                ${communityListingByteRows(chunk
                    ? sql.sql`a.${identifier("publisherAccountId")} IN (${sql.join(chunk)})`
                    : sql.sql`a.${identifier("publisherAccountId")} IS NOT NULL`)}
                UNION ALL
                ${workflowRunFileByteRows(accounts)}
            ) content GROUP BY ${identifier("accountId")}`);
    };
    if (!accountIds) {
        const rows = await queryScope();
        return new Map(rows.map(row => [row.accountId, storageSize(row.usedBytes)]));
    }
    const uniqueAccountIds = [...new Set(accountIds)];
    const fixedBindings = 4 * billed.values.length;
    const bytesByAccount = new Map<string, number>();
    for (const chunk of portableQueryChunks({ values: uniqueAccountIds, bindingsPerValue: 7, fixedBindings })) {
        for (const row of await queryScope(chunk)) {
            bytesByAccount.set(row.accountId, storageSize(row.usedBytes));
        }
    }
    return bytesByAccount;
}

function tableHasArtifactAccountLimit(table: ReturnType<typeof resolveLimitTable>): boolean {
    return table.ok && (table.base.artifactStorageBytes !== null
        || Array.from(table.plans.values()).some(plan => plan.limits.artifactStorageBytes !== null));
}

export function homeMaySetArtifactAccountLimit(env: NodeJS.ProcessEnv): boolean {
    return tableHasArtifactAccountLimit(resolveLimitTable(env));
}

type Entitlement = Awaited<ReturnType<typeof readAccountPlanEntitlementInTx>>;

type ArtifactBudget = Readonly<{
    config: ReturnType<typeof readArtifactStorageEnv>;
    teamId?: string;
    teamPool?: Pick<NonNullable<NonNullable<Entitlement>['teamPool']>, 'table' | 'teamId' | 'now'>;
    limitBytes: number | null;
}>;

function budgetForEntitlement(env: NodeJS.ProcessEnv, entitlement: Entitlement): ArtifactBudget {
    const teamPool = entitlement?.teamPool ?? undefined;
    const limit = (teamPool?.limits ?? entitlement?.resolved.limits)?.artifactStorageBytes;
    return { config: readArtifactStorageEnv(env), teamId: teamPool?.teamId, teamPool,
        limitBytes: limit == null ? null : storageSize(limit) };
}

async function readArtifactBudgetInTx(tx: Tx, owner: ArtifactOwnerV1, env: NodeJS.ProcessEnv): Promise<ArtifactBudget> {
    const table = resolveLimitTable(env);
    const now = new Date();
    if (owner.kind === 'team') {
        const limits = tableHasArtifactAccountLimit(table) ? await readTeamLimitsInTx(tx, owner.teamId, env, now) : null;
        const limit = limits?.pooledLimits.artifactStorageBytes;
        const teamPool = limits?.teamPool ?? undefined;
        return { config: readArtifactStorageEnv(env), teamId: owner.teamId, teamPool,
            limitBytes: limit == null ? null : storageSize(limit) };
    }
    return budgetForEntitlement(env, tableHasArtifactAccountLimit(table)
        ? await readAccountPlanEntitlementInTx(tx, owner.accountId, table, now)
        : null);
}

/** Count persisted content without fetching ciphertext. Classification stays with its canonical owner. */
export async function readArtifactStorageUsageInTx(
    tx: Tx,
    accountId: string,
    resolved?: Readonly<{ env: NodeJS.ProcessEnv; entitlement: Entitlement }>,
): Promise<ArtifactStorageUsageV1>;
export async function readArtifactStorageUsageInTx(tx: Tx, owner: ArtifactOwnerV1): Promise<ArtifactStorageUsageV1>;
export async function readArtifactStorageUsageInTx(
    tx: Tx,
    accountOwner: string | ArtifactOwnerV1,
    resolved?: Readonly<{ env: NodeJS.ProcessEnv; entitlement: Entitlement }>,
): Promise<ArtifactStorageUsageV1> {
    const owner: ArtifactOwnerV1 = typeof accountOwner === 'string' ? { kind: 'account', accountId: accountOwner } : accountOwner;
    const budget = resolved
        ? budgetForEntitlement(resolved.env, resolved.entitlement)
        : await readArtifactBudgetInTx(tx, owner, await readHomeEffectiveEnv({ tx }));
    return countArtifactStorageInTx(tx, owner, budget);
}

async function countArtifactStorageInTx(tx: Tx, owner: ArtifactOwnerV1, { config, teamId, teamPool, limitBytes }: ArtifactBudget): Promise<ArtifactStorageUsageV1> {
    const dialect = storageSql();
    const { sql, identifier } = dialect;
    const billed = artifactBillingSqlPredicate(dialect);
    const billedAccounts = teamPool ? sql.sql`WITH billed_accounts AS (${winningTeamAccountIdsSql(teamPool.table, teamPool.teamId, teamPool.now)})` : sql.empty;
    const accountScope = (column: Sql) => teamPool
        ? sql.sql`${column} IN (SELECT ${identifier("accountId")} FROM billed_accounts)`
        : owner.kind === 'account' ? sql.sql`${column} = ${owner.accountId}` : null;
    const artifactScopes = [];
    const ownedByAccount = accountScope(sql.sql`a.${identifier("accountId")}`);
    if (ownedByAccount) artifactScopes.push(ownedByAccount);
    if (teamId) artifactScopes.push(sql.sql`a.${identifier("ownerTeamId")} = ${teamId}`);
    const byteRows = artifactScopes.map(scope => sql.sql`SELECT ${identifier("contentBytes")}
        FROM (${artifactByteRows(sql.sql`${scope} AND ${billed}`)}) artifact`);
    const publishedByAccount = accountScope(sql.sql`a.${identifier("publisherAccountId")}`);
    if (publishedByAccount) byteRows.push(sql.sql`SELECT ${identifier("contentBytes")}
        FROM (${communityListingByteRows(publishedByAccount)}) community`);
    if (ownedByAccount) byteRows.push(sql.sql`SELECT ${identifier("contentBytes")}
        FROM (${workflowRunFileByteRows(ownedByAccount)}) run_files`);
    const rows = await tx.$queryRaw<Array<{ usedBytes: ByteCount }>>(sql.sql`
        ${billedAccounts}
        SELECT COALESCE(SUM(${identifier("contentBytes")}), 0) AS ${identifier("usedBytes")}
        FROM (${sql.join(byteRows, ' UNION ALL ')}) content`);
    return { usedBytes: storageSize(rows[0]?.usedBytes ?? 0), limitBytes,
        documentLimitBytes: config.documentLimitBytes, revisionRetentionCount: config.revisionRetentionCount };
}

type InventorySelection = Readonly<{
    discussion?: Readonly<{ id: string; withheldMessageIds?: readonly string[] }>;
    kinds?: readonly StorageInventoryKindV1[];
    cursor?: string;
}>;

export class InvalidStorageInventoryCursorError extends Error {
    readonly code = 'invalid_storage_inventory_cursor';
}

const inventoryCursor = z.tuple([
    z.number().check(z.int(), z.minimum(-1)), StorageInventoryKindV1Schema, z.string(), z.string(),
]);
type InventoryCursor = z.infer<typeof inventoryCursor>;
const inventoryPageSize = 10; // Approved storage view's page size.
type ReadWithheldMessages = (messageIds: readonly string[]) => Promise<ReadonlySet<string> | null>;

type InventorySizeRow = { kind: StorageInventoryKindV1; storedSizeBytes: ByteCount | null };
type InventoryItemRow = InventorySizeRow & { itemId: string; parentKey: string; parentItemId: string | null;
    createdAt: Date | bigint | number | string | null; authorAccountId: string | null;
    discussionOwnerAccountId: string | null; artifactStoredKind: string | null;
    artifactDeletedAt: Date | bigint | number | string | null };
type InventoryQueryRow = (InventoryItemRow & { rowType: 'item' }) | {
    rowType: 'summary'; kind: StorageInventoryKindV1; measuredBytes: ByteCount; unknown: ByteCount;
    itemCount: ByteCount;
} | { rowType: 'quota'; measuredBytes: ByteCount };

function projectInventoryItem(row: InventoryItemRow, viewerAccountId: string): StorageInventoryItemV1 {
    let location: StorageInventoryItemV1['location'];
    let viewerMayRemove: boolean | undefined;
    let viewerMayTrim: boolean | undefined;
    switch (row.kind) {
        case 'artifacts':
        case 'artifactOldVersions':
        case 'pluginArtifacts':
            location = { kind: 'artifact', artifactId: row.itemId };
            viewerMayTrim = row.kind !== 'pluginArtifacts' && row.artifactDeletedAt === artifactVisibleWhere.deletedAt
                && viewerMayTrimArtifactRevisions(true, decodeArtifactKindV1(row.artifactStoredKind).kindHint);
            break;
        case 'discussionAttachments':
            location = { kind: 'discussion', discussionId: row.parentKey, messageId: row.parentItemId!, attachmentId: row.itemId };
            viewerMayRemove = viewerMayRemoveDiscussionAttachment(viewerAccountId, row.authorAccountId, row.discussionOwnerAccountId);
            break;
        case 'accountPets':
            location = { kind: 'accountPet', petId: row.itemId };
            break;
        case 'pluginCollections':
            location = { kind: 'pluginCollection', pluginId: row.parentKey, collectionId: row.itemId };
            break;
        case 'teamLogos':
            location = { kind: 'team', teamId: row.itemId };
            break;
        default:
            location = { kind: 'profile' };
            break;
    }
    const date = row.createdAt;
    const createdAt = date === null ? null : storedDateTimestamp(date);
    return { id: row.itemId, kind: row.kind, location, createdAt,
        ...(viewerMayRemove === undefined ? {} : { viewerMayRemove }),
        ...(viewerMayTrim === undefined ? {} : { viewerMayTrim }),
        storedSizeBytes: row.storedSizeBytes === null ? null : storageSize(row.storedSizeBytes) };
}

async function readManagedArtifactInventoryTeamIdsInTx(tx: Tx, accountId: string, authentication?: SessionAccessAuthentication): Promise<string[]> {
    const memberships = await tx.teamMembership.findMany({
        where: { accountId, status: 'active', team: { archivedAt: null } },
        select: { role: true, status: true, account: { select: { status: true } },
            team: { select: { id: true, archivedAt: true, authenticationPolicy: true } } },
    });
    const teams = memberships.filter(({ role, status, account, team }) => resolveTeamMembershipCapabilities({
        role, membershipStatus: status, accountStatus: account.status, teamArchivedAt: team.archivedAt,
    }).manageSettings).map(({ team }) => team);
    if (teams.length === 0) return [];
    const qualifications = await qualifySessionTeamAuthenticationsInTx(tx, { accountId, teams,
        authentication: authentication ?? { authority: 'present_user', env: process.env, authenticationEvidence: undefined } });
    return teams.filter(team => qualifications.get(team.id)?.status === 'satisfied').map(team => team.id);
}

/** Only authenticated or already-admitted identities may reach this projection. */
export async function readStorageInventoryInTx(tx: Tx, accountId: string, selection?: InventorySelection,
    rowsOnly?: false, authentication?: SessionAccessAuthentication): Promise<StorageInventoryV1>;
export async function readStorageInventoryInTx(tx: Tx, accountId: string, selection: InventorySelection, rowsOnly: boolean,
    authentication?: SessionAccessAuthentication):
    Promise<StorageInventoryV1 | StorageInventoryContinuationV1>;
export async function readStorageInventoryInTx(tx: Tx, accountId: string, selection: InventorySelection & { discussion: { id: string } },
    rowsOnly: true, authentication: undefined, readWithheld: ReadWithheldMessages): Promise<StorageInventoryContinuationV1 | null>;
export async function readStorageInventoryInTx(tx: Tx, accountId: string, selection?: InventorySelection, rowsOnly = false,
    authentication?: SessionAccessAuthentication, readWithheld?: ReadWithheldMessages):
    Promise<StorageInventoryV1 | StorageInventoryContinuationV1 | null> {
    const dialect = storageSql();
    const { sql, identifier: name, mysql } = dialect;
    const ordinary = sql.raw(artifactOrdinarySqlPredicate(mysql));
    const discussionId = selection?.discussion?.id;
    const withheldMessageIds = selection?.discussion?.withheldMessageIds ?? [];
    let readable = sql.empty;
    if (withheldMessageIds.length > 0) {
        // The scope may contain more withheld messages than SQL can bind individually.
        const withheld = sqlTextSetSubquery(dialect.dialect, withheldMessageIds, 'utf8mb4_unicode_ci');
        readable = sql.sql`AND m.${name("id")} NOT IN (${withheld})`;
    }
    const discussionRows = sql.sql`
        SELECT 'discussionAttachments' AS kind, att.${name("blobId")} AS ${name("itemId")},
            d.${name("id")} AS ${name("parentKey")}, m.${name("id")} AS ${name("parentItemId")},
            att.${name("storedSizeBytes")} AS ${name("storedSizeBytes")}, m.${name("createdAt")} AS ${name("createdAt")},
            m.${name("authorAccountId")} AS ${name("authorAccountId")},
            d.${name("ownerAccountId")} AS ${name("discussionOwnerAccountId")}, NULL AS ${name("artifactStoredKind")},
            NULL AS ${name("artifactDeletedAt")}
        FROM ${name("Discussion")} d JOIN ${name("DiscussionMessage")} m ON m.${name("discussionId")} = d.${name("id")}
        JOIN ${name("DiscussionAttachment")} att ON att.${name("messageId")} = m.${name("id")}
        WHERE ${discussionId ? sql.sql`d.${name("id")} = ${discussionId}`
            : sql.sql`d.${name("ownerAccountId")} = ${accountId}`} AND att.${name("removedByAccountId")} IS NULL ${readable}`;
    const itemColumns = [
        'itemId', 'parentKey', 'parentItemId', 'storedSizeBytes', 'createdAt',
        'authorAccountId', 'discussionOwnerAccountId', 'artifactStoredKind', 'artifactDeletedAt',
    ].map(name);
    const inventoryColumns = sql.join([name('kind'), ...itemColumns]);
    const includesOrdinaryArtifacts = !discussionId && (!rowsOnly || !selection?.kinds
        || selection.kinds.some(kind => kind === 'artifacts' || kind === 'artifactOldVersions'));
    const managedTeamIds = includesOrdinaryArtifacts ? await readManagedArtifactInventoryTeamIdsInTx(tx, accountId, authentication) : [];
    const accountArtifactScope = sql.sql`a.${name("accountId")} = ${accountId}`;
    const inventoryRows = (kinds?: readonly StorageInventoryKindV1[], materialize = false) => {
        const includes = (kind: StorageInventoryKindV1) => kinds === undefined || kinds.includes(kind);
        const arms: Sql[] = [];
        if (includes('discussionAttachments')) arms.push(discussionRows);
        const artifacts = !discussionId && includes('artifacts');
        const pluginArtifacts = !discussionId && includes('pluginArtifacts');
        const oldVersions = !discussionId && includes('artifactOldVersions');
        const ordinaryArtifacts = artifacts || oldVersions;
        const artifactClass = ordinaryArtifacts && pluginArtifacts ? sql.empty
            : sql.sql`AND ${ordinaryArtifacts ? ordinary : sql.sql`NOT (${ordinary})`}`;
        const accountBytes = artifactByteRows(sql.sql`${accountArtifactScope} ${artifactClass}`, true);
        const teamBytes = ordinaryArtifacts && managedTeamIds.length > 0
            ? sql.sql`UNION ALL ${artifactByteRows(sql.sql`a.${name("ownerTeamId")} IN (${sql.join(managedTeamIds)}) AND ${ordinary}`, true)}`
            : sql.empty;
        const artifactUsage = ordinaryArtifacts || pluginArtifacts ? sql.sql`artifactUsage AS (
            SELECT ${name("artifactId")}, SUM(${name("contentBytes")}) AS total,
                SUM(CASE WHEN history = 1 THEN ${name("contentBytes")} ELSE 0 END) AS old
            FROM (${accountBytes} ${teamBytes}) content
            GROUP BY ${name("artifactId")}
        ),` : sql.empty;
        if (artifacts || pluginArtifacts) arms.push(sql.sql`
            SELECT CASE WHEN ${ordinary} THEN 'artifacts' ELSE 'pluginArtifacts' END,
                a.${name("id")}, '', NULL, CASE WHEN ${ordinary} THEN t.total - t.old ELSE t.total END, a.${name("updatedAt")},
                NULL, NULL, a.${name("kind")}, a.${name("deletedAt")}
            FROM artifactUsage t JOIN ${name("Artifact")} a ON a.${name("id")} = t.${name("artifactId")}
            ${artifacts && pluginArtifacts ? sql.empty
                : sql.sql`WHERE ${artifacts ? ordinary : sql.sql`NOT (${ordinary})`}`}`);
        if (oldVersions) arms.push(sql.sql`
            SELECT 'artifactOldVersions', a.${name("id")}, '', NULL, t.old, a.${name("updatedAt")},
                NULL, NULL, a.${name("kind")}, a.${name("deletedAt")}
            FROM artifactUsage t JOIN ${name("Artifact")} a ON a.${name("id")} = t.${name("artifactId")}
            WHERE t.old > 0 AND ${ordinary}`);
        if (!discussionId) {
            if (includes('accountPets')) arms.push(sql.sql`
            SELECT 'accountPets', ${name("id")}, '', NULL, ${name("sizeBytes")}, ${name("createdAt")}, NULL, NULL, NULL, NULL
            FROM ${name("AccountPetPackage")} WHERE ${name("accountId")} = ${accountId} AND ${name("deletedAt")} IS NULL`);
            const profilePictures = includes('profilePictures');
            const avatars = includes('avatars');
            if (profilePictures || avatars) {
                const picture = sql.sql`${name("reuseKey")} IN (${sql.join([publicProfilePictureAppliedReuseKey,
                    publicProfilePictureRejectedReuseKey, publicProfilePictureWritingReuseKey])})`;
                const avatar = sql.sql`${name("path")} LIKE ${accountAvatarObjectPrefix(accountId) + '%'}`;
                const kind = profilePictures && avatars ? sql.sql`CASE WHEN ${picture} THEN 'profilePictures' ELSE 'avatars' END`
                    : profilePictures ? sql.sql`'profilePictures'` : sql.sql`'avatars'`;
                const filter = profilePictures && avatars ? sql.sql`(${picture} OR ${avatar})` : profilePictures ? picture : avatar;
                arms.push(sql.sql`
                SELECT ${kind}, ${name("id")}, '', NULL, ${name("storedSizeBytes")}, ${name("createdAt")}, NULL, NULL, NULL, NULL
                FROM ${name("UploadedFile")} WHERE ${name("accountId")} = ${accountId} AND ${filter}`);
            }
            // Put typed createdAt columns before NULL-only arms for PostgreSQL's pairwise UNION typing.
            if (includes('pluginCollections')) arms.push(sql.sql`
            SELECT 'pluginCollections', ${name("collectionId")}, ${name("pluginId")}, NULL, ${name("encodedBytes")}, NULL, NULL, NULL, NULL, NULL
            FROM ${name("PluginCollectionUsage")} WHERE ${name("accountId")} = ${accountId}`);
            if (includes('teamLogos')) arms.push(sql.sql`
            SELECT 'teamLogos', t.${name("id")}, '', NULL, t.${name("logoStoredSizeBytes")}, NULL, NULL, NULL, NULL, NULL
            FROM ${name("TeamMembership")} tm JOIN ${name("Team")} t ON t.${name("id")} = tm.${name("teamId")}
            WHERE tm.${name("accountId")} = ${accountId} AND tm.${name("status")} = 'active'
            AND tm.${name("role")} = 'owner' AND t.${name("logo")} IS NOT NULL`);
        }
        // MySQL materializes the Account inventory because UNION ALL prevents CTE merging.
        const shared = materialize && !mysql ? sql.sql`MATERIALIZED` : sql.empty;
        return sql.sql`WITH ${artifactUsage} inventory (${inventoryColumns}) AS ${shared} (${sql.join(arms, ' UNION ALL ')})`;
    };
    let after: InventoryCursor | undefined;
    if (selection?.cursor) {
        try { after = inventoryCursor.parse(JSON.parse(Buffer.from(selection.cursor, 'base64url').toString('utf8'))); }
        catch { throw new InvalidStorageInventoryCursorError(); }
    }
    const wantsItems = selection !== undefined && selection.kinds?.length !== 0
        && (!discussionId || !selection.kinds || selection.kinds.includes('discussionAttachments'));
    const size = sql.sql`COALESCE(${name("storedSizeBytes")}, -1)`;
    const position = sql.sql`kind, ${name("parentKey")}, ${name("itemId")}`;
    const order = sql.sql`${size} DESC, ${position}`;
    const pageQuery = (after: InventoryCursor | undefined, kinds?: readonly StorageInventoryKindV1[]) => {
        const conditions: Sql[] = [];
        if (after) {
            // Some narrowed inventories store sizes as Int, but a cursor can carry any safe byte count.
            const cursorSize = mysql ? sql.sql`CAST(${after[0]} AS SIGNED)` : sql.sql`CAST(${after[0]} AS BIGINT)`;
            conditions.push(sql.sql`(${size} < ${cursorSize} OR (${size} = ${cursorSize}
                AND (${position}) > (${after[1]}, ${after[2]}, ${after[3]})))`);
        }
        if (kinds) conditions.push(sql.sql`kind IN (${sql.join(kinds)})`);
        const where = conditions.length ? sql.sql`WHERE ${sql.join(conditions, ' AND ')}` : sql.empty;
        return sql.sql`SELECT * FROM inventory ${where} ORDER BY ${order} LIMIT ${inventoryPageSize + 1}`;
    };
    const positionOf = (row: InventoryItemRow): InventoryCursor => [row.storedSizeBytes === null ? -1 : storageSize(row.storedSizeBytes),
        row.kind, row.parentKey, row.itemId];
    const projectPage = async (found: readonly InventoryItemRow[]): Promise<StorageInventoryContinuationV1['page']> => {
        const visible = found.slice(0, inventoryPageSize);
        const last = visible.at(-1);
        const nextCursor = found.length > inventoryPageSize && last
            ? Buffer.from(JSON.stringify(positionOf(last))).toString('base64url') : undefined;
        const items = visible.map(row => projectInventoryItem(row, accountId));
        const eligible = items.flatMap((item, index) => {
            if (item.kind !== 'artifactOldVersions' || !item.viewerMayTrim) return [];
            return [{ id: item.id, kindHint: decodeArtifactKindV1(visible[index]!.artifactStoredKind).kindHint }];
        });
        if (eligible.length === 0) return { items, ...(nextCursor ? { nextCursor } : {}) };
        const previews = await readArtifactTrimPreviewsInTx(tx, eligible);
        return { items: items.map(item => {
            const trimPreviewBytes = item.kind === 'artifactOldVersions' ? previews.get(item.id) : undefined;
            return trimPreviewBytes === undefined ? item : { ...item, trimPreviewBytes };
        }), ...(nextCursor ? { nextCursor } : {}) };
    };
    if (rowsOnly && selection) {
        if (!wantsItems) return { page: { items: [] } };
        const inventory = inventoryRows(discussionId ? undefined : selection.kinds);
        const readCandidates = (after: InventoryCursor | undefined) => tx.$queryRaw<InventoryItemRow[]>(sql.sql`${inventory} ${pageQuery(after)}`);
        if (!readWithheld) return { page: await projectPage(await readCandidates(after)) };
        const found: InventoryItemRow[] = [];
        let scanAfter = after;
        while (found.length <= inventoryPageSize) {
            const candidates = await readCandidates(scanAfter);
            // This branch only reads Discussion rows, whose parentItemId is the joined message's ID.
            const last = candidates.at(-1);
            if (!last) break;
            const withheld = await readWithheld([...new Set(candidates.map(row => row.parentItemId!))]);
            if (!withheld) return null;
            found.push(...candidates.filter(row => !withheld.has(row.parentItemId!)));
            if (candidates.length <= inventoryPageSize) break;
            scanAfter = positionOf(last);
        }
        return { page: await projectPage(found) };
    }

    const owner: ArtifactOwnerV1 = { kind: 'account', accountId };
    const budget = discussionId ? null : await readArtifactBudgetInTx(tx, owner, await readHomeEffectiveEnv({ tx }));
    const quotaLimit = budget?.limitBytes ?? null;
    const teamQuota = quotaLimit !== null && budget?.teamPool
        ? await countArtifactStorageInTx(tx, owner, budget)
        : null;
    const personalQuotaTotals = quotaLimit !== null && !teamQuota ? sql.sql`
        UNION ALL
        SELECT 'quota', NULL, COALESCE(SUM(${name("contentBytes")}), 0), 0, 0
        FROM (
            SELECT t.total AS ${name("contentBytes")}
            FROM artifactUsage t JOIN ${name("Artifact")} a ON a.${name("id")} = t.${name("artifactId")}
            WHERE ${accountArtifactScope} AND ${artifactBillingSqlPredicate(dialect)}
            UNION ALL
            SELECT ${name("contentBytes")}
            FROM (${communityListingByteRows(sql.sql`a.${name("publisherAccountId")} = ${accountId}`)}) listings
            UNION ALL
            SELECT ${name("contentBytes")}
            FROM (${workflowRunFileByteRows(sql.sql`a.${name("accountId")} = ${accountId}`)}) run_files
        ) quota_content` : sql.empty;
    const totals = sql.sql`
        SELECT 'summary' AS ${name('rowType')}, kind,
            COALESCE(SUM(${name("storedSizeBytes")}), 0) AS ${name("measuredBytes")},
            COUNT(*) - COUNT(${name("storedSizeBytes")}) AS ${name('unknown')},
            COUNT(*) AS ${name("itemCount")}
        FROM inventory GROUP BY kind
        ${personalQuotaTotals}`;
    const inventory = inventoryRows(undefined, wantsItems);
    const rows = await tx.$queryRaw<InventoryQueryRow[]>(wantsItems ? sql.sql`
        ${inventory}
        SELECT * FROM (
            SELECT totals.*, ${sql.join(itemColumns.map(column => sql.sql`NULL AS ${column}`))} FROM (${totals}) totals
            UNION ALL
            SELECT 'item', kind, NULL, NULL, NULL, ${sql.join(itemColumns)}
            FROM (${pageQuery(after, selection.kinds)}) page
        ) result ORDER BY ${order}` : sql.sql`${inventory} ${totals}`);
    const kinds: NonNullable<StorageInventoryV1['kinds']> = {};
    const byKind: StorageInventoryV1['byKind'] = {
        artifacts: 0, pluginArtifacts: 0, discussionAttachments: 0, accountPets: 0, pluginCollections: 0,
    };
    const unmeasuredKinds: StorageInventoryV1['unmeasuredKinds'] = [];
    let totalBytes = 0;
    const byRowKind = new Map(rows.flatMap(row => row.rowType === 'summary' ? [[row.kind, row] as const] : []));
    for (const kind of StorageInventoryKindV1Schema.options) {
        if (discussionId && kind !== 'discussionAttachments') continue;
        const row = byRowKind.get(kind);
        const bytes = storageSize(row?.measuredBytes ?? 0);
        const unknown = storageSize(row?.unknown ?? 0) > 0;
        kinds[kind] = { storedSizeBytes: unknown ? null : bytes, itemCount: storageSize(row?.itemCount ?? 0) };
        totalBytes += bytes;
        if (kind === 'artifactOldVersions') byKind.artifacts += bytes;
        else if (kind === 'profilePictures' || kind === 'avatars' || kind === 'teamLogos') {
            if (unknown) unmeasuredKinds.push(kind);
        } else byKind[kind] += bytes;
    }
    const personalQuota = rows.find(row => row.rowType === 'quota');
    const summary = { totalBytes: storageSize(totalBytes), byKind, artifactLimitBytes: quotaLimit, unmeasuredKinds,
        ...(teamQuota ? { artifactBilledBytes: teamQuota.usedBytes }
            : personalQuota ? { artifactBilledBytes: storageSize(personalQuota.measuredBytes) } : {}) };
    return selection ? { ...summary, kinds, page: await projectPage(rows.filter(row => row.rowType === 'item')) } : summary;
}

/** Same snapshot as the admitted page. Work is proportional to page rows and their stored versions. */
export async function readArtifactStoredSizesInTx(tx: Tx, admittedIds: readonly string[], includeDetails = true): Promise<ReadonlyMap<string, number>> {
    if (admittedIds.length === 0) return new Map();
    const { sql, identifier: name } = storageSql();
    const uniqueIds = [...new Set(admittedIds)];
    const sizes = new Map<string, number>();
    for (const chunk of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1 })) {
        const rows = await tx.$queryRaw<Array<{ artifactId: string; storedSizeBytes: ByteCount }>>(sql.sql`
            WITH admitted AS (SELECT ${name("id")} FROM ${name("Artifact")} WHERE ${name("id")} IN (${sql.join([...chunk])}))
            SELECT ${name("artifactId")}, SUM(${name("contentBytes")}) AS ${name("storedSizeBytes")}
            FROM (${artifactByteRows(sql.sql`a.${name("id")} IN (SELECT ${name("id")} FROM admitted)`, false, includeDetails)}) content
            GROUP BY ${name("artifactId")}`);
        for (const row of rows) sizes.set(row.artifactId, storageSize(row.storedSizeBytes));
    }
    return sizes;
}

type ArtifactNextWriteBytes = Readonly<{
    nextHeaderBytes: number;
    nextBodyBytes: number;
    nextProvenanceBytes?: number;
    candidateBlobBytes?: number;
}>;

type ExistingArtifactBudgetProjection = Readonly<{
    approvalState?: string | null;
    artifactId: string;
    currentKind?: string | null;
}> & (Readonly<{ kindOnly: true }> | (ArtifactNextWriteBytes & Readonly<{
    currentHeaderBytes?: number;
    currentBodyBytes?: number;
    currentProvenanceBytes?: number;
    displacedRevision?: ArtifactRevisionTime;
    currentCoverBodyVersion?: number;
    pinnedBodyVersions?: readonly number[];
    revisionBytesDelta?: number;
    currentBlobId?: string | null;
    nextBlobId?: string | null;
    blobBytesDelta?: number;
    designBuildBytesDelta?: number;
}>));

type ArtifactStorageProjectionInput = ArtifactStorageOwner & Readonly<{ nextKind: string | null }>
    & ((ArtifactNextWriteBytes & Readonly<{ freshCreate: true; allowAccountBudgetOverflow?: true }>) | ExistingArtifactBudgetProjection);

type ArtifactStorageProjectionOptions = Readonly<{ enforceAccountLimit?: boolean }>;

export async function checkArtifactStorageBudgetInTx(
    tx: Tx,
    input: ArtifactStorageProjectionInput,
    env?: NodeJS.ProcessEnv,
    options?: ArtifactStorageProjectionOptions,
): Promise<ArtifactQuotaExceeded | null> {
    return (await projectArtifactStorageWriteInTx(tx, input, env, options)).quota;
}

export async function checkArtifactAccountStorageMigrationBudgetInTx(
    tx: Tx,
    input: Readonly<{ accountId: string; billedBytesDelta: number }>,
    env?: NodeJS.ProcessEnv,
): Promise<ArtifactQuotaExceeded | null> {
    if (input.billedBytesDelta <= 0) return null;
    const owner = { kind: 'account', accountId: input.accountId } as const;
    const budget = await readArtifactBudgetInTx(tx, owner, env ?? await readHomeEffectiveEnv({ tx }));
    return checkProjectedArtifactAccountLimitInTx(tx, owner, budget, input.billedBytesDelta);
}

/** Charge newly stored bytes to the existing Artifact and owner budgets. */
export async function checkArtifactAdditionalStorageBudgetInTx(tx: Tx, input: Readonly<{
    owner: ArtifactOwnerV1; artifactId: string; kind: string | null; additionalStoredBytes: number;
}>): Promise<ArtifactQuotaExceeded | null> {
    const budget = await readArtifactBudgetInTx(tx, input.owner, await readHomeEffectiveEnv({ tx }));
    if (budget.config.documentLimitBytes === null && budget.limitBytes === null) return null;
    const sizes = await readArtifactStoredSizesInTx(tx, [input.artifactId]);
    const documentBytes = storageSize((sizes.get(input.artifactId) ?? 0) + input.additionalStoredBytes);
    return checkProjectedArtifactLimitsInTx(tx, input.owner, budget, documentBytes, input.additionalStoredBytes,
        !isApprovalStoredKind(input.kind));
}

/** Project the write before it changes the head, history or cursor. */
export async function projectArtifactStorageWriteInTx(
    tx: Tx,
    input: ArtifactStorageProjectionInput,
    env?: NodeJS.ProcessEnv,
    options?: ArtifactStorageProjectionOptions,
): Promise<{
    quota: ArtifactQuotaExceeded | null;
    revisionEvictions?: ReadonlySet<number>;
}> {
    const owner: ArtifactOwnerV1 = input.owner ?? { kind: 'account', accountId: input.accountId };
    const budget = await readArtifactBudgetInTx(tx, owner, env ?? await readHomeEffectiveEnv({ tx }));
    const { config, limitBytes } = budget;
    const enforceAccountLimit = options?.enforceAccountLimit ?? (!isApprovalStoredKind(input.nextKind)
        && !('freshCreate' in input && input.allowAccountBudgetOverflow));
    if (config.documentLimitBytes === null && (!enforceAccountLimit || limitBytes === null)) return { quota: null };
    if ('kindOnly' in input) {
        if (!isApprovalStoredKind(input.currentKind) || !enforceAccountLimit || limitBytes === null) return { quota: null };
        const sizes = await readArtifactStoredSizesInTx(tx, [input.artifactId]);
        const documentBytes = sizes.get(input.artifactId) ?? 0;
        return { quota: await checkProjectedArtifactLimitsInTx(tx, owner, budget, documentBytes, documentBytes, enforceAccountLimit) };
    }
    const headBytes = storageSize(input.nextHeaderBytes + input.nextBodyBytes + (input.nextProvenanceBytes ?? 0));
    if ('freshCreate' in input) {
        // The caller proved the parent absent in this transaction, so neither child table can contribute bytes.
        const documentBytes = storageSize(headBytes + storageSize(input.candidateBlobBytes ?? 0));
        return { quota: await checkProjectedArtifactLimitsInTx(tx, owner, budget, documentBytes, documentBytes, enforceAccountLimit) };
    }
    const { sql, identifier, bytes } = storageSql();
    const rows = await tx.$queryRaw<Array<{
        bodyVersion: ByteCount; createdAt: Date | ByteCount; sizeBytes: ByteCount; blobId: string | null;
    }>>(sql.sql`
        SELECT ${identifier("bodyVersion")}, ${identifier("createdAt")},
            ${bytes("body")} + COALESCE(${bytes("provenance")}, 0) AS ${identifier("sizeBytes")},
            ${identifier("blobId")} FROM ${identifier("ArtifactRevision")}
        WHERE ${identifier("artifactId")} = ${input.artifactId} ORDER BY ${identifier("bodyVersion")} DESC`);
    const revisionEvictions = input.displacedRevision && selectArtifactRevisionEvictions([
        input.displacedRevision,
        ...rows.map(row => ({ bodyVersion: Number(row.bodyVersion), savedAtMs: storedDateTimestamp(row.createdAt) })),
    ], retainedRevisionCount(config.revisionRetentionCount, input.approvalState), input.pinnedBodyVersions ?? []);
    let currentRevisionBytesRaw = 0;
    let retainedRevisionBytes = 0;
    const retainedIds = new Set<string>();
    for (const row of rows) {
        const size = storageSize(row.sizeBytes);
        currentRevisionBytesRaw += size;
        if (!revisionEvictions?.has(Number(row.bodyVersion))) {
            retainedRevisionBytes += size;
            if (row.blobId) retainedIds.add(row.blobId);
        }
    }
    const builds = decodeArtifactKindV1(input.currentKind).kindHint === DESIGN_WORK_ARTIFACT_KIND_V1
        ? await tx.artifactDesignBuild.findMany({
            where: { artifactId: input.artifactId, deletedAt: null }, select: { blobIds: true, storedSizeBytes: true },
        }) : [];
    addArtifactDesignBuildBlobIds(retainedIds, builds);
    const buildBytes = storageSize(builds.reduce((sum, build) => sum + build.storedSizeBytes, 0n));
    const currentRevisionBytes = storageSize(currentRevisionBytesRaw);
    const retainHead = input.displacedRevision && !revisionEvictions?.has(input.displacedRevision.bodyVersion);
    const revisionBytesDelta = retainedRevisionBytes - currentRevisionBytes
        + (retainHead ? (input.currentBodyBytes ?? 0) + (input.currentProvenanceBytes ?? 0) : 0) + (input.revisionBytesDelta ?? 0);
    const blobs = await tx.artifactBlob.findMany({ where: { artifactId: input.artifactId }, select: { id: true, storedSizeBytes: true, coverBodyVersion: true } });
    if (retainHead && input.currentBlobId) retainedIds.add(input.currentBlobId);
    const nextBlobId = input.nextBlobId === undefined ? input.currentBlobId : input.nextBlobId;
    if (nextBlobId) retainedIds.add(nextBlobId);
    let currentBlobBytesRaw = 0;
    let retainedBlobBytes = 0;
    for (const blob of blobs) {
        const size = storageSize(blob.storedSizeBytes);
        currentBlobBytesRaw += size;
        if (retainedIds.has(blob.id) || blob.coverBodyVersion === input.currentCoverBodyVersion) retainedBlobBytes += size;
    }
    const currentBlobBytes = storageSize(currentBlobBytesRaw);
    const projectedBlobBytes = storageSize(retainedBlobBytes
        + (input.candidateBlobBytes ?? 0) + (input.blobBytesDelta ?? 0));
    const documentBytes = storageSize(headBytes + currentRevisionBytes + revisionBytesDelta + projectedBlobBytes
        + buildBytes + (input.designBuildBytesDelta ?? 0));
    const currentBytes = (input.currentHeaderBytes ?? 0) + (input.currentBodyBytes ?? 0) + (input.currentProvenanceBytes ?? 0)
        + currentRevisionBytes + currentBlobBytes + buildBytes;
    return { quota: await checkProjectedArtifactLimitsInTx(tx, owner, budget, documentBytes,
        documentBytes - (isApprovalStoredKind(input.currentKind) ? 0 : currentBytes), enforceAccountLimit), revisionEvictions };
}

async function checkProjectedArtifactLimitsInTx(tx: Tx, owner: ArtifactOwnerV1, budget: ArtifactBudget,
    documentBytes: number, billedBytesDelta: number, enforceAccountLimit: boolean): Promise<ArtifactQuotaExceeded | null> {
    const { config } = budget;
    if (config.documentLimitBytes !== null && documentBytes > config.documentLimitBytes) {
        return { error: "quota_exceeded", budget: "document", limitBytes: config.documentLimitBytes, usedBytes: documentBytes };
    }
    return enforceAccountLimit ? checkProjectedArtifactAccountLimitInTx(tx, owner, budget, billedBytesDelta) : null;
}

export async function checkWorkflowRunFileStorageBudgetInTx(tx: Tx, accountId: string, storedBytes: number) {
    const owner = { kind: 'account', accountId } as const;
    const budget = await readArtifactBudgetInTx(tx, owner, await readHomeEffectiveEnv({ tx }));
    return checkProjectedArtifactAccountLimitInTx(tx, owner, budget, storedBytes);
}

async function checkProjectedArtifactAccountLimitInTx(
    tx: Tx, owner: ArtifactOwnerV1, budget: ArtifactBudget, billedBytesDelta: number,
): Promise<ArtifactQuotaExceeded | null> {
    const { limitBytes } = budget;
    if (limitBytes === null) return null;
    const usage = await countArtifactStorageInTx(tx, owner, budget);
    const usedBytes = storageSize(usage.usedBytes + billedBytesDelta);
    return usedBytes > limitBytes
        ? { error: "quota_exceeded", budget: "account", limitBytes, usedBytes }
        : null;
}

/** A snapshot can avoid a doomed object write. Serialized mutation still decides admission. */
export async function checkArtifactBlobUploadBudgetInSnapshot(input: Readonly<{
    accountId: string;
    artifactId: string;
    plain: boolean;
    header?: Uint8Array;
    body: Uint8Array;
    provenance?: Uint8Array;
    candidateBlobBytes: number;
    nextKind?: string | null;
    update?: Readonly<{ expectedHeaderVersion?: number; expectedBodyVersion: number }>;
}>): Promise<ArtifactQuotaExceeded | null> {
    const env = await readHomeEffectiveEnv();
    if (readArtifactStorageEnv(env).documentLimitBytes === null && !homeMaySetArtifactAccountLimit(env)) return null;

    const { accountId, artifactId, update } = input;
    const storedSize = (field: 'header' | 'body' | 'provenance', content: Uint8Array) =>
        (input.plain ? storePlainArtifactDbBytes({ accountId, artifactId, field, content }) : content)?.byteLength;
    const nextHeaderBytes = input.header && storedSize('header', input.header);
    const nextBodyBytes = storedSize('body', input.body);
    const nextProvenanceBytes = input.provenance ? storedSize('provenance', input.provenance) : 0;
    if ((input.header && nextHeaderBytes === undefined) || nextBodyBytes === undefined || nextProvenanceBytes === undefined) return null;

    return inReadSnapshot(async tx => {
        const next = { accountId, nextBodyBytes, nextProvenanceBytes, candidateBlobBytes: input.candidateBlobBytes };
        if (!update) {
            // The existing create path owns replay and ID conflicts.
            if (await tx.artifact.findUnique({ where: { id: artifactId }, select: { id: true } })) return null;
            return checkArtifactStorageBudgetInTx(tx, { ...next, freshCreate: true,
                nextKind: input.nextKind ?? null, nextHeaderBytes: nextHeaderBytes ?? 0 });
        }
        const { sql, identifier: name, bytes, mysql } = storageSql();
        const [current] = await tx.$queryRaw<Array<{
            headerVersion: ByteCount; bodyVersion: ByteCount; updatedAt: Date | ByteCount;
            currentBlobId: string | null; kind: string | null;
            headerBytes: ByteCount; bodyBytes: ByteCount; provenanceBytes: ByteCount;
        }>>(sql.sql`
            SELECT ${name('headerVersion')}, ${name('bodyVersion')}, ${name('updatedAt')}, ${name('currentBlobId')}, ${name('kind')},
                ${bytes('header')} AS ${name('headerBytes')}, ${bytes('body')} AS ${name('bodyBytes')},
                COALESCE(${bytes('provenance')}, 0) AS ${name('provenanceBytes')}
            FROM ${name('Artifact')} a
            WHERE a.${name('id')} = ${artifactId} AND a.${name('accountId')} = ${accountId}
                AND a.${name('deletedAt')} IS NULL AND ${sql.raw(artifactOrdinarySqlPredicate(mysql))}`);
        // A version mismatch goes through the incumbent replay/CAS path.
        if (!current || Number(current.bodyVersion) !== update.expectedBodyVersion
            || (update.expectedHeaderVersion !== undefined && Number(current.headerVersion) !== update.expectedHeaderVersion)) return null;
        const currentHeaderBytes = storageSize(current.headerBytes);
        return checkArtifactStorageBudgetInTx(tx, { ...next, artifactId, nextBlobId: null, currentKind: current.kind,
            nextKind: input.nextKind === undefined ? current.kind : input.nextKind,
            nextHeaderBytes: nextHeaderBytes ?? currentHeaderBytes,
            currentHeaderBytes, currentBodyBytes: storageSize(current.bodyBytes),
            currentProvenanceBytes: storageSize(current.provenanceBytes),
            currentBlobId: current.currentBlobId,
            displacedRevision: { bodyVersion: update.expectedBodyVersion, savedAtMs: storedDateTimestamp(current.updatedAt) },
            pinnedBodyVersions: await readProjectPinnedArtifactBodyVersionsInTx(tx, artifactId, decodeArtifactKindV1(current.kind).kindHint) });
    }, { transactionClass: 'artifact-blob-quota-snapshot' });
}

/** Source admission serializes replacement with the same Artifact write lock. */
export async function readProjectPinnedArtifactBodyVersionsInTx(tx: Tx, artifactId: string,
    kindHint: string | null | undefined): Promise<number[]> {
    const pins = await readProjectPinnedArtifactBodyVersionsForArtifactsInTx(tx, [{ id: artifactId, kindHint }]);
    return pins.get(artifactId) ?? [];
}

type ArtifactPinScope = { id: string; kindHint: string | null | undefined };

async function readProjectPinnedArtifactBodyVersionsForArtifactsInTx(tx: Tx, artifacts: readonly ArtifactPinScope[]) {
    const ids = artifacts
        .filter(({ kindHint }) => kindHint == null || kindHint === DESIGN_SYSTEM_ARTIFACT_KIND_V1)
        .map(({ id }) => id);
    const pins = new Map<string, number[]>();
    if (ids.length === 0) return pins;
    const { sql, dialect } = storageSql();
    type PinRow = { artifactId: string; bodyVersion: ByteCount };
    const rows = dialect === 'mysql' ? await tx.$queryRaw<PinRow[]>(sql.sql`
        SELECT DISTINCT requested.id AS artifactId, attachment.bodyVersion FROM \`ProjectSource\` s
        CROSS JOIN JSON_TABLE(IF(JSON_TYPE(s.attachments) = 'ARRAY', s.attachments, JSON_EXTRACT(s.attachments, '$.items')),
            '$[*]' COLUMNS (purpose VARCHAR(32) PATH '$.purpose', artifactId VARCHAR(191) PATH '$.ref.artifactId',
                bodyVersion INT PATH '$.revision.bodyVersion')) attachment
        INNER JOIN JSON_TABLE(${JSON.stringify(ids)}, '$[*]' COLUMNS (id VARCHAR(191) PATH '$')) requested
            ON requested.id COLLATE utf8mb4_unicode_ci = attachment.artifactId COLLATE utf8mb4_unicode_ci
        WHERE s.deletedAt IS NULL AND attachment.purpose = 'design_system'`)
        : dialect === 'sqlite' ? await tx.$queryRaw<PinRow[]>(sql.sql`
        SELECT DISTINCT json_extract(attachment.value, '$.ref.artifactId') AS "artifactId",
            json_extract(attachment.value, '$.revision.bodyVersion') AS "bodyVersion"
        FROM "ProjectSource" s CROSS JOIN json_each(CASE WHEN json_type(s."attachments") = 'array'
            THEN s."attachments" ELSE json_extract(s."attachments", '$.items') END) attachment
        WHERE s."deletedAt" IS NULL AND json_extract(attachment.value, '$.purpose') = 'design_system'
            AND json_extract(attachment.value, '$.ref.artifactId') IN (${sqlTextSetSubquery(dialect, ids, 'utf8mb4_unicode_ci')})`)
        : await tx.$queryRaw<PinRow[]>(sql.sql`
        SELECT DISTINCT attachment.value->'ref'->>'artifactId' AS "artifactId",
            attachment.value->'revision'->>'bodyVersion' AS "bodyVersion"
        FROM "ProjectSource" s CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s."attachments"::jsonb) = 'array'
            THEN s."attachments"::jsonb ELSE s."attachments"::jsonb->'items' END) attachment(value)
        WHERE s."deletedAt" IS NULL AND attachment.value->>'purpose' = 'design_system'
            AND attachment.value->'ref'->>'artifactId' IN (${sqlTextSetSubquery(dialect, ids, 'utf8mb4_unicode_ci')})`);
    for (const row of rows) {
        const version = Number(row.bodyVersion);
        if (!Number.isSafeInteger(version) || version <= 0) continue;
        const existing = pins.get(row.artifactId);
        if (existing) existing.push(version);
        else pins.set(row.artifactId, [version]);
    }
    return pins;
}

/** Project a trim in the inventory snapshot using the same pin and orphan owners as the mutation. */
async function readArtifactTrimPreviewsInTx(tx: Tx, artifacts: readonly ArtifactPinScope[]) {
    const { sql, identifier: name, bytes, dialect, mysql } = storageSql();
    const scope = sqlTextSetSubquery(dialect, artifacts.map(({ id }) => id), 'utf8mb4_unicode_ci');
    const pins = await readProjectPinnedArtifactBodyVersionsForArtifactsInTx(tx, artifacts);
    const pinKeys = [...pins].flatMap(([id, versions]) => versions.map(version => `${id}:${version}`));
    const key = mysql ? sql.sql`CONCAT(r.${name('artifactId')}, ':', r.${name('bodyVersion')})`
        : sql.sql`(r.${name('artifactId')} || ':' || r.${name('bodyVersion')})`;
    const kept = pinKeys.length > 0
        ? sql.sql`CASE WHEN ${key} IN (${sqlTextSetSubquery(dialect, pinKeys, 'utf8mb4_unicode_ci')}) THEN 1 ELSE 0 END`
        : sql.sql`0`;
    type PreviewRow = {
        artifactId: string; blobId: string | null; kind: 'revision' | 'head' | 'blob'; bytes: ByteCount; kept: ByteCount;
    };
    // Group revisions by blob before returning counts and bytes. No stored content leaves the database.
    const rows = await tx.$queryRaw<PreviewRow[]>(sql.sql`
        WITH revision_bytes AS (
            SELECT r.${name('artifactId')}, r.${name('blobId')}, ${kept} AS kept,
                ${bytes('body', 'r')} + COALESCE(${bytes('provenance', 'r')}, 0) AS content_bytes
            FROM ${name('ArtifactRevision')} r WHERE r.${name('artifactId')} IN (${scope})
        )
        SELECT ${name('artifactId')}, ${name('blobId')}, 'revision' AS kind,
            SUM(CASE WHEN kept = 0 THEN content_bytes ELSE 0 END) AS bytes, MAX(kept) AS kept
        FROM revision_bytes GROUP BY ${name('artifactId')}, ${name('blobId')}
        UNION ALL
        SELECT ${name('id')}, ${name('currentBlobId')}, 'head', 0, 0
        FROM ${name('Artifact')} WHERE ${name('id')} IN (${scope})
        UNION ALL
        SELECT ${name('artifactId')}, ${name('id')}, 'blob', ${name('storedSizeBytes')}, 0
        FROM ${name('ArtifactBlob')} WHERE ${name('artifactId')} IN (${scope})`);
    type Preview = { headBlobId: string | null; keptBlobIds: string[]; blobs: { id: string; bytes: number }[]; revisionBytes: number };
    const byArtifact = new Map(artifacts.map(({ id }): [string, Preview] =>
        [id, { headBlobId: null, keptBlobIds: [], blobs: [], revisionBytes: 0 }]));
    for (const row of rows) {
        const preview = byArtifact.get(row.artifactId)!;
        switch (row.kind) {
            case 'head':
                preview.headBlobId = row.blobId;
                break;
            case 'blob':
                preview.blobs.push({ id: row.blobId!, bytes: storageSize(row.bytes) });
                break;
            case 'revision':
                preview.revisionBytes += storageSize(row.bytes);
                if (row.blobId !== null && Number(row.kept) === 1) preview.keptBlobIds.push(row.blobId);
                break;
        }
    }
    const buildArtifactIds = artifacts.filter(({ kindHint }) => kindHint === DESIGN_WORK_ARTIFACT_KIND_V1).map(({ id }) => id);
    for (const ids of portableQueryChunks({ values: buildArtifactIds, bindingsPerValue: 1, fixedBindings: 0 })) {
        const builds = await tx.artifactDesignBuild.findMany({
            where: { artifactId: { in: [...ids] }, deletedAt: null }, select: { artifactId: true, blobIds: true },
        });
        const keptByArtifact = new Map<string, Set<string>>();
        for (const build of builds) {
            const kept = keptByArtifact.get(build.artifactId) ?? new Set(byArtifact.get(build.artifactId)!.keptBlobIds);
            keptByArtifact.set(build.artifactId, addArtifactDesignBuildBlobIds(kept, [build]));
        }
        for (const [id, kept] of keptByArtifact) byArtifact.get(id)!.keptBlobIds = [...kept];
    }
    return new Map([...byArtifact].map(([id, { headBlobId, keptBlobIds, blobs, revisionBytes }]) => {
        const orphanBytes = selectArtifactOrphanBlobs(blobs, headBlobId, keptBlobIds)
            .reduce((total, blob) => total + blob.bytes, 0);
        return [id, storageSize(revisionBytes + orphanBytes)];
    }));
}

/** Successful body CAS writes retain the displaced stored bytes in the same transaction. */
export async function retainArtifactBodyRevisionInTx(tx: Tx, input: Readonly<{
    /** The stored approval state after this write. */
    approvalState?: string | null;
    artifactId: string;
    bodyVersion: number;
    body: Uint8Array;
    bodyWrittenBy: string | null;
    provenance?: Uint8Array | null;
    blobId?: string | null;
    createdAt: Date;
    pinnedBodyVersions: readonly number[];
    revisionEvictions?: ReadonlySet<number>;
}>, env?: NodeJS.ProcessEnv) {
    const { approvalState, pinnedBodyVersions, revisionEvictions, ...revision } = input;
    const evictions = revisionEvictions ?? await readArtifactRevisionEvictionsInTx(tx, revision, pinnedBodyVersions, approvalState, env);
    if (!evictions.has(revision.bodyVersion)) {
        await tx.artifactRevision.create({ data: { ...revision, body: Buffer.from(input.body), provenance: input.provenance ? Buffer.from(input.provenance) : null }, select: { artifactId: true } });
    }
    for (const chunk of portableQueryChunks({ values: [...evictions], bindingsPerValue: 1, fixedBindings: 2 })) {
        await tx.artifactRevisionAcceptance.deleteMany({ where: { artifactId: revision.artifactId, bodyVersion: { in: [...chunk] } } });
    }
    const staleVersions = [...evictions].filter(version => version !== revision.bodyVersion);
    for (const chunk of portableQueryChunks({ values: staleVersions, bindingsPerValue: 1, fixedBindings: 2 })) {
        await tx.artifactRevision.deleteMany({ where: { artifactId: revision.artifactId, bodyVersion: { in: [...chunk] } } });
    }
}

async function readArtifactRevisionEvictionsInTx(
    tx: Tx,
    revision: Readonly<{ artifactId: string; bodyVersion: number; createdAt: Date }>,
    pinnedBodyVersions: readonly number[],
    approvalState: string | null | undefined,
    env?: NodeJS.ProcessEnv,
): Promise<ReadonlySet<number>> {
    const count = retainedRevisionCount(readArtifactStorageEnv(env ?? await readHomeEffectiveEnv({ tx })).revisionRetentionCount, approvalState);
    const rows = await tx.artifactRevision.findMany({ where: { artifactId: revision.artifactId },
        orderBy: { bodyVersion: "desc" }, select: { bodyVersion: true, createdAt: true } });
    return selectArtifactRevisionEvictions([
        { bodyVersion: revision.bodyVersion, savedAtMs: revision.createdAt.getTime() },
        ...rows.map(row => ({ bodyVersion: row.bodyVersion, savedAtMs: row.createdAt.getTime() })),
    ], count, pinnedBodyVersions);
}

export async function deleteArtifactRevisionsOutsideKeepSetInTx(
    tx: Tx,
    artifactId: string,
    currentBodyVersion: number,
    keepBodyVersions: readonly number[],
): Promise<{ count: number }> {
    const keepSet = new Set(keepBodyVersions);
    if (keepSet.size <= portableQueryMaxChunkSize({ bindingsPerValue: 1, fixedBindings: 3 })) {
        const keptVersions = [...keepSet];
        await tx.artifactRevisionAcceptance.deleteMany({
            where: { artifactId, bodyVersion: { notIn: [...keptVersions, currentBodyVersion] } },
        });
        return await tx.artifactRevision.deleteMany({
            where: { artifactId, ...(keptVersions.length > 0 ? { bodyVersion: { notIn: keptVersions } } : {}) },
        });
    }

    // Only the complement can be deleted in independent chunks.
    const acceptances = await tx.artifactRevisionAcceptance.findMany({
        where: { artifactId, bodyVersion: { not: currentBodyVersion } },
        select: { bodyVersion: true },
    });
    const staleAcceptances = acceptances.map(row => row.bodyVersion).filter(version => !keepSet.has(version));
    for (const chunk of portableQueryChunks({ values: staleAcceptances, bindingsPerValue: 1, fixedBindings: 2 })) {
        await tx.artifactRevisionAcceptance.deleteMany({
            where: { artifactId, bodyVersion: { in: [...chunk] } },
        });
    }

    const existing = await tx.artifactRevision.findMany({
        where: { artifactId },
        select: { bodyVersion: true },
    });
    const staleVersions = existing.map(row => row.bodyVersion).filter(version => !keepSet.has(version));
    let count = 0;
    for (const chunk of portableQueryChunks({ values: staleVersions, bindingsPerValue: 1, fixedBindings: 2 })) {
        const deleted = await tx.artifactRevision.deleteMany({
            where: { artifactId, bodyVersion: { in: [...chunk] } },
        });
        count += deleted.count;
    }
    return { count };
}
