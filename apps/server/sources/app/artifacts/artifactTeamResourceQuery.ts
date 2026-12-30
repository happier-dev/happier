import { decodeArtifactKindV1, getArtifactTeamResourceStoredKindsV1,
    type ArtifactTeamResourceKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import {
    readIndexedTeamArtifactResourceKindV1,
    type TeamExactArtifactResourceKindV1,
} from '@happier-dev/protocol/teams/teamShareableResourceKindV1';
import type { ProjectSourcesFailureV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { resourceTeamShareScopeV1, type ResourceTeamShareScopeV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import type { Tx } from '@/storage/inTx';
import { storageSql, storedDateTimestamp } from '@/storage/storageSql';
import { resourceGrantMembershipSqlPredicate } from '@/app/teams/resourceGrantAccess';
import { EFFECTIVE_TEAM_MEMBERSHIP_WHERE } from '@/app/teams/memberships/effectiveMembership';
import { resolveProjectSourceQueryScopeInTx } from '@/app/projects/sources/projectSourceQuery';
import { artifactAccessSqlPredicate } from './artifactGrantStorageAdapter';
import { artifactFolderKindSqlPredicate } from './artifactFolderKindPolicy';
import { admitArtifactListFolderInTx, artifactFolderAccessSqlPredicate, artifactFolderDescendantIdsSql,
    type ArtifactSharedFolderPath } from './artifactSharedFolderStorage';
import { artifactOrdinarySqlPredicate } from './artifactClassification';

type TeamArtifactQuery = Readonly<{
    actorAccountId: string;
    sharedWithTeamId: string;
    authentication?: Parameters<typeof resolveProjectSourceQueryScopeInTx>[1]['authentication'];
    admittedTeamActor?: Parameters<typeof resolveProjectSourceQueryScopeInTx>[1]['admittedTeamActor'];
}>;
type QueryFailure = Readonly<{ ok: false; error: ProjectSourcesFailureV1['error'] }>;

/** Exact Team grant candidates use the existing principal and folder policies. */
function teamArtifactCandidatesSql(input: TeamArtifactQuery, admittedFolder?: ArtifactSharedFolderPath) {
    const { sql: runtime, identifier: id, mysql, dialect } = storageSql();
    const sql = runtime.sql;
    const col = (alias: string, name: string) => sql`${id(alias)}.${id(name)}`;
    const activeAccount = dialect === 'postgres'
        ? sql`CAST(${EFFECTIVE_TEAM_MEMBERSHIP_WHERE.account.status} AS ${id('AccountStatus')})`
        : sql`${EFFECTIVE_TEAM_MEMBERSHIP_WHERE.account.status}`;
    const teamMemberMatches = resourceGrantMembershipSqlPredicate({
        actorAccountId: input.actorAccountId,
        membershipAlias: 'm', accountAlias: 'c', teamAlias: 't', principal: 'team',
    });
    const memberMatches = resourceGrantMembershipSqlPredicate({
        actorAccountId: input.actorAccountId,
        membershipAlias: 'm', accountAlias: 'c', teamAlias: 't', principal: 'member',
    });
    const directOwnerOrAccount = sql`(${col('a', 'accountId')} = ${input.actorAccountId} OR EXISTS (
        SELECT 1 FROM ${id('ArtifactGrant')} ag
        JOIN ${id('Account')} c ON ${col('c', 'id')} = ${col('ag', 'accountId')}
        WHERE ${col('ag', 'artifactId')} = ${col('a', 'id')}
            AND ${col('ag', 'principalKind')} = 'account'
            AND ${col('ag', 'accountId')} = ${input.actorAccountId}
            AND ${col('c', 'status')} = ${activeAccount}
    ))`;
    // SQLite drives the owner/direct-reader group arm by the requested Team groups.
    // SQLite can scan all Artifact rows after ANALYZE when the owner arm has no rows.
    const nativeOwnerIndex = dialect === 'sqlite'
        ? sql`INDEXED BY ${id('Artifact_ownerTeamId_kind_updatedAt_id_idx')}`
        : runtime.empty;
    const direct = sql`
        SELECT ${col('a', 'id')} AS ${id('artifactId')}, 'team' AS ${id('principalKind')}
        FROM ${id('Artifact')} a ${nativeOwnerIndex}
        JOIN ${id('TeamMembership')} m ON ${col('m', 'teamId')} = ${col('a', 'ownerTeamId')}
        JOIN ${id('Account')} c ON ${col('c', 'id')} = ${col('m', 'accountId')}
        JOIN ${id('Team')} t ON ${col('t', 'id')} = ${col('m', 'teamId')}
        WHERE ${col('a', 'ownerTeamId')} = ${input.sharedWithTeamId}
            AND ${col('a', 'deletedAt')} IS NULL
            AND ${runtime.raw(artifactOrdinarySqlPredicate(mysql))}
            AND ${teamMemberMatches}
        UNION ALL
        SELECT ${col('g', 'artifactId')} AS ${id('artifactId')}, ${col('g', 'principalKind')} AS ${id('principalKind')}
        FROM ${id('ArtifactGrant')} g
        JOIN ${id('TeamMembership')} m ON ${col('m', 'teamId')} = ${col('g', 'teamId')}
        JOIN ${id('Account')} c ON ${col('c', 'id')} = ${col('m', 'accountId')}
        JOIN ${id('Team')} t ON ${col('t', 'id')} = ${col('m', 'teamId')}
        WHERE ${col('g', 'principalKind')} = 'team'
            AND ${col('g', 'teamId')} = ${input.sharedWithTeamId}
            AND ${teamMemberMatches}
        UNION ALL
        SELECT ${col('g', 'artifactId')} AS ${id('artifactId')}, ${col('g', 'principalKind')} AS ${id('principalKind')}
        FROM ${id('ArtifactGrant')} g
        JOIN ${id('TeamGroup')} r ON ${col('r', 'id')} = ${col('g', 'teamGroupId')}
        JOIN ${id('TeamGroupMembership')} gm ON ${col('gm', 'teamGroupId')} = ${col('r', 'id')}
            AND ${col('gm', 'teamId')} = ${col('r', 'teamId')}
        JOIN ${id('TeamMembership')} m ON ${col('m', 'id')} = ${col('gm', 'teamMembershipId')}
            AND ${col('m', 'teamId')} = ${col('gm', 'teamId')}
        JOIN ${id('Account')} c ON ${col('c', 'id')} = ${col('m', 'accountId')}
        JOIN ${id('Team')} t ON ${col('t', 'id')} = ${col('m', 'teamId')}
        WHERE ${col('g', 'principalKind')} = 'group'
            AND ${col('r', 'teamId')} = ${input.sharedWithTeamId}
            AND ${col('r', 'archivedAt')} IS NULL
            AND ${memberMatches}
        UNION ALL
        SELECT ${col('g', 'artifactId')} AS ${id('artifactId')}, ${col('g', 'principalKind')} AS ${id('principalKind')}
        FROM ${id('ArtifactGrant')} g
        JOIN ${id('Artifact')} a ON ${col('a', 'id')} = ${col('g', 'artifactId')}
        WHERE ${col('g', 'teamId')} = ${input.sharedWithTeamId}
            AND ${directOwnerOrAccount}
        UNION ALL
        SELECT ${col('g', 'artifactId')} AS ${id('artifactId')}, ${col('g', 'principalKind')} AS ${id('principalKind')}
        FROM ${id('TeamGroup')} r
        CROSS JOIN ${id('ArtifactGrant')} g
        CROSS JOIN ${id('Artifact')} a
        WHERE ${col('r', 'teamId')} = ${input.sharedWithTeamId}
            AND ${col('g', 'teamGroupId')} = ${col('r', 'id')}
            AND ${col('a', 'id')} = ${col('g', 'artifactId')}
            AND ${directOwnerOrAccount}
    `;
    const folderGrants = id('ArtifactSharedFolderGrant');
    const folderIdCol = id('folderId');
    const teamIdCol = id('teamId');
    const groupIdCol = id('teamGroupId');
    const roots = {
        team: sql`SELECT g.${folderIdCol} FROM ${folderGrants} g JOIN ${id('Team')} t
            ON g.${teamIdCol} = t.${id('id')} WHERE t.${id('id')} = ${input.sharedWithTeamId} AND t.${id('archivedAt')} IS NULL`,
        group: sql`SELECT g.${folderIdCol} FROM ${folderGrants} g JOIN ${id('TeamGroup')} sg ON g.${groupIdCol} = sg.${id('id')}
            JOIN ${id('Team')} t ON sg.${teamIdCol} = t.${id('id')} WHERE t.${id('id')} = ${input.sharedWithTeamId}
                AND sg.${id('archivedAt')} IS NULL AND t.${id('archivedAt')} IS NULL`,
    };
    const scope = artifactAccessSqlPredicate(input.actorAccountId, admittedFolder);
    const kind = artifactFolderKindSqlPredicate();
    const folderCandidates = (principalKind: 'team' | 'group') => sql`
        SELECT descendants.${id('id')}, ${principalKind} AS ${id('principalKind')}
        FROM (${artifactFolderDescendantIdsSql(roots[principalKind])}) descendants`;
    // Apply the shared access and kind predicates once to keep their bindings portable.
    const folderItems = sql`
        SELECT a.${id('id')} AS ${id('artifactId')}, folders.${id('principalKind')}
        FROM (${folderCandidates('team')} UNION ALL ${folderCandidates('group')}) folders
        CROSS JOIN ${id('Artifact')} a
        WHERE a.${id('sharedFolderId')} = folders.${id('id')}
            AND a.${id('deletedAt')} IS NULL AND ${runtime.raw(artifactOrdinarySqlPredicate(mysql))}
            AND ${kind} AND ${scope}`;
    // Index-seeking Team and Group grant arms share one recursive folder predicate without LEFT JOIN + OR.
    const directItemsAdmittedByFolder = sql`
        SELECT g.${id('artifactId')}, g.${id('principalKind')}
        FROM (
            SELECT dg.${id('artifactId')} AS ${id('artifactId')}, dg.${id('principalKind')} AS ${id('principalKind')}
            FROM ${id('ArtifactGrant')} dg
            WHERE dg.${teamIdCol} = ${input.sharedWithTeamId}
            UNION ALL
            SELECT dg.${id('artifactId')} AS ${id('artifactId')}, dg.${id('principalKind')} AS ${id('principalKind')}
            FROM ${id('ArtifactGrant')} dg
            WHERE dg.${groupIdCol} IN (
                SELECT sg.${id('id')} FROM ${id('TeamGroup')} sg WHERE sg.${teamIdCol} = ${input.sharedWithTeamId}
            )
        ) g
        JOIN ${id('Artifact')} a ON a.${id('id')} = g.${id('artifactId')}
        WHERE a.${id('deletedAt')} IS NULL AND ${runtime.raw(artifactOrdinarySqlPredicate(mysql))}
            AND ${artifactFolderAccessSqlPredicate(input.actorAccountId, admittedFolder)}`;
    return sql`${direct} UNION ALL ${folderItems} UNION ALL ${directItemsAdmittedByFolder}`;
}

/** Expand only admitted Source attachment metadata; no Source or Artifact body is opened. */
async function sourceContextDocumentIdsSqlInTx(tx: Tx, input: TeamArtifactQuery) {
    const scope = await resolveProjectSourceQueryScopeInTx(tx, input);
    if (!scope.ok) return scope;
    const { sql: runtime, dialect } = storageSql();
    const sql = runtime.sql;
    const ids = dialect === 'mysql'
        ? sql`SELECT JSON_UNQUOTE(JSON_EXTRACT(attachment.value, '$.entry.ref.artifactId')) COLLATE utf8mb4_unicode_ci AS artifact_id
            FROM \`ProjectSource\` s CROSS JOIN JSON_TABLE(s.\`attachments\`, '$[*]' COLUMNS (value JSON PATH '$')) attachment
            WHERE ${scope.where} AND JSON_UNQUOTE(JSON_EXTRACT(attachment.value, '$.purpose')) = 'context'
                AND JSON_UNQUOTE(JSON_EXTRACT(attachment.value, '$.entry.ref.kind')) = 'doc'`
        : dialect === 'sqlite'
            ? sql`SELECT json_extract(attachment.value, '$.entry.ref.artifactId') AS artifact_id
                FROM "ProjectSource" s CROSS JOIN json_each(s."attachments") attachment
                WHERE ${scope.where} AND json_extract(attachment.value, '$.purpose') = 'context'
                    AND json_extract(attachment.value, '$.entry.ref.kind') = 'doc'`
            : sql`SELECT attachment.value->'entry'->'ref'->>'artifactId' AS artifact_id
                FROM "ProjectSource" s CROSS JOIN LATERAL jsonb_array_elements(s."attachments"::jsonb) attachment(value)
                WHERE ${scope.where} AND attachment.value->>'purpose' = 'context'
                    AND attachment.value->'entry'->'ref'->>'kind' = 'doc'`;
    return { ok: true as const, ids };
}

type TeamArtifactSql = ReturnType<typeof teamArtifactCandidatesSql>;

function artifactTeamBucketSql(documentIds?: TeamArtifactSql): Readonly<Record<ArtifactTeamResourceKindV1, TeamArtifactSql>> {
    const { sql: runtime, identifier: id, mysql } = storageSql();
    const sql = runtime.sql;
    const stored = getArtifactTeamResourceStoredKindsV1();
    const kind = sql`a.${id('kind')}`;
    const exact = mysql ? sql`CAST(${kind} AS BINARY)` : kind;
    const literal = (value: string) => mysql ? sql`CAST(${value} AS BINARY)` : sql`${value}`;
    const inKinds = (kinds: readonly string[]) => sql`${exact} IN (${runtime.join(kinds.map(literal))})`;
    const projectDocuments = documentIds
        ? sql`(${inKinds(stored.projectDocument)} AND EXISTS (
            SELECT 1 FROM (${documentIds}) AS source_documents WHERE source_documents.artifact_id = a.${id('id')}
        ))`
        : sql`1 = 0`;
    return {
        projectDocuments,
        prompts: sql`(${inKinds(stored.prompts)} AND NOT (${projectDocuments}))`,
        workflows: inKinds(stored.workflows),
        reviews: inKinds(stored.reviews),
        otherArtifacts: sql`(${kind} IS NULL OR NOT (${inKinds([...stored.prompts, ...stored.workflows, ...stored.reviews])}))`,
    };
}

export async function resolveTeamArtifactScopeInTx(tx: Tx, input: TeamArtifactQuery & {
    teamResourceKind?: ArtifactTeamResourceKindV1;
    sharedFolderId?: string;
}): Promise<Readonly<{ ok: true; candidates: TeamArtifactSql; bucket?: TeamArtifactSql; admittedFolder?: ArtifactSharedFolderPath }> | QueryFailure> {
    const kind = input.teamResourceKind;
    const documents = kind === 'projectDocuments' || kind === 'prompts' ? await sourceContextDocumentIdsSqlInTx(tx, input) : null;
    if (documents && !documents.ok) return documents;
    const admittedFolder = await admitArtifactListFolderInTx(tx, input.actorAccountId, input.sharedFolderId);
    return {
        ok: true, candidates: teamArtifactCandidatesSql(input, admittedFolder), admittedFolder,
        ...(kind === undefined ? {} : { bucket: artifactTeamBucketSql(documents?.ids)[kind] }),
    };
}

export type TeamArtifactScope = Extract<Awaited<ReturnType<typeof resolveTeamArtifactScopeInTx>>, { ok: true }>;

type TeamArtifactPagePosition = Readonly<{ id: string; updatedAt: Date; sharingScope: ResourceTeamShareScopeV1 | undefined }>;

/** Rank admitted headers and combine their principal flags before returning one page of positions. */
export async function readTeamArtifactPagePositionsInTx(tx: Tx, scope: TeamArtifactScope, input: Readonly<{
    actorAccountId: string; limit: number; cursor: Readonly<{ updatedAt: Date; id: string }> | null;
    ownerAccountId?: string; audience?: 'received'; sharedFolderId?: string;
}>): Promise<TeamArtifactPagePosition[]> {
    if (input.ownerAccountId === input.actorAccountId) return [];
    const { sql: runtime, identifier: id, mysql } = storageSql();
    const sql = runtime.sql;
    const cursor = input.cursor;
    const idCol = sql`a.${id('id')}`;
    const updatedAt = sql`a.${id('updatedAt')}`;
    const rows = await tx.$queryRaw<Array<{
        artifactId: string; updatedAt: Date | bigint | number | string; team: number | bigint; group: number | bigint;
    }>>(sql`
        SELECT ${idCol} AS ${id('artifactId')}, ${updatedAt} AS ${id('updatedAt')},
            MAX(CASE WHEN candidates.${id('principalKind')} = 'team' THEN 1 ELSE 0 END) AS ${id('team')},
            MAX(CASE WHEN candidates.${id('principalKind')} = 'group' THEN 1 ELSE 0 END) AS ${id('group')}
        FROM (${scope.candidates}) candidates
        CROSS JOIN ${id('Artifact')} a
        WHERE ${idCol} = candidates.${id('artifactId')}
            AND a.${id('deletedAt')} IS NULL AND ${runtime.raw(artifactOrdinarySqlPredicate(mysql))}
            ${scope.bucket === undefined ? runtime.empty : sql`AND ${scope.bucket}`}
            ${input.ownerAccountId === undefined ? runtime.empty : sql`AND a.${id('accountId')} = ${input.ownerAccountId}`}
            ${input.audience === 'received' ? sql`AND (a.${id('accountId')} IS NULL OR a.${id('accountId')} <> ${input.actorAccountId})` : runtime.empty}
            ${input.sharedFolderId === undefined ? runtime.empty : sql`AND a.${id('sharedFolderId')} = ${input.sharedFolderId}`}
            ${cursor ? sql`AND (${updatedAt} < ${cursor.updatedAt} OR (${updatedAt} = ${cursor.updatedAt} AND ${idCol} < ${cursor.id}))` : runtime.empty}
        GROUP BY ${idCol}, ${updatedAt}
        ORDER BY ${updatedAt} DESC, ${idCol} DESC LIMIT ${input.limit}`);
    return rows.map(row => ({ id: row.artifactId, updatedAt: new Date(storedDateTimestamp(row.updatedAt)),
        sharingScope: resourceTeamShareScopeV1({ team: Number(row.team) !== 0, group: Number(row.group) !== 0 }) ?? undefined }));
}

/** Header aggregates retain admitted locked rows and never acquire content keys. */
export async function countTeamSharedArtifactsInTx(tx: Tx, input: TeamArtifactQuery): Promise<
    Readonly<{ ok: true; counts: Readonly<Record<ArtifactTeamResourceKindV1, number>>;
        exactCounts: Readonly<Partial<Record<TeamExactArtifactResourceKindV1, number>>> }> | QueryFailure> {
    const documents = await sourceContextDocumentIdsSqlInTx(tx, input);
    if (!documents.ok) return documents;
    const { sql: runtime, identifier: id, mysql } = storageSql();
    const sql = runtime.sql;
    const buckets = artifactTeamBucketSql(documents.ids);
    const kind = sql`a.${id('kind')}`;
    // Split case-distinct MySQL groups while projecting the original string for the decoder.
    const exactGroup = mysql ? sql`, CAST(${kind} AS BINARY)` : runtime.empty;
    const rows = await tx.$queryRaw<Array<{ bucket: ArtifactTeamResourceKindV1; storedKind: string | null; count: bigint | number | string }>>(sql`
        SELECT CASE
            WHEN ${buckets.projectDocuments} THEN 'projectDocuments'
            WHEN ${buckets.prompts} THEN 'prompts'
            WHEN ${buckets.workflows} THEN 'workflows'
            WHEN ${buckets.reviews} THEN 'reviews'
            ELSE 'otherArtifacts'
        END AS ${id('bucket')}, ${kind} AS ${id('storedKind')}, COUNT(*) AS ${id('count')}
        FROM ${id('Artifact')} a
        WHERE a.${id('deletedAt')} IS NULL
            AND ${runtime.raw(artifactOrdinarySqlPredicate(mysql))}
            AND a.${id('id')} IN (SELECT ${id('artifactId')} FROM (${teamArtifactCandidatesSql(input)}) candidates)
        GROUP BY 1, 2${exactGroup}
    `);
    const counts = { projectDocuments: 0, prompts: 0, workflows: 0, reviews: 0, otherArtifacts: 0 };
    const exactCounts: Partial<Record<TeamExactArtifactResourceKindV1, number>> = {};
    for (const row of rows) {
        const count = Number(row.count);
        counts[row.bucket] += count;
        const { kindHint } = decodeArtifactKindV1(row.storedKind);
        const exact = readIndexedTeamArtifactResourceKindV1(row.bucket, kindHint);
        if (exact) exactCounts[exact] = (exactCounts[exact] ?? 0) + count;
    }
    return { ok: true, counts, exactCounts };
}
