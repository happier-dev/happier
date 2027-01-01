import { ENCRYPTED_DATA_KEY_OTHER_TAG, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { isTeamPrincipalRoleV1, type TeamRoleV1 } from '@happier-dev/protocol/teams';
import { DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import type { ArtifactCallerAccessV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { readCurrentAccountResourceRecipientsInTx, type CurrentAccountResourceRecipient } from '@/app/encryption/accountContentKeyAdmission';
import { projectResourceGrantRows, resourceGrantArmWheres, resourceGrantCallerTeams, withoutRefusedTeamGrants } from '@/app/teams/resourceGrantAccess';
import { hasResourceAccessLevelV1, type ResourceContributedAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { artifactAudienceAllowsForeignWritesV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { TEAM_PRINCIPAL_ROLES_V1 } from '@happier-dev/protocol/teams';
import { backgroundDeliveryAuthentication, findSignInTeamId, readRefusedTeamCredentialsInTx, type SessionAccessAuthentication, type TeamCredentialRefusal } from '@/app/session/access/sessionAccessAuthentication';
import type { Tx } from '@/storage/inTx';
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import { resolveTeamMembershipCapabilitiesV1 } from '@/app/teams/capabilities';
import { qualifyTeamOperationAuthenticationInTx, resolveTeamActorContextInTx } from '@/app/teams/actorContext';
import { isEffectiveTeamMembership } from '@/app/teams/memberships/effectiveMembership';
import { resourceGrantAccessSqlPredicate, resourceGrantMembershipSqlPredicate, resolveResourceGrantAccessFromFacts, resolveResourceGrantContributedAccessFromFacts, resolveResourceGrantTeamIdsFromFacts, resolveResourceGrantAudienceFromFacts, resolveResourceGrantContributedAudienceLevelsFromFacts, resolveResourceGrantAudienceLevelsFromFacts, type ResourceGrantAccessFacts, type ResourceGrantStorageAdapter } from '@/app/teams/resourceGrantAccess';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { artifactOrdinarySqlPredicate, artifactVisibleWhere } from './artifactClassification';
import { isProjectSourceContentStoredKind } from '@/app/projects/sources/projectSourceContentReferences';
import { readDirectSourceContentReadersInTx, withArtifactSourceReadersInTx, type ArtifactSourceReader } from './artifactSourceReaders';
import { artifactKindAllowsFolderInheritance } from './artifactFolderKindPolicy';
import { artifactFolderAccessSqlPredicate, artifactFolderInheritedGrants, readArtifactSharedFolderPathsInTx, withoutRefusedFolderGrants, type ArtifactSharedFolderPath } from './artifactSharedFolderStorage';
import { resourceGrantCredentialRelationsSelect } from '@/app/teams/resourceGrantRelationsSelect';

export function artifactAccessFactsSelect(actorAccountId?: string | readonly string[]) {
    return { ...artifactAudienceFactsSelect(actorAccountId), account: { select: { encryptionMode: true } } } as const;
}

function artifactAudienceFactsSelect(actorAccountId?: string | readonly string[]) {
    const accountId = actorAccountId === undefined ? undefined
        : typeof actorAccountId === 'string' ? actorAccountId : { in: [...actorAccountId] };
    return { id: true, kind: true, accountId: true, ownerTeamId: true, teamEncryptionMode: true, sharedFolderId: true,
        ownerTeam: { select: artifactOwnerTeamSelect(accountId) },
        grants: resourceGrantCredentialRelationsSelect(actorAccountId) } as const;
}

function artifactOwnerTeamSelect(accountId?: string | { in: string[] }) {
    return { id: true, name: true, archivedAt: true, authenticationPolicy: true, memberships: {
        ...(accountId === undefined ? {} : { where: { accountId } }),
        select: { accountId: true, role: true, status: true, account: { select: { status: true } } },
    } } as const;
}

export async function admitArtifactTeamCreationInTx(tx: Tx, input: Readonly<{
    teamId: string; actorAccountId: string; authentication?: SessionAccessAuthentication;
}>) {
    const team = await resolveTeamActorContextInTx(tx, input);
    if (!team?.teamCapabilities.manageSettings) return { ok: false, error: 'artifact_access_forbidden' } as const;
    const qualification = await qualifyTeamOperationAuthenticationInTx(tx, {
        context: team, env: input.authentication?.env,
        authenticationAuthority: input.authentication?.authority,
        authenticationEvidence: input.authentication?.authenticationEvidence,
        authenticatedTokenEpoch: input.authentication?.tokenEpoch,
    });
    return qualification.ok ? { ok: true, team } as const : qualification;
}

export async function readArtifactOwnerTeamRecipientsInTx(tx: Tx, teamId: string) {
    return resolveArtifactOwnerTeamRecipients(await tx.team.findUnique({
        where: { id: teamId }, select: artifactOwnerTeamSelect(),
    }));
}

export type StoredArtifactAudienceFacts = Omit<StoredArtifactAccessFacts, 'account'> & Partial<Pick<StoredArtifactAccessFacts, 'account'>>;
type OrdinaryArtifactAudience = Readonly<Pick<StoredArtifactAudienceFacts, 'accountId' | 'kind'>>;

export type ArtifactPublicationAudience = Readonly<{
    accountIds: readonly string[];
    ownerAccountId?: string;
    ordinaryAudience?: OrdinaryArtifactAudience;
}>;

export async function readArtifactAudiencesForPublicationInTx(
    tx: Tx,
    artifactIds: readonly string[],
    options: Readonly<{ includeDirectSourceReaders?: boolean }> = {},
): Promise<Map<string, ArtifactPublicationAudience>> {
    const uniqueIds = [...new Set(artifactIds)];
    const result = new Map<string, ArtifactPublicationAudience>();
    if (uniqueIds.length === 0) return result;
    const rows: (StoredArtifactAudienceFacts & Readonly<{ headerVersion: number; bodyVersion: number }>)[] = [];
    for (const ids of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        rows.push(...await tx.artifact.findMany({
            where: { id: { in: [...ids] }, ...artifactVisibleWhere },
            select: { ...artifactAudienceFactsSelect(), headerVersion: true, bodyVersion: true },
        }));
    }
    const enrichedRows: typeof rows = [];
    for (const row of rows) {
        const owner = resolveArtifactOwnerFromFacts(row);
        if (owner?.kind === 'account' && row.sharedFolderId === null && !isProjectSourceContentStoredKind(row.kind)) {
            result.set(row.id, {
                accountIds: row.grants.length === 0 ? [owner.accountId]
                    : resolveResourceGrantAudienceFromFacts(artifactGrantFacts({ ...row, sourceReaderAccounts: [] })),
                ownerAccountId: owner.accountId,
                ordinaryAudience: { accountId: owner.accountId, kind: row.kind },
            });
        } else {
            enrichedRows.push(row);
        }
    }
    if (enrichedRows.length > 0) {
        const directReaders = options.includeDirectSourceReaders
            ? await readDirectSourceContentReadersInTx(tx, { artifacts: enrichedRows, scope: 'owner-audience' }) : undefined;
        for (const facts of await withArtifactAccessFactsInTx(tx, enrichedRows)) {
            const owner = resolveArtifactOwnerFromFacts(facts);
            if (!owner) continue;
            const attachedReaders = directReaders?.get(facts.id);
            result.set(facts.id, {
                accountIds: resolveArtifactAudienceFromFacts(attachedReaders
                    ? { ...facts, sourceReaderAccounts: [...facts.sourceReaderAccounts, ...attachedReaders] } : facts),
                ...(owner.kind === 'account' ? { ownerAccountId: owner.accountId } : {}),
            });
        }
    }
    for (const id of uniqueIds) {
        if (!result.has(id)) result.set(id, { accountIds: [] });
    }
    return result;
}

export async function readArtifactAudienceForPublicationInTx(tx: Tx, artifactId: string, admittingKindWrite = false): Promise<ArtifactPublicationAudience> {
    const row = await tx.artifact.findUnique({ where: { id: artifactId, ...artifactVisibleWhere }, select: artifactAudienceFactsSelect() });
    if (!row) return { accountIds: [] };
    const owner = resolveArtifactOwnerFromFacts(row);
    if (owner?.kind === 'account' && row.sharedFolderId === null && !isProjectSourceContentStoredKind(row.kind)) {
        return {
            accountIds: row.grants.length === 0 ? [owner.accountId]
                : resolveResourceGrantAudienceFromFacts(artifactGrantFacts({ ...row, sourceReaderAccounts: [] })),
            ownerAccountId: owner.accountId,
            ordinaryAudience: { accountId: owner.accountId, kind: row.kind },
        };
    }
    const [facts] = await withArtifactAccessFactsInTx(tx, [row]);
    // The same fence covers still-inactive folder grants which a kind write can restore.
    const admittedOwner = facts && resolveArtifactOwnerFromFacts(facts);
    return !facts || !admittedOwner ? { accountIds: [] } : {
        accountIds: resolveArtifactAudienceFromFacts(facts, admittingKindWrite),
        ...(admittedOwner.kind === 'account' ? { ownerAccountId: admittedOwner.accountId } : {}),
    };
}

/** Only a recipient outside the accounts already covered by the fence can require replay. */
export async function matchesCoveredArtifactAudienceInTx(tx: Tx, artifactId: string,
    audience: OrdinaryArtifactAudience, accountIds: readonly string[]): Promise<boolean> {
    // The same list is bound in each grant arm. Use the ordinary audience
    // reader when the exclusion cannot fit in a single portable statement.
    if (portableQueryChunks({ values: accountIds, bindingsPerValue: 3,
        fixedBindings: 12 + TEAM_PRINCIPAL_ROLES_V1.length }).length !== 1) return false;
    const grants = resourceGrantArmWheres({ notIn: [...accountIds] });
    return await tx.artifact.findFirst({ where: { id: artifactId, ...artifactVisibleWhere, ...audience, sharedFolderId: null,
        grants: { none: { OR: [grants.account, grants.team, grants.group] } },
    }, select: { id: true } }) !== null;
}

async function readArtifactAccessFactsBatchInTx(tx: Tx, artifactIds: readonly string[], actorAccountId?: string) {
    return tx.artifact.findMany({ where: { id: { in: [...artifactIds] }, ...artifactVisibleWhere }, select: artifactAccessFactsSelect(actorAccountId) });
}

export type StoredArtifactAccessFacts = Awaited<ReturnType<typeof readArtifactAccessFactsBatchInTx>>[number];
export type ArtifactAccessFacts = StoredArtifactAudienceFacts & Readonly<{ sourceReaderAccounts: readonly ArtifactSourceReader[]; hostedDeploymentContent?: true; sourceOwnsVersionContent?: true; folderPath?: ArtifactSharedFolderPath; teamCredentialsRefused?: ReadonlyMap<string, TeamCredentialRefusal> }>;

/** Artifact ownership is an XOR persisted on the row, not a creator or grant fact. */
export type ArtifactAccess = Readonly<{
    owner: ArtifactOwnerV1;
    ownerAccountId: string | null;
    level: ArtifactCallerAccessV1;
    encryptionMode: 'plain' | 'e2ee' | null;
    /** Only the Account owner or a Team manager controls the resource audience. */
    canManageGrants: boolean;
    /** A Team manager, never a content grant, may delete a Team-owned Artifact. */
    canDelete: boolean;
}>;

export function resolveArtifactOwnerFromFacts(row: Pick<StoredArtifactAudienceFacts, 'accountId' | 'ownerTeamId'>): ArtifactOwnerV1 | null {
    if (row.accountId !== null && row.ownerTeamId === null) return { kind: 'account', accountId: row.accountId };
    if (row.accountId === null && row.ownerTeamId !== null) return { kind: 'team', teamId: row.ownerTeamId };
    return null;
}

function resolveArtifactTeamEncryptionMode(row: Pick<StoredArtifactAudienceFacts, 'teamEncryptionMode'>): 'plain' | 'e2ee' | null {
    return row.teamEncryptionMode === 'plain' || row.teamEncryptionMode === 'e2ee' ? row.teamEncryptionMode : null;
}

function resolveArtifactOwnerTeamMembership(row: Pick<StoredArtifactAudienceFacts, 'ownerTeam'>, actorAccountId: string) {
    const team = row.ownerTeam;
    const membership = team?.memberships.find(member => member.accountId === actorAccountId);
    if (!team || !membership) return null;
    const capabilities = resolveArtifactOwnerTeamCapabilities(team, membership);
    return capabilities ? { membership, capabilities } : null;
}

function isArtifactOwnerTeamMemberEligible(team: NonNullable<StoredArtifactAudienceFacts['ownerTeam']>,
    membership: NonNullable<StoredArtifactAudienceFacts['ownerTeam']>['memberships'][number]) {
    return isTeamPrincipalRoleV1(membership.role as TeamRoleV1)
        && isEffectiveTeamMembership({ accountStatus: membership.account.status, membershipStatus: membership.status,
            teamArchivedAt: team.archivedAt });
}

function resolveArtifactOwnerTeamCapabilities(team: NonNullable<StoredArtifactAudienceFacts['ownerTeam']>,
    membership: NonNullable<StoredArtifactAudienceFacts['ownerTeam']>['memberships'][number]) {
    if (!isArtifactOwnerTeamMemberEligible(team, membership)) return null;
    return resolveTeamMembershipCapabilitiesV1({ accountStatus: membership.account.status,
        membership: { role: membership.role, status: membership.status }, teamArchivedAt: team.archivedAt });
}

function resolveArtifactOwnerTeamRecipients(team: StoredArtifactAudienceFacts['ownerTeam']) {
    return team?.memberships.flatMap(member => {
        const capabilities = resolveArtifactOwnerTeamCapabilities(team, member);
        return capabilities ? [{ accountId: member.accountId, canReadProvenance: capabilities.manageSettings }] : [];
    }) ?? [];
}

/** All recipients of the Team owner are ordinary active Team principals; grants add readers. */
export function resolveArtifactAudienceFromFacts(row: ArtifactAccessFacts, admittingKindWrite = false): string[] {
    const owner = resolveArtifactOwnerFromFacts(row);
    if (!owner) return [];
    if (row.kind === DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1) {
        return row.sourceOwnsVersionContent
            ? row.sourceReaderAccounts.filter(reader => reader.account.status === 'active').map(reader => reader.accountId)
            : owner.kind === 'account' ? [owner.accountId] : [];
    }
    if (owner.kind === 'account') return resolveResourceGrantAudienceFromFacts(artifactGrantFacts(row, admittingKindWrite));
    const team = row.ownerTeam;
    if (!team) return [];
    const audience = new Set(team.memberships.filter(member => isArtifactOwnerTeamMemberEligible(team, member))
        .map(member => member.accountId));
    for (const accountId of resolveResourceGrantContributedAudienceLevelsFromFacts(
        artifactGrantContributionFacts(row, admittingKindWrite)).keys()) audience.add(accountId);
    return [...audience].sort();
}

function canManagePersonalArtifactGrants(level: ArtifactCallerAccessV1): boolean {
    return level === 'owner' || level === 'admin';
}

/** The managing audience receives private provenance custody during Artifact envelope preparation. */
export function resolveArtifactProvenanceRecipientAccountIdsFromFacts(row: ArtifactAccessFacts): ReadonlySet<string> {
    const owner = resolveArtifactOwnerFromFacts(row);
    if (!owner || row.kind === DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1) return new Set();
    if (owner.kind === 'account') return new Set([...resolveResourceGrantAudienceLevelsFromFacts(artifactGrantFacts(row))]
        .filter(([, level]) => canManagePersonalArtifactGrants(level)).map(([accountId]) => accountId));
    return new Set(resolveArtifactOwnerTeamRecipients(row.ownerTeam)
        .filter(recipient => recipient.canReadProvenance).map(recipient => recipient.accountId));
}

/** The caller's own view of a row and its folders, without the Teams that refuse their credential. */
function withoutRefusedArtifactGrants(row: ArtifactAccessFacts): ArtifactAccessFacts {
    const refused = row.teamCredentialsRefused;
    if (!refused) return row;
    return { ...row, grants: withoutRefusedTeamGrants(row.grants, refused),
        ...(row.folderPath ? { folderPath: withoutRefusedFolderGrants(row.folderPath, refused) } : {}) };
}

/** One owner decision for every Artifact reader; generic resource grants remain content-only. */
export function resolveArtifactAccessFromFacts(facts: ArtifactAccessFacts, actorAccountId: string): ArtifactAccess | null {
    const row = withoutRefusedArtifactGrants(facts);
    const owner = resolveArtifactOwnerFromFacts(row);
    if (!owner) return null;
    if (row.kind === DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1) {
        const author = owner.kind === 'account' && owner.accountId === actorAccountId;
        if (row.sourceOwnsVersionContent
            ? !row.sourceReaderAccounts.some(reader => reader.accountId === actorAccountId && reader.account.status === 'active')
            : !author) return null;
        return {
            owner, ownerAccountId: owner.kind === 'account' ? owner.accountId : null,
            level: author ? 'owner' : 'view',
            encryptionMode: owner.kind === 'account' ? artifactGrantFacts(row).encryptionMode : resolveArtifactTeamEncryptionMode(row),
            canManageGrants: false, canDelete: author && !row.sourceOwnsVersionContent,
        };
    }
    if (owner.kind === 'account') {
        const access = resolveResourceGrantAccessFromFacts(artifactGrantFacts(row), actorAccountId);
        return access ? { owner, ownerAccountId: owner.accountId, level: access.level, encryptionMode: access.encryptionMode,
            canManageGrants: canManagePersonalArtifactGrants(access.level), canDelete: access.level === 'owner' } : null;
    }
    const membership = row.teamCredentialsRefused?.has(owner.teamId) ? null : resolveArtifactOwnerTeamMembership(row, actorAccountId);
    const contributed = resolveResourceGrantContributedAccessFromFacts(artifactGrantContributionFacts(row), actorAccountId);
    if (!membership && !contributed) return null;
    const manager = membership?.capabilities.manageSettings === true;
    const level = manager ? 'admin' : row.ownerTeam?.archivedAt ? 'view' : contributed?.level ?? 'view';
    return { owner, ownerAccountId: null, level, encryptionMode: resolveArtifactTeamEncryptionMode(row),
        canManageGrants: manager, canDelete: manager };
}

/** The caller's own Team, owning or sharing this Artifact, that opens it once they use its sign-in. */
export function resolveArtifactSignInTeamIdFromFacts(row: ArtifactAccessFacts, actorAccountId: string): string | undefined {
    return findSignInTeamId(row.teamCredentialsRefused, teamCredentialsRefused => resolveArtifactAccessFromFacts({ ...row, teamCredentialsRefused }, actorAccountId));
}

/**
 * The Teams that may see Runs of a Team's Artifact and have the caller as a member, not a guest: its owner and
 * those it is shared with directly. A folder's Teams reach the Artifact but not its Runs, so they aren't named.
 */
export function resolveArtifactMemberTeamIdsFromFacts(row: ArtifactAccessFacts, actorAccountId: string): string[] {
    const owner = resolveArtifactOwnerFromFacts(row);
    if (owner?.kind !== 'team') return [];
    return [...(!row.teamCredentialsRefused?.has(owner.teamId) && resolveArtifactOwnerTeamMembership(row, actorAccountId) ? [owner.teamId] : []),
        ...resolveResourceGrantTeamIdsFromFacts(projectResourceGrantRows(withoutRefusedArtifactGrants(row).grants), actorAccountId)];
}

/** Link receipt custody uses this same folder enrichment before adding Source readers. */
export async function withArtifactFoldersInTx<T extends Pick<StoredArtifactAudienceFacts, 'sharedFolderId'>>(tx: Tx, rows: readonly T[],
    membershipAccounts?: string | readonly string[], admittedPath?: ArtifactSharedFolderPath) {
    const folders = admittedPath ? new Map([[admittedPath[0].id, admittedPath]])
        : await readArtifactSharedFolderPathsInTx(tx, rows.flatMap(row => row.sharedFolderId === null ? [] : [row.sharedFolderId]), membershipAccounts);
    return rows.map(row => ({ ...row, folderPath: row.sharedFolderId === null ? undefined : folders.get(row.sharedFolderId) }));
}

/** Either exact key channel may require the Account's retained X-Wing binding. */
export function artifactEnvelopeUsesAccountRecipient(key: Readonly<{
    encryptedDataKey: Uint8Array;
    encryptedProvenanceDataKey?: Uint8Array | null;
}>): boolean {
    return readEncryptedDataKeyEnvelopeV1Tag(key.encryptedDataKey) === ENCRYPTED_DATA_KEY_OTHER_TAG
        || (key.encryptedProvenanceDataKey != null
            && readEncryptedDataKeyEnvelopeV1Tag(key.encryptedProvenanceDataKey) === ENCRYPTED_DATA_KEY_OTHER_TAG);
}

/**
 * Qualify the caller's credential for each of their Teams that owns or shares these rows, from retained
 * membership facts. This can also run on an audience capture that has already loaded every recipient.
 */
export async function qualifyArtifactTeamOwnerRowsInTx<Row extends StoredArtifactAudienceFacts & Pick<ArtifactAccessFacts, 'folderPath'>>(
    tx: Tx, rows: readonly Row[], actorAccountId?: string, authentication?: SessionAccessAuthentication,
): Promise<Array<Row & Pick<ArtifactAccessFacts, 'teamCredentialsRefused'>>> {
    if (!actorAccountId) return [...rows];
    const teamCredentialsRefused = await readRefusedTeamCredentialsInTx(tx, { accountId: actorAccountId,
        authentication: authentication ?? backgroundDeliveryAuthentication(),
        teams: rows.filter(row => row.accountId !== actorAccountId).flatMap(row => [
            ...(row.ownerTeam?.memberships.some(member => member.accountId === actorAccountId) ? [row.ownerTeam] : []),
            // Server-side work that brings no request credential keeps what a Team shares; its own Artifacts stay closed.
            ...(authentication === undefined ? [] : resourceGrantCallerTeams(
                [...row.grants, ...(row.folderPath ?? []).flatMap(folder => folder.grants)], actorAccountId)),
        ]) });
    return teamCredentialsRefused.size === 0 ? [...rows] : rows.map(row => ({ ...row, teamCredentialsRefused }));
}

/** Every Artifact grant consumer receives membership and ancestry from the same batch. */
export async function withArtifactAccessFactsInTx<T extends StoredArtifactAudienceFacts & { dataEncryptionKey?: Uint8Array;
    keyEnvelopes?: readonly Readonly<{ recipientAccountId: string; encryptedDataKey: Uint8Array; encryptedProvenanceDataKey?: Uint8Array | null }>[] }>(
    tx: Tx, rows: readonly T[], actorAccountId?: string, projectSourceId?: string, audienceAccountIds?: readonly string[],
    authentication?: SessionAccessAuthentication,
    admittedPath?: ArtifactSharedFolderPath,
) {
    const enriched = await withArtifactFoldersInTx(tx, rows, actorAccountId ?? audienceAccountIds, admittedPath);
    // Source readers are only looked up for a caller nothing else admits, so the sign-in is asked first.
    const callerRows = await qualifyArtifactTeamOwnerRowsInTx(tx, enriched, actorAccountId, authentication);
    const qualified = await withArtifactSourceReadersInTx(tx, callerRows, actorAccountId, projectSourceId, authentication);
    const admitted: Array<(typeof qualified)[number] & { currentRecipient?: CurrentAccountResourceRecipient }> = qualified;
    if (!actorAccountId || !admitted.some(row => row.accountId !== actorAccountId
        && row.keyEnvelopes?.some(key => key.recipientAccountId === actorAccountId && artifactEnvelopeUsesAccountRecipient(key))
        && resolveArtifactAccessFromFacts(row, actorAccountId))) return admitted;
    const currentRecipient = (await readCurrentAccountResourceRecipientsInTx(tx, [actorAccountId])).get(actorAccountId);
    return currentRecipient ? admitted.map(row => ({ ...row, currentRecipient })) : admitted;
}

/** What a stored grant contributes; a reader that qualifies Teams elsewhere need not load their sign-in policy. */
type ArtifactGrantContributionRow = Pick<ArtifactAccessFacts['grants'][number], 'principalKind' | 'accessLevel' | 'accountId' | 'account' | 'teamId' | 'teamGroupId'>
    & Readonly<{ team: ResourceGrantAccessFacts['teamGrants'][number]['team'] | null; teamGroup: ResourceGrantAccessFacts['groupGrants'][number]['teamGroup'] | null }>;
type ArtifactGrantContributions = Pick<StoredArtifactAudienceFacts, 'accountId' | 'kind'> & Readonly<{ grants: readonly ArtifactGrantContributionRow[] }>;

export function artifactGrantContributionFacts(row: ArtifactGrantContributions & Pick<ArtifactAccessFacts, 'sourceReaderAccounts' | 'folderPath'>,
    admittingKindWrite = false): Pick<ResourceGrantAccessFacts, 'accountGrants' | 'teamGrants' | 'groupGrants'> {
    const grants = projectResourceGrantRows(row.grants);
    const inherited = inheritedArtifactGrantFacts(row, admittingKindWrite);
    return {
        accountGrants: [...grants.accountGrants, ...inherited.accountGrants, ...row.sourceReaderAccounts.map(reader => ({ ...reader, accessLevel: 'view' as const }))],
        teamGrants: [...grants.teamGrants, ...inherited.teamGrants], groupGrants: [...grants.groupGrants, ...inherited.groupGrants] };
}

/** Legacy generic grant consumers are Account-owner only; Team admission uses resolveArtifactAccessFromFacts. */
export function artifactGrantFacts(row: ArtifactGrantContributions & Pick<StoredArtifactAudienceFacts, 'account'> & Pick<ArtifactAccessFacts, 'sourceReaderAccounts' | 'hostedDeploymentContent' | 'folderPath'>,
    admittingKindWrite = false): ResourceGrantAccessFacts {
    if (row.accountId === null) throw new Error('Team-owned Artifact requires Artifact access resolution');
    const mode = row.account ? resolveEffectiveAccountEncryptionModeFromAccountRow(row.account) : null;
    return { ownerAccountId: row.accountId, encryptionMode: mode?.status === 'ready' ? row.hostedDeploymentContent ? 'plain' : mode.mode : null,
        ...artifactGrantContributionFacts(row, admittingKindWrite) };
}

type ArtifactWithFolderGrants = Pick<StoredArtifactAudienceFacts, 'accountId' | 'kind'> & Pick<ArtifactAccessFacts, 'folderPath'>;

function inheritedArtifactGrantFacts(row: ArtifactWithFolderGrants, admittingKindWrite = false) {
    return artifactFolderInheritedGrants(admittingKindWrite || artifactKindAllowsFolderInheritance(row.kind) ? row.folderPath : undefined);
}

/** An inspection exposes the strongest admitted inherited reader without exposing folder identities. */
export function resolveArtifactInheritedAudienceAccessFromFacts(row: ArtifactWithFolderGrants): ResourceContributedAccessLevelV1 | undefined {
    if (!row.folderPath || row.accountId === null) return undefined;
    const levels = resolveResourceGrantAudienceLevelsFromFacts({ ownerAccountId: row.accountId, encryptionMode: null,
        ...inheritedArtifactGrantFacts(row),
    });
    let strongest: ResourceContributedAccessLevelV1 | undefined;
    for (const level of levels.values()) {
        if (level !== 'owner' && (strongest === undefined || hasResourceAccessLevelV1(level, strongest))) strongest = level;
    }
    return strongest;
}

/** The facts that decide whether anyone besides its owner can write, or has written, an Artifact. */
export const artifactForeignWriteFactsSelect = { id: true, kind: true, accountId: true, sharedFolderId: true, writtenByOthers: true,
    grants: { select: { accessLevel: true } } } as const;
type ArtifactForeignWriteFacts = Readonly<{ id: string; kind: string | null; accountId: string | null; sharedFolderId: string | null;
    writtenByOthers: boolean; grants: readonly Readonly<{ accessLevel: ResourceContributedAccessLevelV1 }>[] }>;

/**
 * A Team or group grant counts as it stands, whoever its members are today: joining a Team writes no Artifact, so a
 * decision that depends on this one could not react to a later member.
 */
export async function artifactsWithForeignWritersInTx(tx: Tx, rows: readonly ArtifactForeignWriteFacts[]): Promise<ReadonlySet<string>> {
    return new Set((await withArtifactFoldersInTx(tx, rows)).filter(artifactFactsAllowForeignWrites).map(row => row.id));
}

/** The same decision on facts a caller already loaded with every grant and its folder path. */
export function artifactFactsAllowForeignWrites(row: Readonly<Pick<ArtifactForeignWriteFacts, 'accountId' | 'kind' | 'writtenByOthers' | 'grants'>
    & Pick<ArtifactAccessFacts, 'folderPath'>>): boolean {
    const inherited = inheritedArtifactGrantFacts(row);
    return artifactAudienceAllowsForeignWritesV1({ access: 'owner', writtenByOthers: row.writtenByOthers, grants: [...row.grants,
        ...inherited.accountGrants.filter(grant => grant.accountId !== row.accountId), ...inherited.teamGrants, ...inherited.groupGrants] });
}

/** The Team roles that decide what their Team owns, as the membership capability owner maps them. */
const artifactOwnerTeamManagerRoles = () => TEAM_PRINCIPAL_ROLES_V1.filter(role => resolveTeamMembershipCapabilitiesV1({
    accountStatus: 'active', membership: { role, status: 'active' }, teamArchivedAt: null,
}).manageSettings);

export function artifactOwningTeamIdsSql(actorAccountId: string, managersOnly = false, correlated = false): ReturnType<typeof prismaRuntime.sql> {
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    const identifier = (name: string) => prismaRuntime.raw(provider === 'mysql'
        ? `\`${name.replaceAll('`', '``')}\`` : `"${name.replaceAll('"', '""')}"`);
    const column = (alias: string, name: string) => prismaRuntime.sql`${identifier(alias)}.${identifier(name)}`;
    const teamMembership = resourceGrantMembershipSqlPredicate({ actorAccountId,
        membershipAlias: 'm', accountAlias: 'c', teamAlias: 't', principal: 'team' });
    const manager = managersOnly ? prismaRuntime.sql` AND ${column('m', 'role')} IN (${prismaRuntime.join(artifactOwnerTeamManagerRoles().map(role =>
        provider === 'postgres' || provider === 'pglite' ? prismaRuntime.sql`CAST(${role} AS ${identifier('TeamRole')})` : prismaRuntime.sql`${role}`))})`
        : prismaRuntime.empty;
    return prismaRuntime.sql`
        SELECT ${column('m', 'teamId')} FROM ${identifier('TeamMembership')} m
        JOIN ${identifier('Account')} c ON ${column('c', 'id')} = ${column('m', 'accountId')}
        JOIN ${identifier('Team')} t ON ${column('t', 'id')} = ${column('m', 'teamId')}
        WHERE ${teamMembership}${manager}
            ${correlated ? prismaRuntime.sql`AND ${column('m', 'teamId')} = ${column('a', 'ownerTeamId')}` : prismaRuntime.empty}`;
}

export function artifactTeamOwnerMembershipSqlPredicate(actorAccountId: string, managersOnly = false): ReturnType<typeof prismaRuntime.sql> {
    return prismaRuntime.sql`EXISTS (${artifactOwningTeamIdsSql(actorAccountId, managersOnly, true)})`;
}

export function artifactAccessSqlPredicate(actorAccountId: string, admittedFolder?: ArtifactSharedFolderPath): ReturnType<typeof prismaRuntime.sql> {
    const direct = resourceGrantAccessSqlPredicate({ actorAccountId, resourceTablePrefix: 'Artifact', resourceIdColumn: 'artifactId' });
    const teamOwned = artifactTeamOwnerMembershipSqlPredicate(actorAccountId);
    return prismaRuntime.sql`(${direct} OR ${teamOwned} OR ${artifactFolderAccessSqlPredicate(actorAccountId, admittedFolder)})`;
}

/** Admit an exact identity set through the same live grant and Artifact lifecycle predicates. */
export async function readAccessibleArtifactIdsInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; artifactIds: readonly string[]; authentication?: SessionAccessAuthentication;
}>): Promise<ReadonlySet<string>> {
    const mysql = getDbProviderFromEnv(process.env, 'postgres') === 'mysql';
    const identifier = (name: string) => prismaRuntime.raw(mysql ? `\`${name}\`` : `"${name}"`);
    const access = resourceGrantAccessSqlPredicate({ actorAccountId: input.actorAccountId,
        resourceTablePrefix: 'Artifact', resourceIdColumn: 'artifactId' });
    const companion = artifactFolderAccessSqlPredicate(input.actorAccountId);
    // A request's own Artifacts need no more; whatever a Team shares may ask for that Team's sign-in.
    const admittedBySql = input.authentication ? prismaRuntime.sql`a.${identifier('accountId')} = ${input.actorAccountId}`
        : prismaRuntime.sql`(${access} OR ${companion})`;
    const admitted = new Set<string>();
    for (const ids of portableQueryChunks({ values: [...new Set(input.artifactIds)], bindingsPerValue: 1,
        fixedBindings: access.values.length + companion.values.length })) {
        const rows = await tx.$queryRaw<Array<{ id: string }>>(prismaRuntime.sql`
            SELECT a.${identifier('id')} FROM ${identifier('Artifact')} a
            WHERE a.${identifier('id')} IN (${prismaRuntime.join([...ids])})
                AND a.${identifier('deletedAt')} IS NULL
                AND a.${identifier('accountId')} IS NOT NULL
                AND ${prismaRuntime.raw(artifactOrdinarySqlPredicate(mysql))} AND ${admittedBySql}`);
        for (const row of rows) admitted.add(row.id);
    }
    const missing = [...new Set(input.artifactIds)].filter(id => !admitted.has(id));
    const rows: StoredArtifactAccessFacts[] = [];
    for (const ids of portableQueryChunks({ values: missing, bindingsPerValue: 1, fixedBindings: 1 })) {
        rows.push(...await tx.artifact.findMany({ where: { id: { in: [...ids] }, ...artifactVisibleWhere },
            select: artifactAccessFactsSelect(input.actorAccountId) }));
    }
    for (const row of await withArtifactAccessFactsInTx(tx, rows, input.actorAccountId, undefined, undefined, input.authentication)) {
        if (resolveArtifactAccessFromFacts(row, input.actorAccountId)) admitted.add(row.id);
    }
    return admitted;
}

/** Rows without direct grants, folder membership, or Project Source custody only need owner identity. */
export function isUnsharedArtifactRow(row: Readonly<{ sharedFolderId: string | null; kind: string | null; grantCount?: number }>): boolean {
    return row.sharedFolderId === null && (row.grantCount ?? 0) === 0 && !isProjectSourceContentStoredKind(row.kind);
}

/**
 * Hint writes use the owner fence and read Account currentness separately.
 * Artifacts without grants, folder membership, or Project Source custody only need owner identity.
 */
export async function readArtifactHintAccessFactsInTx(tx: Tx, artifactIds: readonly string[], admittingKindWrite = false) {
    const unshared = new Map<string, string[]>();
    for (const ids of portableQueryChunks({ values: artifactIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.artifact.findMany({
            where: { id: { in: [...ids] }, ...artifactVisibleWhere, sharedFolderId: null, grants: { none: {} } },
            select: { id: true, accountId: true, kind: true, sharedFolderId: true },
        });
        for (const row of rows) {
            if (row.accountId !== null && isUnsharedArtifactRow(row)) unshared.set(row.id, [row.accountId]);
        }
    }
    const remaining = artifactIds.filter(id => !unshared.has(id));
    if (remaining.length === 0) return unshared;
    const shared = new Map((await readArtifactHintSharedFactsInTx(tx, remaining))
        .map(row => [row.id, resolveArtifactAudienceFromFacts(row, admittingKindWrite)]));
    return new Map([...unshared, ...shared]);
}

/** After the parent lock, the access and publication decisions share the same full audience. */
export async function readArtifactHintSharedFactsInTx(tx: Tx, artifactIds: readonly string[]) {
    const rows: StoredArtifactAccessFacts[] = [];
    for (const ids of portableQueryChunks({ values: [...new Set(artifactIds)], bindingsPerValue: 1, fixedBindings: 0 })) {
        rows.push(...await readArtifactAccessFactsBatchInTx(tx, ids));
    }
    return withArtifactAccessFactsInTx(tx, rows);
}

/** Artifact storage only; access policy never loads an Artifact body or content key. */
export const artifactGrantStorageAdapter: ResourceGrantStorageAdapter = {
    async readAccessFactsBatchInTx(tx, artifactIds, actorAccountId) {
        const rows: StoredArtifactAccessFacts[] = [];
        for (const ids of portableQueryChunks({ values: [...new Set(artifactIds)], bindingsPerValue: 1,
            fixedBindings: actorAccountId === undefined ? 0 : 3 })) {
            rows.push(...await readArtifactAccessFactsBatchInTx(tx, ids, actorAccountId));
        }
        return new Map((await withArtifactAccessFactsInTx(tx, rows, actorAccountId)).flatMap(row => row.accountId === null ? [] : [[row.id, artifactGrantFacts(row)] as const]));
    },
    async readAccessFactsInTx(tx, artifactId, actorAccountId) {
        return (await artifactGrantStorageAdapter.readAccessFactsBatchInTx(tx, [artifactId], actorAccountId)).get(artifactId) ?? null;
    },
};
