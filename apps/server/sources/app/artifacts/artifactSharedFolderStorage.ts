import { hasResourceAccessLevelV1, type ResourceContributedAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import { projectResourceGrantRows, resourceGrantReceivedIdsSql, resolveResourceGrantAccessFromFacts, resolveResourceGrantContributedAccessFromFacts, withoutRefusedTeamGrants,
    type ResourceGrantAccessFacts } from '@/app/teams/resourceGrantAccess';
import { resourceGrantCredentialRelationsSelect } from '@/app/teams/resourceGrantRelationsSelect';
import { artifactFolderKindSqlPredicate } from './artifactFolderKindPolicy';

type StorageSql = ReturnType<ReturnType<typeof storageSql>['sql']['sql']>;

function folderFactsSelect(actorAccountId?: string | readonly string[]) {
    return { id: true, accountId: true, parentId: true, name: true, projectKey: true,
        account: { select: { status: true } }, grants: resourceGrantCredentialRelationsSelect(actorAccountId) } as const;
}

async function readFolderRowsInTx(tx: Tx, ids: readonly string[], actorAccountId?: string | readonly string[]) {
    return tx.artifactSharedFolder.findMany({ where: { id: { in: [...ids] } }, select: folderFactsSelect(actorAccountId) });
}

export type ArtifactSharedFolderFactsRow = Awaited<ReturnType<typeof readFolderRowsInTx>>[number];
export type ArtifactSharedFolderPath = readonly [ArtifactSharedFolderFactsRow, ...ArtifactSharedFolderFactsRow[]];

/** Resolve all requested ancestor paths with set queries. Each folder and principal is loaded once. */
export async function readArtifactSharedFolderPathsInTx(tx: Tx, folderIds: readonly string[], actorAccountId?: string | readonly string[]) {
    const { sql, identifier: name } = storageSql();
    const folder = name('ArtifactSharedFolder');
    const id = name('id');
    const parentId = name('parentId');
    const ancestorIds = new Set<string>();
    const requested = [...new Set(folderIds)];
    for (const ids of portableQueryChunks({ values: requested, bindingsPerValue: 1, fixedBindings: 0 })) {
        const rows = await tx.$queryRaw<{ id: string }[]>(sql.sql`
            WITH RECURSIVE ancestors(${id}, ${parentId}) AS (
                SELECT ${id}, ${parentId} FROM ${folder} WHERE ${id} IN (${sql.join([...ids])})
                UNION SELECT p.${id}, p.${parentId} FROM ${folder} p JOIN ancestors c ON c.${parentId} = p.${id}
            ) SELECT ${id} FROM ancestors`);
        for (const row of rows) ancestorIds.add(row.id);
    }
    const byId = new Map<string, ArtifactSharedFolderFactsRow>();
    const actorBindings = typeof actorAccountId === 'string' ? 3 : (actorAccountId?.length ?? 0) * 3;
    for (const ids of portableQueryChunks({ values: [...ancestorIds], bindingsPerValue: 1, fixedBindings: actorBindings })) {
        for (const row of await readFolderRowsInTx(tx, ids, actorAccountId)) byId.set(row.id, row);
    }
    const paths = new Map<string, ArtifactSharedFolderPath>();
    for (const folderId of requested) {
        const first = byId.get(folderId);
        if (!first) continue;
        const seen = new Set([folderId]);
        const path: [ArtifactSharedFolderFactsRow, ...ArtifactSharedFolderFactsRow[]] = [first];
        let parent = first.parentId;
        while (parent !== null) {
            const row = byId.get(parent);
            if (!row || seen.has(parent)) break;
            seen.add(parent);
            path.push(row);
            parent = row.parentId;
        }
        // Every live mutation maintains a complete tree. A malformed retained path supplies no grants.
        if (parent === null) paths.set(folderId, path);
    }
    return paths;
}

export function capFolderInheritance(level: ResourceContributedAccessLevelV1): ResourceContributedAccessLevelV1 {
    return hasResourceAccessLevelV1(level, 'edit') ? 'edit' : level;
}

export const ARTIFACT_FOLDER_OWNER_INHERITED_LEVEL = 'edit' as const;

export function artifactFolderInheritedGrants(path: readonly ArtifactSharedFolderFactsRow[] = []): Pick<ResourceGrantAccessFacts, 'accountGrants' | 'teamGrants' | 'groupGrants'> {
    const withCap = <Grant extends { accessLevel: ResourceContributedAccessLevelV1 }>(grant: Grant) => ({
        ...grant, accessLevel: capFolderInheritance(grant.accessLevel),
    });
    const grants = projectResourceGrantRows(path.flatMap(folder => folder.grants));
    return {
        accountGrants: [...path.map(folder => ({ accountId: folder.accountId, account: folder.account, accessLevel: ARTIFACT_FOLDER_OWNER_INHERITED_LEVEL })),
            ...grants.accountGrants.map(withCap)],
        teamGrants: grants.teamGrants.map(withCap),
        groupGrants: grants.groupGrants.map(withCap),
    };
}

/** The caller's own view of a folder and its parents: a Team that refuses their credential opens none of them. */
export function withoutRefusedFolderGrants(path: ArtifactSharedFolderPath, refused: Pick<ReadonlyMap<string, unknown>, 'has'>): ArtifactSharedFolderPath {
    const open = (folder: ArtifactSharedFolderFactsRow) => ({ ...folder, grants: withoutRefusedTeamGrants(folder.grants, refused) });
    const [folder, ...ancestors] = path;
    return [open(folder), ...ancestors.map(open)];
}

export function artifactSharedFolderGrantFacts(path: ArtifactSharedFolderPath): ResourceGrantAccessFacts {
    const [folder, ...ancestors] = path;
    const own = projectResourceGrantRows(folder.grants);
    const inherited = artifactFolderInheritedGrants(ancestors);
    return { ownerAccountId: folder.accountId, encryptionMode: null,
        accountGrants: [...own.accountGrants, ...inherited.accountGrants], teamGrants: [...own.teamGrants, ...inherited.teamGrants],
        groupGrants: [...own.groupGrants, ...inherited.groupGrants],
    };
}

export function resolveArtifactSharedFolderAccess(path: ArtifactSharedFolderPath, actorAccountId: string) {
    return resolveResourceGrantAccessFromFacts(artifactSharedFolderGrantFacts(path), actorAccountId);
}

/** The existing folder read scope, resolved from the root down without rescanning ancestor grants. */
export function readableArtifactSharedFoldersInPath(path: ArtifactSharedFolderPath, actorAccountId: string): ArtifactSharedFolderFactsRow[] {
    const readable: ArtifactSharedFolderFactsRow[] = [];
    let inheritsAccess = false;
    for (const folder of [...path].reverse()) {
        if (!inheritsAccess) {
            // Every live contribution to this folder also grants at least view on its descendants.
            inheritsAccess = resolveResourceGrantContributedAccessFromFacts(artifactFolderInheritedGrants([folder]), actorAccountId) !== null;
            if (!inheritsAccess && !resolveArtifactSharedFolderAccess([folder], actorAccountId)) continue;
        }
        readable.push(folder);
    }
    return readable.reverse();
}

/** Admit an exact list selector and pass its folder facts to paging and coverage. */
export async function admitArtifactListFolderInTx(tx: Tx, actorAccountId: string, folderId?: string): Promise<ArtifactSharedFolderPath | undefined> {
    if (folderId === undefined) return;
    const path = (await readArtifactSharedFolderPathsInTx(tx, [folderId], actorAccountId)).get(folderId);
    if (!path || !resolveArtifactSharedFolderAccess(path, actorAccountId)) {
        throw Object.assign(new Error('Artifact folder not found'), { code: 'artifact_folder_not_found' });
    }
    return path;
}

/** Parent and content membership indexes drive descendant selection in every inventory. */
export function artifactFolderDescendantIdsSql(roots: StorageSql): StorageSql {
    const { sql, identifier: name } = storageSql();
    const id = name('id');
    return sql.sql`WITH RECURSIVE roots(${id}) AS (${roots}), folders(${id}) AS (
        SELECT ${id} FROM roots
        UNION SELECT child.${id} FROM ${name('ArtifactSharedFolder')} child JOIN folders f ON child.${name('parentId')} = f.${id}
    ) SELECT ${id} FROM folders`;
}

export function readableArtifactFolderIdsSql(actorAccountId: string, minimumAccess?: ResourceContributedAccessLevelV1): StorageSql {
    const { sql, identifier: name } = storageSql();
    const received = resourceGrantReceivedIdsSql({ actorAccountId, resourceTablePrefix: 'ArtifactSharedFolder', resourceIdColumn: 'folderId', minimumAccess });
    return artifactFolderDescendantIdsSql(sql.sql`
        SELECT ${name('id')} FROM ${name('ArtifactSharedFolder')} WHERE ${name('accountId')} = ${actorAccountId}
        UNION ALL ${received}`);
}

export async function readReadableArtifactFolderIdsInTx(tx: Tx, actorAccountId: string): Promise<string[]> {
    return (await tx.$queryRaw<{ id: string }[]>(readableArtifactFolderIdsSql(actorAccountId))).map(row => row.id);
}

export function artifactFolderAccessSqlPredicate(actorAccountId: string, admittedPath?: ArtifactSharedFolderPath, minimumAccess?: ResourceContributedAccessLevelV1): StorageSql {
    const { sql, identifier: name } = storageSql();
    const folder = sql.sql`a.${name('sharedFolderId')}`;
    const inScope = admittedPath ? sql.sql`${folder} = ${admittedPath[0].id}`
        : sql.sql`${folder} IN (${readableArtifactFolderIdsSql(actorAccountId, minimumAccess)})`;
    return sql.sql`(${inScope} AND ${artifactFolderKindSqlPredicate()})`;
}
