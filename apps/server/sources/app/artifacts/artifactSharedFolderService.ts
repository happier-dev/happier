import type { ArtifactSharedFolderCreateInputV1, ArtifactSharedFolderFailureV1, ArtifactSharedFolderGrantsV1, ArtifactSharedFolderKeyPreparationV1, ArtifactSharedFolderListQueryV1, ArtifactSharedFolderListResponseV1, ArtifactSharedFolderPersonV1, ArtifactSharedFolderPlacementV1, ArtifactSharedFolderV1 } from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, decodeArtifactKindV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { withdrawBoundApiTokenGrantsForProfilesInTx } from '@/app/auth/apiTokenProfileBindings';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { getArtifactGrantInspectionPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { editItemShareV1, editSharedFolderV1, emptyItemSharesV1, itemShareAudienceOfV1, type ItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { hasResourceAccessLevelV1, type ResourceContributedAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { ACCOUNT_DISPLAY_PROFILE_SELECT, resolveAccountDisplayLabelV1 } from '@/app/account/profile/accountDisplayProfile';
import { publishWorkflowActionIndexChangesBatchInTx } from '@/app/automations/automationActionIndex';
import { markAccountProjectionChanges, type AccountChangePublication } from '@/app/changes/markAccountChanged';
import { mayAdmitReviewExternalGrantsInTx } from '@/app/reviews/reviewCreationPolicy';
import { readRefusedTeamCredentialsInTx, teamOperationAuthenticationFromSessionAccess, type SessionAccessAuthentication, type TeamCredentialRefusal } from '@/app/session/access/sessionAccessAuthentication';
import { notifyHumanPresenceAccessChanged } from '@/app/session/humanPresence/sessionHumanPresenceAccessChanges';
import { projectTeamGroupNameForRecipient } from '@/app/teams/groups/privateLabels';
import { isResourceAccessLevelIncrease, mayManageResourceGrants, projectResourceGrantRows, resourceGrantCallerTeams,
    resolveResourceGrantAudienceFromFacts, resolveResourceGrantAudienceLevelsFromFacts, validateResourceGrantPrincipalInTx,
    type ResourceGrantAccess, type ResourceGrantAccessFacts } from '@/app/teams/resourceGrantAccess';
import { afterTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import { acquireArtifactPublicationLocksInTx, mayInspectArtifactAudience, type ArtifactAccess } from './artifactAccessService';
import { artifactOrdinarySqlPredicate, artifactVisibleWhere } from './artifactClassification';
import { artifactKindAllowsFolderInheritance } from './artifactFolderKindPolicy';
import { artifactAccessFactsSelect, artifactAccessSqlPredicate, artifactFactsAllowForeignWrites, artifactGrantFacts, qualifyArtifactTeamOwnerRowsInTx, resolveArtifactAccessFromFacts, resolveArtifactInheritedAudienceAccessFromFacts, resolveArtifactOwnerFromFacts, withArtifactAccessFactsInTx, type ArtifactAccessFacts } from './artifactGrantStorageAdapter';
import { ARTIFACT_FOLDER_OWNER_INHERITED_LEVEL, artifactFolderDescendantIdsSql, artifactFolderInheritedGrants, artifactSharedFolderGrantFacts, capFolderInheritance, readableArtifactSharedFoldersInPath,
    readArtifactSharedFolderPathsInTx, readReadableArtifactFolderIdsInTx, resolveArtifactSharedFolderAccess, withoutRefusedFolderGrants,
    type ArtifactSharedFolderPath } from './artifactSharedFolderStorage';

type FolderResult<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: ArtifactSharedFolderFailureV1['error'] }>;
type FolderActor = Readonly<{ actorAccountId: string; authentication?: SessionAccessAuthentication }>;
type KeyPreparation = ArtifactSharedFolderKeyPreparationV1;
/** Folder changes also decide whether a profile is open to someone else's writes, so they carry who has written it. */
type FolderItemFacts = ArtifactAccessFacts & Readonly<{ accountId: string; writtenByOthers: boolean }>;

/** The caller's Teams on these folders that refuse their credential. Work without a request has none to refuse. */
async function readRefusedFolderTeamsInTx(tx: Tx, { actorAccountId, authentication }: FolderActor, paths: Iterable<ArtifactSharedFolderPath>,
): Promise<ReadonlyMap<string, TeamCredentialRefusal>> {
    return authentication ? readRefusedTeamCredentialsInTx(tx, { accountId: actorAccountId, authentication,
        teams: resourceGrantCallerTeams([...paths].flatMap(path => path.flatMap(folder => folder.grants)), actorAccountId) }) : new Map();
}

/** One folder with its parents, as the caller's credential opens it. */
async function readCallerFolderPathInTx(tx: Tx, input: FolderActor, folderId: string): Promise<ArtifactSharedFolderPath | undefined> {
    const path = (await readArtifactSharedFolderPathsInTx(tx, [folderId], input.actorAccountId)).get(folderId);
    return path && withoutRefusedFolderGrants(path, await readRefusedFolderTeamsInTx(tx, input, [path]));
}

function projectFolder(path: ArtifactSharedFolderPath, access: ResourceGrantAccess, actorAccountId: string): ArtifactSharedFolderV1 {
    const [folder, parent, ...ancestors] = path;
    const parentPath = parent ? [parent, ...ancestors] as const : null;
    return { id: folder.id, name: folder.name, ownerAccountId: folder.accountId, access: access.level,
        projectKey: folder.accountId === actorAccountId ? folder.projectKey : null,
        parentId: parent && parentPath && resolveArtifactSharedFolderAccess(parentPath, actorAccountId) ? parent.id : null };
}

export async function listArtifactSharedFoldersInTx(tx: Tx, input: FolderActor & ArtifactSharedFolderListQueryV1): Promise<ArtifactSharedFolderListResponseV1> {
    const { actorAccountId, projectKey, includeSummary } = input;
    const ids = await readReadableArtifactFolderIdsInTx(tx, actorAccountId);
    const paths = await readArtifactSharedFolderPathsInTx(tx, ids, actorAccountId);
    const refused = await readRefusedFolderTeamsInTx(tx, input, paths.values());
    const admitted = new Map<string, ArtifactSharedFolderV1>();
    const folders: ArtifactSharedFolderV1[] = [];
    for (const storedPath of paths.values()) {
        const path = withoutRefusedFolderGrants(storedPath, refused);
        const inProject = projectKey === undefined || path.some(folder => folder.accountId === actorAccountId && folder.projectKey === projectKey);
        if (!inProject && !includeSummary) continue;
        const access = resolveArtifactSharedFolderAccess(path, actorAccountId);
        if (!access) continue;
        const projection = projectFolder(path, access, actorAccountId);
        admitted.set(projection.id, projection);
        if (inProject) folders.push(projection);
    }
    folders.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    if (!includeSummary || folders.length === 0) return { folders };
    const ancestorIds = new Set<string>();
    const lineages = folders.map(folder => {
        const lineage = [];
        let current: ArtifactSharedFolderV1 | undefined = folder;
        while (current) {
            lineage.push(current.id);
            ancestorIds.add(current.id);
            current = current.parentId === null ? undefined : admitted.get(current.parentId);
        }
        return lineage;
    });
    const counts = await readFolderItemCountsInTx(tx, folders.map(folder => folder.id), actorAccountId);
    const grants = await readAdmittedFolderGrantsByIdInTx(tx, [...ancestorIds], actorAccountId);
    return { folders: folders.map((folder, index) => {
        const audience = new Map<string, Pick<ArtifactSharedFolderGrantsV1['grants'][number], 'principal' | 'display' | 'groupName'>>();
        for (const id of lineages[index]!) {
            for (const { principal, display, groupName } of grants.get(id) ?? []) {
                const key = JSON.stringify(principal);
                if (!audience.has(key)) audience.set(key, { principal, display, ...(groupName === undefined ? {} : { groupName }) });
            }
        }
        return { ...folder, summary: { itemCount: counts.get(folder.id) ?? 0, audience: [...audience.values()] } };
    }) };
}

/** What the owner of a Plain Account shares, in the form their own record keeps. Null when they share nothing. */
export async function readArtifactSharesInTx(tx: Tx, accountId: string): Promise<ItemSharesV1 | null> {
    const shared = await tx.artifact.findMany({ where: { ...artifactVisibleWhere, accountId,
        OR: [{ sharedFolderId: { not: null } }, { grants: { some: {} } }] }, select: { id: true, sharedFolderId: true, grants: {
        select: { principalKind: true, accountId: true, teamId: true, teamGroupId: true, teamGroup: { select: { teamId: true } } } } } });
    const paths = await readArtifactSharedFolderPathsInTx(tx, await readReadableArtifactFolderIdsInTx(tx, accountId));
    let record = emptyItemSharesV1('artifact');
    for (const { id, sharedFolderId, grants } of shared) {
        record = editItemShareV1(record, id, () => ({ ...(sharedFolderId ? { folderId: sharedFolderId } : {}), audience: itemShareAudienceOfV1(grantPrincipals(grants)) }));
    }
    for (const path of paths.values()) {
        const access = resolveArtifactSharedFolderAccess(path, accountId);
        if (!access) continue;
        const { id, parentId } = projectFolder(path, access, accountId);
        // The folder's owner opens what others put there.
        const people = pathPrincipals([path[0]]).filter(principal => principal.kind !== 'account' || principal.accountId !== accountId);
        record = editSharedFolderV1(record, id, () => ({ ...(parentId ? { parentId } : {}), audience: itemShareAudienceOfV1(people) }));
    }
    return record.items.length || record.folders?.length ? record : null;
}

/** Creating inside an existing folder uses its live edit decision. */
export async function createArtifactSharedFolderInTx(tx: Tx, input: FolderActor & ArtifactSharedFolderCreateInputV1): Promise<FolderResult<ArtifactSharedFolderV1>> {
    const parentId = input.parentId ?? null;
    if (parentId !== null) {
        const parent = await readCallerFolderPathInTx(tx, input, parentId);
        const access = parent ? resolveArtifactSharedFolderAccess(parent, input.actorAccountId) : null;
        if (!access) return { ok: false, error: 'artifact_folder_not_found' };
        if (!hasResourceAccessLevelV1(access.level, 'edit')) return { ok: false, error: 'artifact_folder_access_forbidden' };
    }
    const folder = await tx.artifactSharedFolder.create({ data: { accountId: input.actorAccountId, parentId,
        projectKey: input.projectKey ?? null, name: input.name } });
    return { ok: true, value: { id: folder.id, name: folder.name, parentId, projectKey: folder.projectKey,
        ownerAccountId: folder.accountId, access: 'owner' } };
}

async function readAccountDisplayNamesInTx(tx: Tx, accountIds: readonly string[], visible?: ReadonlySet<string>): Promise<Map<string, string | null>> {
    const names = new Map<string, string | null>();
    const allowed = visible ? accountIds.filter(id => visible.has(id)) : accountIds;
    for (const ids of portableQueryChunks({ values: [...new Set(allowed)].sort(), bindingsPerValue: 1, fixedBindings: 0 })) {
        const people = await tx.account.findMany({ where: { id: { in: [...ids] } }, select: ACCOUNT_DISPLAY_PROFILE_SELECT });
        for (const person of people) names.set(person.id, resolveAccountDisplayLabelV1(person));
    }
    return names;
}

const namePeople = (accountIds: Iterable<string>, names: ReadonlyMap<string, string | null>) =>
    [...new Set(accountIds)].sort().flatMap(accountId => {
        const displayName = names.get(accountId);
        return displayName === undefined ? [] : [{ accountId, displayName }];
    });

/** Accounts with access after the change that had no access before it. */
const gainedAccounts = (before: ReadonlyMap<string, unknown>, after: ReadonlyMap<string, unknown>) =>
    [...after.keys()].filter(accountId => !before.has(accountId));

/** Each changed folder audience publishes using the existing Artifact recipient and notification owners. */
async function publishArtifactFolderAudienceChangeInTx(tx: Tx, input: FolderActor & Readonly<{
    before: readonly FolderItemFacts[]; after: readonly FolderItemFacts[];
}>): Promise<KeyPreparation[]> {
    const old = new Map(input.before.map(row => [row.id, row]));
    // Binding refuses profiles that already allowed foreign writes. Withdraw only at the transition into that state.
    const openedProfilesByOwner = new Map<string, string[]>();
    for (const row of input.after) {
        const previous = old.get(row.id);
        if ((!previous || !artifactFactsAllowForeignWrites(previous)) && decodeArtifactKindV1(row.kind).kindHint === APPROVAL_PROFILE_ARTIFACT_KIND_V1 && artifactFactsAllowForeignWrites(row)) {
            const ids = openedProfilesByOwner.get(row.accountId);
            if (ids) ids.push(row.id);
            else openedProfilesByOwner.set(row.accountId, [row.id]);
        }
    }
    if (openedProfilesByOwner.size > 0) {
        const now = new Date();
        for (const [accountId, profileIds] of openedProfilesByOwner) {
            await withdrawBoundApiTokenGrantsForProfilesInTx(tx, { accountId, profileIds, cause: 'shared', now });
        }
    }
    const preparation: KeyPreparation[] = [];
    const recipientsByArtifactId = new Map<string, readonly string[]>();
    const actionIndexTargets: Array<Readonly<{
        workflowId: string;
        admittedAccountIds: readonly string[];
        previousAccountIds: readonly string[];
    }>> = [];
    for (const row of input.after) {
        const previous = old.get(row.id);
        if (!previous) continue;
        const facts = artifactGrantFacts(row);
        const oldLevels = resolveResourceGrantAudienceLevelsFromFacts(artifactGrantFacts(previous));
        const levels = resolveResourceGrantAudienceLevelsFromFacts(facts);
        const previousAudience = [...oldLevels.keys()];
        const audience = [...levels.keys()];
        const added = gainedAccounts(oldLevels, levels);
        const withdrawn = previousAudience.filter(accountId => !levels.has(accountId));
        const changeRecipients = [...new Set([...previousAudience, ...audience])].filter(accountId =>
            oldLevels.get(accountId) !== levels.get(accountId));
        if (resolveArtifactInheritedAudienceAccessFromFacts(previous) !== resolveArtifactInheritedAudienceAccessFromFacts(row)) {
            changeRecipients.push(row.accountId);
        }
        if (withdrawn.length > 0) {
            afterTx(tx, () => notifyHumanPresenceAccessChanged({ artifactId: row.id }));
        }
        if (changeRecipients.length > 0) {
            recipientsByArtifactId.set(row.id, [...changeRecipients].sort());
            actionIndexTargets.push({
                workflowId: row.id,
                admittedAccountIds: audience,
                previousAccountIds: previousAudience,
            });
        }
        const callerLevel = levels.get(input.actorAccountId);
        if (callerLevel && facts.encryptionMode === 'e2ee' && added.length && (callerLevel === 'owner'
            || getArtifactGrantInspectionPolicyV1(decodeArtifactKindV1(row.kind).kindHint) === 'all')) {
            preparation.push({ artifactId: row.id, recipientAccountIds: added });
        }
    }
    if (recipientsByArtifactId.size > 0) {
        const allPublications = await markAccountProjectionChanges(tx, 'artifact', recipientsByArtifactId);
        const pubsByAccount = new Map<string, AccountChangePublication[]>();
        for (const pub of allPublications) {
            const list = pubsByAccount.get(pub.accountId);
            if (list) list.push(pub);
            else pubsByAccount.set(pub.accountId, [pub]);
        }
        const cursorIndexByAccount = new Map<string, number>();
        const pubsByArtifactId = new Map<string, AccountChangePublication[]>();
        for (const artifactId of [...recipientsByArtifactId.keys()].sort()) {
            const artifactPubs: AccountChangePublication[] = [];
            for (const accountId of recipientsByArtifactId.get(artifactId)!) {
                const idx = cursorIndexByAccount.get(accountId) ?? 0;
                cursorIndexByAccount.set(accountId, idx + 1);
                artifactPubs.push(pubsByAccount.get(accountId)![idx]!);
            }
            pubsByArtifactId.set(artifactId, artifactPubs);
        }
        await publishWorkflowActionIndexChangesBatchInTx(tx, actionIndexTargets.map(target => ({
            workflowId: target.workflowId,
            recipients: pubsByArtifactId.get(target.workflowId) ?? [],
            admittedAccountIds: target.admittedAccountIds,
            previousAccountIds: target.previousAccountIds,
        })));
    }
    return preparation;
}

async function readFolderItemsInTx(tx: Tx, folderId: string) {
    const { sql, identifier: name } = storageSql();
    const descendants = artifactFolderDescendantIdsSql(sql.sql`SELECT ${name('id')} FROM ${name('ArtifactSharedFolder')}
        WHERE ${name('id')} = ${folderId}`);
    const identities = await tx.$queryRaw<{ id: string }[]>(sql.sql`
        SELECT a.${name('id')} FROM ${name('Artifact')} a WHERE a.${name('sharedFolderId')} IN (${descendants})
            AND a.${name('deletedAt')} IS NULL`);
    const rows = [];
    for (const ids of portableQueryChunks({ values: identities.map(row => row.id), bindingsPerValue: 1, fixedBindings: 0 })) {
        rows.push(...await tx.artifact.findMany({ where: { ...artifactVisibleWhere, id: { in: [...ids] } }, select: { ...artifactAccessFactsSelect(), writtenByOthers: true } }));
    }
    return rows.filter((row): row is typeof row & { accountId: string } =>
        row.accountId !== null && artifactKindAllowsFolderInheritance(row.kind));
}

async function readFolderItemAccessInTx(tx: Tx, folderId: string): Promise<FolderItemFacts[]> {
    return withArtifactAccessFactsInTx(tx, await readFolderItemsInTx(tx, folderId));
}

function grantPrincipals(grants: readonly (Parameters<typeof projectResourceGrantRows>[0][number] & Readonly<{ teamGroup: Readonly<{ teamId: string }> | null }>)[]): PrincipalRefV1[] {
    const principals = projectResourceGrantRows(grants);
    return [
        ...principals.accountGrants.map(row => ({ kind: 'account' as const, accountId: row.accountId })),
        ...principals.teamGrants.map(row => ({ kind: 'team' as const, teamId: row.teamId })),
        ...principals.groupGrants.map(row => ({ kind: 'group' as const, teamId: row.teamGroup.teamId, groupId: row.teamGroupId })),
    ];
}

const pathPrincipals = (path: readonly ArtifactSharedFolderPath[number][]): PrincipalRefV1[] => [
    ...path.map(folder => ({ kind: 'account' as const, accountId: folder.accountId })),
    ...grantPrincipals(path.flatMap(folder => folder.grants)),
];

function grantLevelsById<Grant extends { accessLevel: ResourceContributedAccessLevelV1 }>(
    grants: readonly Grant[], idOf: (grant: Grant) => string | undefined,
) {
    const levels = new Map<string, ResourceContributedAccessLevelV1>();
    for (const grant of grants) {
        const id = idOf(grant);
        if (id !== undefined && isResourceAccessLevelIncrease(levels.get(id) ?? null, grant.accessLevel)) {
            levels.set(id, grant.accessLevel);
        }
    }
    return levels;
}

function widenedFolderMovePrincipals(
    before: ResourceGrantAccessFacts, destination: readonly ArtifactSharedFolderPath[number][],
): PrincipalRefV1[] {
    if (destination.length === 0) return [];
    const inherited = artifactFolderInheritedGrants(destination);
    const beforeAccounts = grantLevelsById(before.accountGrants, grant => grant.accountId);
    // Team and Group grants retain their audience as membership changes.
    const beforeTeams = grantLevelsById(before.teamGrants, grant => grant.teamId);
    const beforeGroups = grantLevelsById(before.groupGrants, grant => grant.teamGroupId);
    const principals: PrincipalRefV1[] = [];
    for (const { accountId, accessLevel } of inherited.accountGrants) {
        if (accountId !== before.ownerAccountId && isResourceAccessLevelIncrease(beforeAccounts.get(accountId) ?? null, accessLevel)) {
            principals.push({ kind: 'account', accountId });
        }
    }
    for (const { teamId, accessLevel } of inherited.teamGrants) {
        if (isResourceAccessLevelIncrease(beforeTeams.get(teamId) ?? null, accessLevel)) {
            principals.push({ kind: 'team', teamId });
        }
    }
    for (const { teamGroupId, teamGroup, accessLevel } of inherited.groupGrants) {
        if (isResourceAccessLevelIncrease(beforeGroups.get(teamGroupId) ?? null, accessLevel)) {
            principals.push({ kind: 'group', teamId: teamGroup.teamId, groupId: teamGroupId });
        }
    }
    return principals;
}

/** Source-owned Reviews and deployment Links retain their existing grant authority. */
async function mayChangeFolderItemGrantsInTx(tx: Tx, input: FolderActor & Readonly<{
    items: readonly Pick<ArtifactAccessFacts, 'id' | 'kind' | 'accountId'>[]; principals: readonly PrincipalRefV1[];
}>) {
    if (input.items.length === 0 || input.principals.length === 0) return true;
    const deploymentLinkIds: string[] = [];
    const reviewItems: Pick<ArtifactAccessFacts, 'id' | 'accountId'>[] = [];
    for (const item of input.items) {
        const kind = decodeArtifactKindV1(item.kind).kindHint;
        if (kind === DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1) deploymentLinkIds.push(item.id);
        else if (kind === REVIEW_ARTIFACT_KIND_V1) reviewItems.push(item);
    }
    if (deploymentLinkIds.length > 0) {
        // Deployments import the Artifact access owner, so load their grant check lazily.
        const { mayManageDeploymentTargetLinkGrantsForArtifactsInTx } = await import('@/app/deployments/deploymentEnvironmentService');
        if (!await mayManageDeploymentTargetLinkGrantsForArtifactsInTx(tx, {
            actorAccountId: input.actorAccountId,
            artifactIds: deploymentLinkIds,
            authentication: teamOperationAuthenticationFromSessionAccess(input.authentication),
        })) return false;
    }
    if (reviewItems.length > 0) {
        if (!await mayAdmitReviewExternalGrantsInTx(tx, {
            actorAccountId: input.actorAccountId,
            items: reviewItems,
            principals: input.principals,
            authentication: input.authentication,
        })) return false;
    }
    return true;
}

/** The caller's own record names whom they shared their folders with. It can't name anybody for a folder of somebody else, which the caller may not even see. */
const tellOthersFolder = (path: ArtifactSharedFolderPath | undefined, actorAccountId: string): { insideOthersFolder?: true } =>
    path?.some(folder => folder.accountId !== actorAccountId) ? { insideOthersFolder: true } : {};

type FolderMove = FolderActor & Readonly<{ folderId: string; parentId: string | null }>;

type AdmittedFolderMove = Readonly<{
    source: ArtifactSharedFolderPath;
    fullSource: ArtifactSharedFolderPath;
    next: ArtifactSharedFolderPath;
    access: ResourceGrantAccess;
    destination?: ArtifactSharedFolderPath;
    items?: Awaited<ReturnType<typeof readFolderItemsInTx>>;
}>;

async function admitArtifactSharedFolderMoveInTx(tx: Tx, input: FolderMove): Promise<FolderResult<AdmittedFolderMove>> {
    const paths = await readArtifactSharedFolderPathsInTx(tx, [input.folderId, ...(input.parentId === null ? [] : [input.parentId])]);
    const source = paths.get(input.folderId);
    const destination = input.parentId === null ? undefined : paths.get(input.parentId);
    const refused = await readRefusedFolderTeamsInTx(tx, input, paths.values());
    const openSource = source && withoutRefusedFolderGrants(source, refused);
    const openDestination = destination && withoutRefusedFolderGrants(destination, refused);
    const access = openSource ? resolveArtifactSharedFolderAccess(openSource, input.actorAccountId) : null;
    if (!source || !openSource || !access) return { ok: false, error: 'artifact_folder_not_found' };
    if (!mayManageResourceGrants(access)) return { ok: false, error: 'artifact_folder_access_forbidden' };
    if (input.parentId !== null) {
        const targetAccess = openDestination && resolveArtifactSharedFolderAccess(openDestination, input.actorAccountId);
        if (!destination || !targetAccess) return { ok: false, error: 'artifact_folder_not_found' };
        if (!hasResourceAccessLevelV1(targetAccess.level, 'edit')) return { ok: false, error: 'artifact_folder_access_forbidden' };
        if (destination.some(folder => folder.id === input.folderId)) return { ok: false, error: 'artifact_folder_cycle' };
    }
    if (source[0].parentId === input.parentId) return { ok: true, value: { source: openSource, next: openSource, access, destination, fullSource: source } };
    const next: ArtifactSharedFolderPath = [{ ...openSource[0], parentId: input.parentId }, ...(openDestination ?? [])];
    const principals = widenedFolderMovePrincipals(artifactSharedFolderGrantFacts(source), destination ?? []);
    const items = principals.length > 0 ? await readFolderItemsInTx(tx, input.folderId) : undefined;
    if (items && !await mayChangeFolderItemGrantsInTx(tx, { ...input, items, principals })) {
        return { ok: false, error: 'artifact_folder_item_sharing_restricted' };
    }
    return { ok: true, value: { source: openSource, next, access, destination, fullSource: source, items } };
}

/**
 * Accounts the caller can already see through folder grant reads. A private Team roster
 * or a folder the caller cannot open can affect access without disclosing its members.
 */
function accountsReadableInFolders(paths: readonly (ArtifactSharedFolderPath | undefined)[], actorAccountId: string): ReadonlySet<string> {
    const visible = new Set<string>();
    for (const path of paths) {
        if (!path) continue;
        for (const folder of readableArtifactSharedFoldersInPath(path, actorAccountId)) {
            visible.add(folder.accountId);
            for (const { accountId } of projectResourceGrantRows(folder.grants).accountGrants) visible.add(accountId);
        }
    }
    return visible;
}

function folderMoveAccessChange({ source, next, destination, fullSource }: AdmittedFolderMove, actorAccountId: string): FolderAccessChange {
    const fullNext: ArtifactSharedFolderPath = [fullSource[0], ...(destination ?? [])];
    return {
        beforeLevels: resolveResourceGrantAudienceLevelsFromFacts(artifactSharedFolderGrantFacts(fullSource)),
        afterLevels: resolveResourceGrantAudienceLevelsFromFacts(artifactSharedFolderGrantFacts(fullNext)),
        visible: accountsReadableInFolders([source, next], actorAccountId),
    };
}

export async function previewArtifactSharedFolderMoveInTx(tx: Tx, input: FolderMove) {
    const admitted = await admitArtifactSharedFolderMoveInTx(tx, input);
    if (!admitted.ok) return admitted;
    const { source, access, destination } = admitted.value;
    const change = await projectFolderAccessChangeInTx(tx, folderMoveAccessChange(admitted.value, input.actorAccountId), true);
    const projectedParentId = projectFolder(source, access, input.actorAccountId).parentId;
    return { ok: true as const, value: {
        ...change,
        ...(projectedParentId === source[0].parentId ? { currentFolderId: projectedParentId } : {}),
        ...tellOthersFolder(destination, input.actorAccountId),
    } };
}

/** Reparent is a grant operation. The serializable caller owns the ancestor check and write. */
export async function moveArtifactSharedFolderInTx(tx: Tx, input: FolderMove): Promise<FolderResult<{
    folder: ArtifactSharedFolderV1; prepare: KeyPreparation[]; accessGained?: ArtifactSharedFolderPersonV1[]; insideOthersFolder?: true;
}>> {
    const admitted = await admitArtifactSharedFolderMoveInTx(tx, input);
    if (!admitted.ok) return admitted;
    const { source, next: path, access, destination, items } = admitted.value;
    if (source === path) return { ok: true, value: {
        folder: projectFolder(path, access, input.actorAccountId), prepare: [], accessGained: [],
    } };
    const before = await withArtifactAccessFactsInTx(tx, items ?? await readFolderItemsInTx(tx, input.folderId));
    await tx.artifactSharedFolder.update({ where: { id: input.folderId }, data: { parentId: input.parentId } });
    const after = await readFolderItemAccessInTx(tx, input.folderId);
    const prepare = await publishArtifactFolderAudienceChangeInTx(tx, { ...input, before, after });
    const accessGained = await projectGainedFolderPeopleInTx(tx, folderMoveAccessChange(admitted.value, input.actorAccountId));
    return { ok: true, value: { folder: projectFolder(path, access, input.actorAccountId), prepare,
        accessGained, ...tellOthersFolder(destination, input.actorAccountId) } };
}

async function readFolderItemCountsInTx(tx: Tx, folderIds: readonly string[], actorAccountId: string) {
    const { sql, identifier: name, mysql } = storageSql();
    const folderId = sql.sql`a.${name('sharedFolderId')}`;
    const access = artifactAccessSqlPredicate(actorAccountId);
    const counts = new Map<string, number>();
    for (const ids of portableQueryChunks({ values: folderIds, bindingsPerValue: 1, fixedBindings: access.values.length })) {
        const rows = await tx.$queryRaw<Array<{ folderId: string; count: bigint | number | string }>>(sql.sql`
            SELECT ${folderId} AS ${name('folderId')}, COUNT(*) AS ${name('count')} FROM ${name('Artifact')} a
            WHERE ${folderId} IN (${sql.join([...ids])}) AND a.${name('deletedAt')} IS NULL
                AND ${sql.raw(artifactOrdinarySqlPredicate(mysql))} AND ${access}
            GROUP BY ${folderId}`);
        for (const row of rows) counts.set(row.folderId, Number(row.count));
    }
    return counts;
}

async function readAdmittedFolderGrantsByIdInTx(tx: Tx, folderIds: readonly string[], actorAccountId: string, grantIds?: ReadonlySet<string>) {
    const read = (ids: readonly string[]) => tx.artifactSharedFolderGrant.findMany({ where: { folderId: { in: [...ids] } }, include: {
        account: { select: ACCOUNT_DISPLAY_PROFILE_SELECT }, team: { select: { name: true } }, teamGroup: { select: { teamId: true, name: true } },
    } });
    const byFolder = new Map<string, Awaited<ReturnType<typeof read>>>();
    for (const ids of portableQueryChunks({ values: folderIds, bindingsPerValue: 1, fixedBindings: 0 })) {
        for (const row of await read(ids)) {
            if (grantIds && !grantIds.has(row.id)) continue;
            const group = byFolder.get(row.folderId);
            if (group) group.push(row);
            else byFolder.set(row.folderId, [row]);
        }
    }
    const info = (grant: { accessLevel: ResourceContributedAccessLevelV1; createdAt: Date; createdByAccountId: string }) => ({
        accessLevel: grant.accessLevel, createdAt: grant.createdAt.getTime(), createdByAccountId: grant.createdByAccountId,
    });
    const projected = new Map<string, ArtifactSharedFolderGrantsV1['grants']>();
    for (const [id, rows] of byFolder) {
        const grants = projectResourceGrantRows(rows);
        projected.set(id, [
            ...grants.accountGrants.map(row => ({ ...info(row), principal: { kind: 'account' as const, accountId: row.accountId },
                display: { name: resolveAccountDisplayLabelV1(row.account), username: row.account.username } })),
            ...grants.teamGrants.map(row => ({ ...info(row), principal: { kind: 'team' as const, teamId: row.teamId }, display: { name: row.team.name } })),
            ...grants.groupGrants.map(row => ({ ...info(row), principal: { kind: 'group' as const, teamId: row.teamGroup.teamId, groupId: row.teamGroupId },
                display: { name: null }, groupName: projectTeamGroupNameForRecipient({ serialized: row.teamGroup.name, recipientAccountId: actorAccountId }) })),
        ]);
    }
    return projected;
}

async function readAdmittedFolderGrantsInTx(tx: Tx, folderId: string, actorAccountId: string): Promise<ArtifactSharedFolderGrantsV1['grants']> {
    return (await readAdmittedFolderGrantsByIdInTx(tx, [folderId], actorAccountId)).get(folderId) ?? [];
}

export async function readArtifactSharedFolderGrantsInTx(tx: Tx, input: FolderActor & Readonly<{ folderId: string }>): Promise<FolderResult<ArtifactSharedFolderGrantsV1>> {
    const path = await readCallerFolderPathInTx(tx, input, input.folderId);
    const access = path && resolveArtifactSharedFolderAccess(path, input.actorAccountId);
    if (!path || !access) return { ok: false, error: 'artifact_folder_not_found' };
    return { ok: true, value: { folder: projectFolder(path, access, input.actorAccountId),
        grants: await readAdmittedFolderGrantsInTx(tx, input.folderId, input.actorAccountId) } };
}

/** Folder grant changes walk only the affected subtree and publish actual access changes. */
export async function mutateArtifactSharedFolderGrantInTx(tx: Tx, input: FolderActor & Readonly<{
    folderId: string; principal: PrincipalRefV1; accessLevel?: ResourceContributedAccessLevelV1;
}>): Promise<FolderResult<ArtifactSharedFolderGrantsV1 & { prepare: KeyPreparation[] }>> {
    const path = await readCallerFolderPathInTx(tx, input, input.folderId);
    const access = path && resolveArtifactSharedFolderAccess(path, input.actorAccountId);
    if (!path || !access) return { ok: false, error: 'artifact_folder_not_found' };
    if (!mayManageResourceGrants(access, input.accessLevel)) return { ok: false, error: 'artifact_folder_access_forbidden' };
    const principal = input.principal;
    const principalWhere = principal.kind === 'account' ? { principalKind: 'account', accountId: principal.accountId }
        : principal.kind === 'team' ? { principalKind: 'team', teamId: principal.teamId }
            : { principalKind: 'group', teamGroupId: principal.groupId };
    const where = { folderId: input.folderId, ...principalWhere };
    const previous = await tx.artifactSharedFolderGrant.findFirst({ where, select: { id: true, accessLevel: true,
        teamGroup: { select: { teamId: true } } } });
    if (principal.kind === 'group' && previous && previous.teamGroup?.teamId !== principal.teamId) {
        return { ok: false, error: 'artifact_folder_subject_not_found' };
    }
    if (input.accessLevel !== undefined) {
        const error = await validateResourceGrantPrincipalInTx(tx, { actorAccountId: input.actorAccountId,
            ownerAccountId: path[0].accountId, principal, hasExistingGrant: previous !== null });
        if (error) return { ok: false, error: `artifact_folder_${error}` };
    }
    if (previous?.accessLevel === input.accessLevel) {
        return { ok: true, value: { folder: projectFolder(path, access, input.actorAccountId),
            grants: await readAdmittedFolderGrantsInTx(tx, input.folderId, input.actorAccountId), prepare: [] } };
    }
    const before = await readFolderItemAccessInTx(tx, input.folderId);
    const widening = input.accessLevel !== undefined && (!previous || !hasResourceAccessLevelV1(previous.accessLevel, input.accessLevel));
    if (!await mayChangeFolderItemGrantsInTx(tx, { ...input, items: before, principals: widening ? [principal] : [] })) {
        return { ok: false, error: 'artifact_folder_item_sharing_restricted' };
    }
    if (input.accessLevel === undefined) {
        if (previous) await tx.artifactSharedFolderGrant.delete({ where: { id: previous.id } });
    } else if (previous) {
        await tx.artifactSharedFolderGrant.update({ where: { id: previous.id }, data: { accessLevel: input.accessLevel } });
    } else {
        await tx.artifactSharedFolderGrant.create({ data: { ...where, accessLevel: input.accessLevel, createdByAccountId: input.actorAccountId } });
    }
    const after = await readFolderItemAccessInTx(tx, input.folderId);
    const prepare = await publishArtifactFolderAudienceChangeInTx(tx, { ...input, before, after });
    const snapshot = await readArtifactSharedFolderGrantsInTx(tx, input);
    return { ok: true, value: { ...(snapshot.ok ? snapshot.value : { folder: null, grants: [] }), prepare } };
}

type PlacementFacts = FolderItemFacts & Required<Pick<ArtifactAccessFacts, 'teamCredentialsRefused'>>;

async function readPlacementArtifactInTx(tx: Tx, input: FolderActor & Readonly<{ artifactId: string }>) {
    const row = await tx.artifact.findFirst({ where: { ...artifactVisibleWhere, id: input.artifactId }, select: { ...artifactAccessFactsSelect(), writtenByOthers: true } });
    if (!row) return null;
    const fullAudience = await withArtifactAccessFactsInTx(tx, [row]);
    const [facts] = await qualifyArtifactTeamOwnerRowsInTx(tx, fullAudience, input.actorAccountId, input.authentication);
    // An own item's grants need no Team, but the Team's folder it lies in still does.
    return facts ? { ...facts, teamCredentialsRefused: facts.teamCredentialsRefused
        ?? await readRefusedFolderTeamsInTx(tx, input, facts.folderPath ? [facts.folderPath] : []) } : null;
}

function projectPlacement(row: Pick<PlacementFacts, 'folderPath' | 'teamCredentialsRefused'>, actorAccountId: string) {
    const path = row.folderPath && withoutRefusedFolderGrants(row.folderPath, row.teamCredentialsRefused);
    const access = path && resolveArtifactSharedFolderAccess(path, actorAccountId);
    return { path, folder: path && access ? projectFolder(path, access, actorAccountId) : null };
}

async function projectPlacementWithAudienceInTx(tx: Tx, row: ArtifactAccessFacts & Pick<PlacementFacts, 'teamCredentialsRefused'>, actorAccountId: string): Promise<ArtifactSharedFolderPlacementV1> {
    const { path, folder } = projectPlacement(row, actorAccountId);
    if (!folder || !path || !row.folderPath || !artifactKindAllowsFolderInheritance(row.kind)) return { folder };
    const readable = readableArtifactSharedFoldersInPath(path, actorAccountId);
    const readableIds = new Set(readable.map(entry => entry.id));
    const owner = resolveArtifactOwnerFromFacts(row);
    // The item sheet shows its own Owner row only to that Account.
    const ownerShownInSheet = owner?.kind === 'account' && owner.accountId === actorAccountId ? owner.accountId : null;
    // Credential refusals constrain what the caller can open. They do not change whom a readable folder grants access to.
    const grantIds = new Set(row.folderPath.flatMap(entry => readableIds.has(entry.id) ? entry.grants.filter(grant =>
        (grant.account?.status === 'active' && grant.accountId !== ownerShownInSheet && grant.accountId !== entry.accountId)
        || grant.team?.archivedAt === null
        || (grant.teamGroup?.archivedAt === null && grant.teamGroup.team.archivedAt === null),
    ).map(grant => grant.id) : []));
    const byFolder = grantIds.size > 0
        ? await readAdmittedFolderGrantsByIdInTx(tx, [...readableIds], actorAccountId, grantIds)
        : undefined;
    const ownerNames = await readAccountDisplayNamesInTx(tx, readable.flatMap(entry =>
        entry.account.status === 'active' && entry.accountId !== ownerShownInSheet ? [entry.accountId] : [],
    ));
    const inheritedAudience = readable.flatMap(entry => {
        const grants = (byFolder?.get(entry.id) ?? []).map(({ principal, display, groupName, accessLevel }) => ({
            principal, display, groupName, accessLevel: capFolderInheritance(accessLevel),
        }));
        const ownerName = ownerNames.get(entry.accountId);
        if (ownerName !== undefined) grants.unshift({
            principal: { kind: 'account', accountId: entry.accountId },
            display: { name: ownerName },
            groupName: undefined,
            accessLevel: ARTIFACT_FOLDER_OWNER_INHERITED_LEVEL,
        });
        return grants.length > 0 ? [{ folderId: entry.id, folderName: entry.name, grants }] : [];
    });
    return inheritedAudience.length ? { folder, inheritedAudience } : { folder };
}

export async function readArtifactSharedFolderPlacementInTx(tx: Tx, input: FolderActor & Readonly<{ artifactId: string }>) {
    const row = await readPlacementArtifactInTx(tx, input);
    return row && resolveArtifactAccessFromFacts(row, input.actorAccountId) ? projectPlacementWithAudienceInTx(tx, row, input.actorAccountId) : null;
}

type AdmittedPlacement = Readonly<{ before: PlacementFacts; after: PlacementFacts; access: ArtifactAccess }>;

async function admitArtifactPlacementInTx(tx: Tx, input: FolderActor & Readonly<{ artifactId: string; folderId: string | null }>): Promise<FolderResult<AdmittedPlacement>> {
    const row = await readPlacementArtifactInTx(tx, input);
    const access = row && resolveArtifactAccessFromFacts(row, input.actorAccountId);
    if (!row || !access) return { ok: false, error: 'artifact_folder_not_found' };
    if (row.accountId === null || access.owner.kind === 'team' || !mayManageResourceGrants(access)) return { ok: false, error: 'artifact_folder_access_forbidden' };
    const folderPath = input.folderId === null ? undefined : (await readArtifactSharedFolderPathsInTx(tx, [input.folderId])).get(input.folderId);
    const refused = await readRefusedFolderTeamsInTx(tx, input, folderPath ? [folderPath] : []);
    if (input.folderId !== null) {
        const destination = folderPath && resolveArtifactSharedFolderAccess(withoutRefusedFolderGrants(folderPath, refused), input.actorAccountId);
        if (!destination) return { ok: false, error: 'artifact_folder_not_found' };
        if (!hasResourceAccessLevelV1(destination.level, 'edit')) return { ok: false, error: 'artifact_folder_access_forbidden' };
    }
    const before: PlacementFacts = { ...row, accountId: row.accountId };
    if (row.sharedFolderId !== input.folderId && folderPath && artifactKindAllowsFolderInheritance(row.kind)) {
        const principals = widenedFolderMovePrincipals(artifactGrantFacts({ ...before, sourceReaderAccounts: [] }), folderPath);
        if (!await mayChangeFolderItemGrantsInTx(tx, { ...input, items: [row], principals })) {
            return { ok: false, error: 'artifact_folder_item_sharing_restricted' };
        }
    }
    return { ok: true, value: { access, before, after: { ...before, sharedFolderId: input.folderId, folderPath,
        teamCredentialsRefused: new Map([...before.teamCredentialsRefused, ...refused]) } } };
}

type FolderAccessChange = Readonly<{
    beforeLevels: ReturnType<typeof resolveResourceGrantAudienceLevelsFromFacts>;
    afterLevels: ReturnType<typeof resolveResourceGrantAudienceLevelsFromFacts>;
    visible: ReadonlySet<string> | undefined;
}>;

function placementAccessChange({ before, after, access }: AdmittedPlacement, actorAccountId: string): FolderAccessChange {
    return {
        beforeLevels: resolveResourceGrantAudienceLevelsFromFacts(artifactGrantFacts(before)),
        afterLevels: resolveResourceGrantAudienceLevelsFromFacts(artifactGrantFacts(after)),
        // Full audience inspection follows the item's policy. Otherwise name only accounts visible through its folders.
        visible: mayInspectArtifactAudience(before.kind, access) ? undefined : accountsReadableInFolders([before, after]
            .map(row => row.folderPath && withoutRefusedFolderGrants(row.folderPath, row.teamCredentialsRefused)), actorAccountId),
    };
}

async function projectGainedFolderPeopleInTx(tx: Tx, { beforeLevels, afterLevels, visible }: FolderAccessChange) {
    const gained = gainedAccounts(beforeLevels, afterLevels);
    return namePeople(gained, await readAccountDisplayNamesInTx(tx, gained, visible));
}

async function projectFolderAccessChangeInTx(
    tx: Tx,
    { beforeLevels, afterLevels, visible }: FolderAccessChange,
    includeAccessDowngrade: boolean,
) {
    const lost = [...beforeLevels.keys()].filter(accountId => !afterLevels.has(accountId));
    const retained = includeAccessDowngrade ? [...beforeLevels.entries()].flatMap(([accountId, access]) =>
        access !== 'owner' && afterLevels.has(accountId) ? [accountId] : []) : [];
    const downgraded = includeAccessDowngrade ? [...beforeLevels.entries()].flatMap(([accountId, fromAccess]) => {
        const toAccess = afterLevels.get(accountId);
        if (toAccess === undefined || hasResourceAccessLevelV1(toAccess, fromAccess) || fromAccess === 'owner' || toAccess === 'owner') return [];
        return [{ accountId, fromAccess, toAccess }];
    }) : [];
    const gained = includeAccessDowngrade ? gainedAccounts(beforeLevels, afterLevels) : [];
    const affected = [...lost, ...gained, ...retained, ...downgraded.map(({ accountId }) => accountId)];
    const displayNames = await readAccountDisplayNamesInTx(tx, affected, visible);
    return {
        losesAccess: lost.length > 0 || downgraded.length > 0,
        accessLost: namePeople(lost, displayNames),
        ...(includeAccessDowngrade ? {
            accessGained: namePeople(gained, displayNames),
            accessRetained: namePeople(retained, displayNames),
            accessDowngraded: downgraded.flatMap(({ accountId, fromAccess, toAccess }) => {
                const displayName = displayNames.get(accountId);
                return displayName === undefined ? [] : [{ accountId, displayName, fromAccess, toAccess }];
            }),
        } : {}),
    };
}

export async function previewArtifactSharedFolderPlacementInTx(tx: Tx, input: FolderActor & Readonly<{ artifactId: string; folderId: string | null; includeAccessDowngrade?: boolean }>) {
    const decision = await admitArtifactPlacementInTx(tx, input);
    if (!decision.ok) return decision;
    const { before, after } = decision.value;
    const { losesAccess, ...change } = await projectFolderAccessChangeInTx(tx,
        placementAccessChange(decision.value, input.actorAccountId), input.includeAccessDowngrade === true);
    const currentFolderId = before.sharedFolderId === null ? null : projectPlacement(before, input.actorAccountId).folder?.id;
    return { ok: true as const, value: {
        ...(currentFolderId === undefined ? {} : { currentFolderId }),
        ...change,
        ...(input.includeAccessDowngrade ? { losesAccess, ...tellOthersFolder(after.folderPath, input.actorAccountId) } : {}),
    } };
}

/** Move the item and its inherited audience at the same commit point. */
export async function moveArtifactToSharedFolderInTx(tx: Tx, input: FolderActor & Readonly<{ artifactId: string; folderId: string | null }>) {
    const decision = await admitArtifactPlacementInTx(tx, input);
    if (!decision.ok) return decision;
    const { before, after } = decision.value;
    let prepare: KeyPreparation[] = [];
    let accessGained: ArtifactSharedFolderPersonV1[] = [];
    if (before.sharedFolderId !== after.sharedFolderId) {
        await acquireArtifactPublicationLocksInTx(tx, input.artifactId, resolveResourceGrantAudienceFromFacts(artifactGrantFacts(after)));
        await tx.artifact.update({ where: { id: input.artifactId }, data: { sharedFolderId: input.folderId }, select: { id: true } });
        prepare = await publishArtifactFolderAudienceChangeInTx(tx, { ...input, before: [before], after: [after] });
        accessGained = await projectGainedFolderPeopleInTx(tx, placementAccessChange(decision.value, input.actorAccountId));
    }
    return { ok: true as const, value: { ...await projectPlacementWithAudienceInTx(tx, after, input.actorAccountId), prepare, accessGained, ...tellOthersFolder(after.folderPath, input.actorAccountId) } };
}

/** A kind repair can restore the same audience that a folder placement admits. */
export async function mayRestoreArtifactFolderInheritanceInTx(tx: Tx, input: FolderActor & Readonly<{
    artifactId: string; ownerAccountId: string; folderId: string; kind: string | null;
}>) {
    const kind = decodeArtifactKindV1(input.kind).kindHint;
    if (kind !== DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 && kind !== REVIEW_ARTIFACT_KIND_V1) return true;
    const path = (await readArtifactSharedFolderPathsInTx(tx, [input.folderId])).get(input.folderId);
    return mayChangeFolderItemGrantsInTx(tx, { ...input,
        items: [{ id: input.artifactId, accountId: input.ownerAccountId, kind: input.kind }], principals: pathPrincipals(path ?? []),
    });
}
