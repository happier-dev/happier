import type { Prisma } from '@prisma/client';
import { getArtifactTeamResourceStoredKindsV1,
    type ArtifactTeamResourceKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { ProjectSourcesFailureV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { resourceTeamShareScopeV1, type ResourceTeamShareScopeV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import type { Tx } from '@/storage/inTx';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { storageSql } from '@/storage/storageSql';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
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

function sqlIdentifier(provider: string, name: string) {
    return prismaRuntime.raw(provider === 'mysql' ? `\`${name.replaceAll('`', '``')}\`` : `"${name.replaceAll('"', '""')}"`);
}

function sqlStringIdSubquery(provider: string, ids: readonly string[]) {
    const sql = prismaRuntime.sql;
    const encoded = JSON.stringify(ids);
    if (provider === 'sqlite') return sql`SELECT value FROM json_each(${encoded})`;
    if (provider === 'mysql') {
        return sql`SELECT items.id COLLATE utf8mb4_unicode_ci FROM JSON_TABLE(${encoded}, '$[*]' COLUMNS (id VARCHAR(191) PATH '$')) items`;
    }
    return sql`SELECT jsonb_array_elements_text(${encoded}::jsonb)`;
}

/** Exact Team grant candidates use the existing principal policy in one index-backed UNION query. */
async function teamArtifactCandidatesInTx(tx: Tx, input: TeamArtifactQuery) {
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    const sql = prismaRuntime.sql;
    const id = (name: string) => sqlIdentifier(provider, name);
    const col = (alias: string, name: string) => sql`${id(alias)}.${id(name)}`;
    const activeAccount = provider === 'postgres' || provider === 'pglite'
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
    const rows = await tx.$queryRaw<Array<{ artifactId: string; principalKind: string }>>(sql`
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
        FROM ${id('ArtifactGrant')} g
        JOIN ${id('TeamGroup')} r ON ${col('r', 'id')} = ${col('g', 'teamGroupId')}
        JOIN ${id('Artifact')} a ON ${col('a', 'id')} = ${col('g', 'artifactId')}
        WHERE ${col('r', 'teamId')} = ${input.sharedWithTeamId}
            AND ${directOwnerOrAccount}
    `);
    const { sql: ssql, identifier: sname, mysql } = storageSql();
    const folderGrants = sname('ArtifactSharedFolderGrant');
    const folderIdCol = sname('folderId');
    const teamIdCol = sname('teamId');
    const groupIdCol = sname('teamGroupId');
    const roots = {
        team: ssql.sql`SELECT g.${folderIdCol} FROM ${folderGrants} g JOIN ${sname('Team')} t
            ON g.${teamIdCol} = t.${sname('id')} WHERE t.${sname('id')} = ${input.sharedWithTeamId} AND t.${sname('archivedAt')} IS NULL`,
        group: ssql.sql`SELECT g.${folderIdCol} FROM ${folderGrants} g JOIN ${sname('TeamGroup')} sg ON g.${groupIdCol} = sg.${sname('id')}
            JOIN ${sname('Team')} t ON sg.${teamIdCol} = t.${sname('id')} WHERE t.${sname('id')} = ${input.sharedWithTeamId}
                AND sg.${sname('archivedAt')} IS NULL AND t.${sname('archivedAt')} IS NULL`,
    };
    const scope = artifactAccessSqlPredicate(input.actorAccountId);
    const kind = artifactFolderKindSqlPredicate();
    const folderItems = (principalKind: 'team' | 'group') => tx.$queryRaw<{
        artifactId: string; principalKind: 'team' | 'group';
    }[]>(ssql.sql`SELECT a.${sname('id')} AS ${sname('artifactId')}, ${principalKind} AS ${sname('principalKind')}
        FROM ${sname('Artifact')} a WHERE a.${sname('sharedFolderId')} IN (${artifactFolderDescendantIdsSql(roots[principalKind])})
            AND a.${sname('deletedAt')} IS NULL AND ${ssql.raw(artifactOrdinarySqlPredicate(mysql))}
            AND ${kind} AND ${scope}`);
    const directItemsAdmittedByFolder = tx.$queryRaw<{ artifactId: string; principalKind: string }[]>(ssql.sql`
        SELECT g.${sname('artifactId')}, g.${sname('principalKind')}
        FROM ${sname('ArtifactGrant')} g JOIN ${sname('Artifact')} a ON a.${sname('id')} = g.${sname('artifactId')}
            LEFT JOIN ${sname('TeamGroup')} sg ON sg.${sname('id')} = g.${groupIdCol}
        WHERE (g.${teamIdCol} = ${input.sharedWithTeamId} OR sg.${teamIdCol} = ${input.sharedWithTeamId})
            AND a.${sname('deletedAt')} IS NULL AND ${ssql.raw(artifactOrdinarySqlPredicate(mysql))}
            AND ${artifactFolderAccessSqlPredicate(input.actorAccountId)}`);
    const [folderTeamRows, folderGroupRows, directFolderRows] = await Promise.all([
        folderItems('team'),
        folderItems('group'),
        directItemsAdmittedByFolder,
    ]);
    const flags = new Map<string, { team: boolean; group: boolean }>();
    for (const row of [...folderTeamRows, ...folderGroupRows, ...directFolderRows, ...rows]) {
        const scope = flags.get(row.artifactId) ?? { team: false, group: false };
        if (row.principalKind === 'team') scope.team = true;
        if (row.principalKind === 'group') scope.group = true;
        flags.set(row.artifactId, scope);
    }
    const sharingScopes = new Map<string, ResourceTeamShareScopeV1>();
    for (const [artifactId, flagsForArtifact] of flags) {
        const scope = resourceTeamShareScopeV1(flagsForArtifact);
        if (scope) sharingScopes.set(artifactId, scope);
    }
    const candidateIds = [...flags.keys()];
    return { candidateIds, sharingScopes };
}

/** Expand only admitted Source attachment metadata; no Source or Artifact body is opened. */
async function sourceContextDocumentIdsInTx(tx: Tx, input: TeamArtifactQuery): Promise<
    Readonly<{ ok: true; ids: readonly string[] }> | QueryFailure> {
    const scope = await resolveProjectSourceQueryScopeInTx(tx, input);
    if (!scope.ok) return scope;
    const sql = prismaRuntime.sql;
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    const rows = provider === 'mysql'
        ? await tx.$queryRaw<Array<{ artifactId: string }>>(sql`
            SELECT DISTINCT JSON_UNQUOTE(JSON_EXTRACT(attachment.value, '$.entry.ref.artifactId')) AS artifactId
            FROM \`ProjectSource\` s CROSS JOIN JSON_TABLE(s.\`attachments\`, '$[*]' COLUMNS (value JSON PATH '$')) attachment
            WHERE ${scope.where} AND JSON_UNQUOTE(JSON_EXTRACT(attachment.value, '$.purpose')) = 'context'
                AND JSON_UNQUOTE(JSON_EXTRACT(attachment.value, '$.entry.ref.kind')) = 'doc'`)
        : provider === 'sqlite'
            ? await tx.$queryRaw<Array<{ artifactId: string }>>(sql`
                SELECT DISTINCT json_extract(attachment.value, '$.entry.ref.artifactId') AS "artifactId"
                FROM "ProjectSource" s CROSS JOIN json_each(s."attachments") attachment
                WHERE ${scope.where} AND json_extract(attachment.value, '$.purpose') = 'context'
                    AND json_extract(attachment.value, '$.entry.ref.kind') = 'doc'`)
            : await tx.$queryRaw<Array<{ artifactId: string }>>(sql`
                SELECT DISTINCT attachment.value->'entry'->'ref'->>'artifactId' AS "artifactId"
                FROM "ProjectSource" s CROSS JOIN LATERAL jsonb_array_elements(s."attachments"::jsonb) attachment(value)
                WHERE ${scope.where} AND attachment.value->>'purpose' = 'context'
                    AND attachment.value->'entry'->'ref'->>'kind' = 'doc'`);
    return { ok: true, ids: rows.map(row => row.artifactId) };
}

function artifactTeamBucketWhere(kind: ArtifactTeamResourceKindV1, documentIds: readonly string[]): Prisma.ArtifactWhereInput {
    const stored = getArtifactTeamResourceStoredKindsV1();
    switch (kind) {
        case 'projectDocuments': return { kind: { in: [...stored.projectDocument] }, id: { in: [...documentIds] } };
        case 'prompts': return { kind: { in: [...stored.prompts] }, NOT: { AND: [
            { kind: { in: [...stored.projectDocument] } }, { id: { in: [...documentIds] } },
        ] } };
        case 'workflows': return { kind: { in: [...stored.workflows] } };
        case 'reviews': return { kind: { in: [...stored.reviews] } };
        case 'otherArtifacts': return { OR: [{ kind: null }, { kind: { notIn: [...stored.prompts, ...stored.workflows, ...stored.reviews] } }] };
    }
}

/** Each admitted Artifact belongs to one query arm, so filtered counts can sum the arms. */
export async function resolveTeamArtifactQueryInTx(tx: Tx, input: TeamArtifactQuery & Readonly<{
    teamResourceKind?: ArtifactTeamResourceKindV1; selectedArtifactIds?: readonly string[];
    fixedBindings: number; additionalBindingLists?: number;
}>): Promise<Readonly<{ ok: true; received: readonly Prisma.ArtifactWhereInput[]; disjointReceivedBindings: number;
    sharingScopes: ReadonlyMap<string, ResourceTeamShareScopeV1> }> | QueryFailure> {
    const candidates = await teamArtifactCandidatesInTx(tx, input);
    const bucket = input.teamResourceKind;
    const needsDocuments = bucket === 'projectDocuments' || bucket === 'prompts';
    const documents = needsDocuments ? await sourceContextDocumentIdsInTx(tx, input) : { ok: true as const, ids: [] };
    if (!documents.ok) return documents;
    const stored = getArtifactTeamResourceStoredKindsV1();
    const bucketBindings = bucket === 'projectDocuments' ? stored.projectDocument.length
        : bucket === 'prompts' ? stored.prompts.length + stored.projectDocument.length
            : bucket === 'workflows' ? stored.workflows.length
                : bucket === 'reviews' ? stored.reviews.length
                    : bucket === 'otherArtifacts' ? stored.prompts.length + stored.workflows.length + stored.reviews.length : 0;
    const selectedIds = input.selectedArtifactIds === undefined ? null : new Set(input.selectedArtifactIds);
    const ids = selectedIds === null ? candidates.candidateIds : candidates.candidateIds.filter(id => selectedIds.has(id));
    const documentIds = new Set(documents.ids);
    const bindingsPerId = documentIds.size === 0 ? 1 : 2;
    const received: Prisma.ArtifactWhereInput[] = [];
    let disjointReceivedBindings = 0;
    for (const chunk of portableQueryChunks({ values: ids,
        bindingsPerValue: bindingsPerId * (1 + (input.additionalBindingLists ?? 0)),
        fixedBindings: input.fixedBindings + bucketBindings })) {
        const documentChunk = needsDocuments ? chunk.filter(id => documentIds.has(id)) : [];
        const candidate: Prisma.ArtifactWhereInput = { id: { in: [...chunk] } };
        received.push(bucket === undefined ? candidate : { AND: [candidate, artifactTeamBucketWhere(bucket, documentChunk)] });
        disjointReceivedBindings = Math.max(disjointReceivedBindings, bucketBindings + chunk.length + documentChunk.length);
    }
    return { ok: true, received, disjointReceivedBindings, sharingScopes: candidates.sharingScopes };
}

/** Header aggregates retain admitted locked rows and never acquire content keys. */
export async function countTeamSharedArtifactsInTx(tx: Tx, input: TeamArtifactQuery): Promise<
    Readonly<{ ok: true; counts: Readonly<Record<ArtifactTeamResourceKindV1, number>> }> | QueryFailure> {
    const candidates = await teamArtifactCandidatesInTx(tx, input);
    const documents = await sourceContextDocumentIdsInTx(tx, input);
    if (!documents.ok) return documents;
    if (candidates.candidateIds.length === 0) {
        return { ok: true, counts: { projectDocuments: 0, prompts: 0, workflows: 0, reviews: 0, otherArtifacts: 0 } };
    }
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    const mysql = provider === 'mysql';
    const sql = prismaRuntime.sql;
    const id = (name: string) => sqlIdentifier(provider, name);
    const stored = getArtifactTeamResourceStoredKindsV1();
    const kindCol = sql`a.${id('kind')}`;
    const idCol = sql`a.${id('id')}`;
    const projectDocumentKinds = sql`${kindCol} IN (${prismaRuntime.join([...stored.projectDocument])})`;
    const isProjectDocument = documents.ids.length > 0
        ? sql`(${projectDocumentKinds} AND ${idCol} IN (${sqlStringIdSubquery(provider, documents.ids)}))`
        : sql`1 = 0`;
    const isPrompt = sql`(${kindCol} IN (${prismaRuntime.join([...stored.prompts])}) AND NOT (${isProjectDocument}))`;
    const isWorkflow = sql`${kindCol} IN (${prismaRuntime.join([...stored.workflows])})`;
    const isReview = sql`${kindCol} IN (${prismaRuntime.join([...stored.reviews])})`;
    const isOther = sql`(${kindCol} IS NULL OR ${kindCol} NOT IN (${prismaRuntime.join([...stored.prompts, ...stored.workflows, ...stored.reviews])}))`;
    type BucketCount = bigint | number | string;
    const [row] = await tx.$queryRaw<Array<Record<ArtifactTeamResourceKindV1, BucketCount>>>(sql`
        SELECT
            COUNT(CASE WHEN ${isProjectDocument} THEN 1 END) AS ${id('projectDocuments')},
            COUNT(CASE WHEN ${isPrompt} THEN 1 END) AS ${id('prompts')},
            COUNT(CASE WHEN ${isWorkflow} THEN 1 END) AS ${id('workflows')},
            COUNT(CASE WHEN ${isReview} THEN 1 END) AS ${id('reviews')},
            COUNT(CASE WHEN ${isOther} THEN 1 END) AS ${id('otherArtifacts')}
        FROM ${id('Artifact')} a
        WHERE a.${id('deletedAt')} IS NULL
            AND ${prismaRuntime.raw(artifactOrdinarySqlPredicate(mysql))}
            AND ${idCol} IN (${sqlStringIdSubquery(provider, candidates.candidateIds)})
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
