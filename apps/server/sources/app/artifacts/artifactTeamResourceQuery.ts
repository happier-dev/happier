import { getArtifactTeamResourceStoredKindsV1,
    type ArtifactTeamResourceKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { ProjectSourcesFailureV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { resourceTeamShareScopeV1, type ResourceTeamShareScopeV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import type { Prisma } from '@prisma/client';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql, storedDateTimestamp } from '@/storage/storageSql';
import { resourceGrantMembershipSqlPredicate } from '@/app/teams/resourceGrantAccess';
import { EFFECTIVE_TEAM_MEMBERSHIP_WHERE } from '@/app/teams/memberships/effectiveMembership';
import { resolveProjectSourceQueryScopeInTx } from '@/app/projects/sources/projectSourceQuery';
import { artifactAccessSqlPredicate } from './artifactGrantStorageAdapter';
import { artifactFolderKindSqlPredicate } from './artifactFolderKindPolicy';
import { artifactFolderAccessSqlPredicate, artifactFolderDescendantIdsSql } from './artifactSharedFolderStorage';
import { artifactOrdinarySqlPredicate } from './artifactClassification';

type TeamArtifactQuery = Readonly<{
    actorAccountId: string;
    sharedWithTeamId: string;
    authentication?: Parameters<typeof resolveProjectSourceQueryScopeInTx>[1]['authentication'];
    admittedTeamActor?: Parameters<typeof resolveProjectSourceQueryScopeInTx>[1]['admittedTeamActor'];
}>;
type QueryFailure = Readonly<{ ok: false; error: ProjectSourcesFailureV1['error'] }>;

/** Exact Team grant candidates use the existing principal and folder policies. */
function teamArtifactCandidatesSql(input: TeamArtifactQuery) {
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
    const direct = sql`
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
    const scope = artifactAccessSqlPredicate(input.actorAccountId);
    const kind = artifactFolderKindSqlPredicate();
    const folderItems = (principalKind: 'team' | 'group') => sql`SELECT a.${id('id')} AS ${id('artifactId')}, ${principalKind} AS ${id('principalKind')}
        FROM ${id('Artifact')} a WHERE a.${id('sharedFolderId')} IN (${artifactFolderDescendantIdsSql(roots[principalKind])})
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
            AND ${artifactFolderAccessSqlPredicate(input.actorAccountId)}`;
    return sql`${direct} UNION ALL ${folderItems('team')} UNION ALL ${folderItems('group')} UNION ALL ${directItemsAdmittedByFolder}`;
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
    const { sql: runtime, identifier: id } = storageSql();
    const sql = runtime.sql;
    const stored = getArtifactTeamResourceStoredKindsV1();
    const kind = sql`a.${id('kind')}`;
    const inKinds = (kinds: readonly string[]) => sql`${kind} IN (${runtime.join([...kinds])})`;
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
}): Promise<Readonly<{ ok: true; candidates: TeamArtifactSql; bucket?: TeamArtifactSql }> | QueryFailure> {
    const kind = input.teamResourceKind;
    const documents = kind === 'projectDocuments' || kind === 'prompts' ? await sourceContextDocumentIdsSqlInTx(tx, input) : null;
    if (documents && !documents.ok) return documents;
    return {
        ok: true, candidates: teamArtifactCandidatesSql(input),
        ...(kind === undefined ? {} : { bucket: artifactTeamBucketSql(documents?.ids)[kind] }),
    };
}

export type TeamArtifactScope = Extract<Awaited<ReturnType<typeof resolveTeamArtifactScopeInTx>>, { ok: true }>;

/** Review applies metadata, space and triage filters in its Prisma query before it pages. */
export async function resolveTeamArtifactQueryInTx(tx: Tx, input: TeamArtifactQuery & Readonly<{
    teamResourceKind: 'reviews'; selectedArtifactIds?: readonly string[]; fixedBindings: number;
}>): Promise<Readonly<{ ok: true; received: readonly Prisma.ArtifactWhereInput[] }> | QueryFailure> {
    const scope = await resolveTeamArtifactScopeInTx(tx, input);
    if (!scope.ok) return scope;
    const { sql: runtime, identifier: id, mysql } = storageSql();
    const sql = runtime.sql;
    const rows = await tx.$queryRaw<Array<{ artifactId: string }>>(sql`SELECT DISTINCT a.${id('id')} AS ${id('artifactId')}
        FROM ${id('Artifact')} a JOIN (${scope.candidates}) candidates ON candidates.${id('artifactId')} = a.${id('id')}
        WHERE a.${id('deletedAt')} IS NULL AND ${runtime.raw(artifactOrdinarySqlPredicate(mysql))}
            ${scope.bucket === undefined ? runtime.empty : sql`AND ${scope.bucket}`}`);
    const selected = input.selectedArtifactIds === undefined ? null : new Set(input.selectedArtifactIds);
    const artifactIds = rows.flatMap(row => !selected || selected.has(row.artifactId) ? [row.artifactId] : []);
    const chunks = portableQueryChunks({ values: artifactIds, bindingsPerValue: 1, fixedBindings: input.fixedBindings });
    const received = chunks.map(chunk => ({ id: { in: [...chunk] } }));
    return { ok: true, received };
}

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
            ${input.audience === 'received' ? sql`AND a.${id('accountId')} <> ${input.actorAccountId}` : runtime.empty}
            ${input.sharedFolderId === undefined ? runtime.empty : sql`AND a.${id('sharedFolderId')} = ${input.sharedFolderId}`}
            ${cursor ? sql`AND (${updatedAt} < ${cursor.updatedAt} OR (${updatedAt} = ${cursor.updatedAt} AND ${idCol} < ${cursor.id}))` : runtime.empty}
        GROUP BY ${idCol}, ${updatedAt}
        ORDER BY ${updatedAt} DESC, ${idCol} DESC LIMIT ${input.limit}`);
    return rows.map(row => ({ id: row.artifactId, updatedAt: new Date(storedDateTimestamp(row.updatedAt)),
        sharingScope: resourceTeamShareScopeV1({ team: Number(row.team) !== 0, group: Number(row.group) !== 0 }) ?? undefined }));
}

/** Header aggregates retain admitted locked rows and never acquire content keys. */
export async function countTeamSharedArtifactsInTx(tx: Tx, input: TeamArtifactQuery): Promise<
    Readonly<{ ok: true; counts: Readonly<Record<ArtifactTeamResourceKindV1, number>> }> | QueryFailure> {
    const documents = await sourceContextDocumentIdsSqlInTx(tx, input);
    if (!documents.ok) return documents;
    const { sql: runtime, identifier: id, mysql } = storageSql();
    const sql = runtime.sql;
    const buckets = artifactTeamBucketSql(documents.ids);
    type BucketCount = bigint | number | string;
    const [row] = await tx.$queryRaw<Array<Record<ArtifactTeamResourceKindV1, BucketCount>>>(sql`
        SELECT
            COUNT(CASE WHEN ${buckets.projectDocuments} THEN 1 END) AS ${id('projectDocuments')},
            COUNT(CASE WHEN ${buckets.prompts} THEN 1 END) AS ${id('prompts')},
            COUNT(CASE WHEN ${buckets.workflows} THEN 1 END) AS ${id('workflows')},
            COUNT(CASE WHEN ${buckets.reviews} THEN 1 END) AS ${id('reviews')},
            COUNT(CASE WHEN ${buckets.otherArtifacts} THEN 1 END) AS ${id('otherArtifacts')}
        FROM ${id('Artifact')} a
        WHERE a.${id('deletedAt')} IS NULL
            AND ${runtime.raw(artifactOrdinarySqlPredicate(mysql))}
            AND a.${id('id')} IN (SELECT ${id('artifactId')} FROM (${teamArtifactCandidatesSql(input)}) candidates)
    `);
    return {
        ok: true,
        counts: {
            projectDocuments: Number(row?.projectDocuments ?? 0),
            prompts: Number(row?.prompts ?? 0),
            workflows: Number(row?.workflows ?? 0),
            reviews: Number(row?.reviews ?? 0),
            otherArtifacts: Number(row?.otherArtifacts ?? 0),
        },
    };
}
