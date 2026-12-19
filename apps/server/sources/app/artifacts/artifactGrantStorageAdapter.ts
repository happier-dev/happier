import { ENCRYPTED_DATA_KEY_OTHER_TAG, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { readCurrentAccountResourceRecipientsInTx, type CurrentAccountResourceRecipient } from '@/app/encryption/accountContentKeyAdmission';
import { projectResourceGrantRows, resourceGrantArmWheres } from '@/app/teams/resourceGrantAccess';
import { hasResourceAccessLevelV1, type ResourceContributedAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { artifactAudienceAllowsForeignWritesV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { TEAM_PRINCIPAL_ROLES_V1 } from '@happier-dev/protocol/teams';
import type { Tx } from '@/storage/inTx';
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import { resourceGrantAccessSqlPredicate, resourceGrantRelationsSelect, resolveResourceGrantAccessFromFacts, resolveResourceGrantAudienceFromFacts, resolveResourceGrantAudienceLevelsFromFacts, type ResourceGrantAccessFacts, type ResourceGrantStorageAdapter } from '@/app/teams/resourceGrantAccess';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { artifactOrdinarySqlPredicate, artifactVisibleWhere } from './artifactClassification';
import { isProjectSourceContentStoredKind } from '@/app/projects/sources/projectSourceContentReferences';
import { withArtifactSourceReadersInTx, type ArtifactSourceReader } from './artifactSourceReaders';
import { artifactKindAllowsFolderInheritance } from './artifactFolderKindPolicy';
import { artifactFolderAccessSqlPredicate, artifactFolderInheritedGrants, readArtifactSharedFolderPathsInTx, type ArtifactSharedFolderPath } from './artifactSharedFolderStorage';

export function artifactAccessFactsSelect(actorAccountId?: string | readonly string[]) {
    return { ...artifactAudienceFactsSelect(actorAccountId), account: { select: { encryptionMode: true } } } as const;
}

function artifactAudienceFactsSelect(actorAccountId?: string | readonly string[]) {
    return { id: true, kind: true, accountId: true, sharedFolderId: true, ...resourceGrantRelationsSelect(actorAccountId) } as const;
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
    admittingKindWrite = false,
): Promise<Map<string, ArtifactPublicationAudience>> {
    const uniqueIds = [...new Set(artifactIds)];
    const result = new Map<string, ArtifactPublicationAudience>();
    if (uniqueIds.length === 0) return result;
    const rows: StoredArtifactAudienceFacts[] = [];
    for (const ids of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        rows.push(...await tx.artifact.findMany({
            where: { id: { in: [...ids] }, ...artifactVisibleWhere },
            select: artifactAudienceFactsSelect(),
        }));
    }
    const enrichedRows: StoredArtifactAudienceFacts[] = [];
    for (const row of rows) {
        if (row.sharedFolderId === null && !isProjectSourceContentStoredKind(row.kind)) {
            result.set(row.id, {
                accountIds: row.grants.length === 0 ? [row.accountId]
                    : resolveResourceGrantAudienceFromFacts(artifactGrantFacts({ ...row, sourceReaderAccounts: [] })),
                ownerAccountId: row.accountId,
                ordinaryAudience: { accountId: row.accountId, kind: row.kind },
            });
        } else {
            enrichedRows.push(row);
        }
    }
    if (enrichedRows.length > 0) {
        for (const facts of await withArtifactAccessFactsInTx(tx, enrichedRows)) {
            result.set(facts.id, {
                accountIds: resolveResourceGrantAudienceFromFacts(artifactGrantFacts(facts, admittingKindWrite)),
                ownerAccountId: facts.accountId,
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
    if (row.sharedFolderId === null && !isProjectSourceContentStoredKind(row.kind)) {
        return {
            accountIds: row.grants.length === 0 ? [row.accountId]
                : resolveResourceGrantAudienceFromFacts(artifactGrantFacts({ ...row, sourceReaderAccounts: [] })),
            ownerAccountId: row.accountId,
            ordinaryAudience: { accountId: row.accountId, kind: row.kind },
        };
    }
    const [facts] = await withArtifactAccessFactsInTx(tx, [row]);
    // The same fence covers still-inactive folder grants which a kind write can restore.
    return { accountIds: resolveResourceGrantAudienceFromFacts(artifactGrantFacts(facts!, admittingKindWrite)), ownerAccountId: row.accountId };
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
export type ArtifactAccessFacts = StoredArtifactAccessFacts & Readonly<{ sourceReaderAccounts: readonly ArtifactSourceReader[]; hostedDeploymentContent?: true; folderPath?: ArtifactSharedFolderPath }>;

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

/** Every Artifact grant consumer receives membership and ancestry from the same batch. */
export async function withArtifactAccessFactsInTx<T extends StoredArtifactAudienceFacts & { dataEncryptionKey?: Uint8Array;
    keyEnvelopes?: readonly Readonly<{ recipientAccountId: string; encryptedDataKey: Uint8Array; encryptedProvenanceDataKey?: Uint8Array | null }>[] }>(
    tx: Tx, rows: readonly T[], actorAccountId?: string, projectSourceId?: string, audienceAccountIds?: readonly string[],
    admittedPath?: ArtifactSharedFolderPath,
) {
    const enriched = await withArtifactFoldersInTx(tx, rows, actorAccountId ?? audienceAccountIds, admittedPath);
    const rowsWithReaders = await withArtifactSourceReadersInTx(tx, enriched, actorAccountId, projectSourceId);
    const admitted: Array<(typeof rowsWithReaders)[number] & { currentRecipient?: CurrentAccountResourceRecipient }> = rowsWithReaders;
    if (!actorAccountId || !admitted.some(row => row.accountId !== actorAccountId
        && row.keyEnvelopes?.some(key => key.recipientAccountId === actorAccountId && artifactEnvelopeUsesAccountRecipient(key))
        && resolveResourceGrantAccessFromFacts(artifactGrantFacts(row), actorAccountId))) return admitted;
    const currentRecipient = (await readCurrentAccountResourceRecipientsInTx(tx, [actorAccountId])).get(actorAccountId);
    return currentRecipient ? admitted.map(row => ({ ...row, currentRecipient })) : admitted;
}

export function artifactGrantFacts(row: Omit<StoredArtifactAudienceFacts, 'sharedFolderId'> & Pick<ArtifactAccessFacts, 'sourceReaderAccounts' | 'hostedDeploymentContent' | 'folderPath'>, admittingKindWrite = false): ResourceGrantAccessFacts {
    const mode = row.account ? resolveEffectiveAccountEncryptionModeFromAccountRow(row.account) : null;
    const grants = projectResourceGrantRows(row.grants);
    const inherited = inheritedArtifactGrantFacts(row, admittingKindWrite);
    return { ownerAccountId: row.accountId, encryptionMode: mode?.status === 'ready' ? row.hostedDeploymentContent ? 'plain' : mode.mode : null,
        accountGrants: [...grants.accountGrants, ...inherited.accountGrants, ...row.sourceReaderAccounts.map(reader => ({ ...reader, accessLevel: 'view' as const }))],
        teamGrants: [...grants.teamGrants, ...inherited.teamGrants], groupGrants: [...grants.groupGrants, ...inherited.groupGrants] };
}

type ArtifactWithFolderGrants = Pick<StoredArtifactAudienceFacts, 'accountId' | 'kind'> & Pick<ArtifactAccessFacts, 'folderPath'>;

function inheritedArtifactGrantFacts(row: ArtifactWithFolderGrants, admittingKindWrite = false) {
    return artifactFolderInheritedGrants(admittingKindWrite || artifactKindAllowsFolderInheritance(row.kind) ? row.folderPath : undefined);
}

/** An inspection exposes the strongest admitted inherited reader without exposing folder identities. */
export function resolveArtifactInheritedAudienceAccessFromFacts(row: ArtifactWithFolderGrants): ResourceContributedAccessLevelV1 | undefined {
    if (!row.folderPath) return undefined;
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
type ArtifactForeignWriteFacts = Readonly<{ id: string; kind: string | null; accountId: string; sharedFolderId: string | null;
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

export function artifactAccessSqlPredicate(actorAccountId: string, admittedFolder?: ArtifactSharedFolderPath): ReturnType<typeof prismaRuntime.sql> {
    const direct = resourceGrantAccessSqlPredicate({ actorAccountId, resourceTablePrefix: 'Artifact', resourceIdColumn: 'artifactId' });
    return prismaRuntime.sql`(${direct} OR ${artifactFolderAccessSqlPredicate(actorAccountId, admittedFolder)})`;
}

/** Admit an exact identity set through the same live grant and Artifact lifecycle predicates. */
export async function readAccessibleArtifactIdsInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; artifactIds: readonly string[];
}>): Promise<ReadonlySet<string>> {
    const mysql = getDbProviderFromEnv(process.env, 'postgres') === 'mysql';
    const identifier = (name: string) => prismaRuntime.raw(mysql ? `\`${name}\`` : `"${name}"`);
    const access = resourceGrantAccessSqlPredicate({ actorAccountId: input.actorAccountId,
        resourceTablePrefix: 'Artifact', resourceIdColumn: 'artifactId' });
    const admitted = new Set<string>();
    for (const ids of portableQueryChunks({ values: [...new Set(input.artifactIds)], bindingsPerValue: 1,
        fixedBindings: access.values.length })) {
        const rows = await tx.$queryRaw<Array<{ id: string }>>(prismaRuntime.sql`
            SELECT a.${identifier('id')} FROM ${identifier('Artifact')} a
            WHERE a.${identifier('id')} IN (${prismaRuntime.join([...ids])})
                AND a.${identifier('deletedAt')} IS NULL
                AND ${prismaRuntime.raw(artifactOrdinarySqlPredicate(mysql))} AND ${access}`);
        for (const row of rows) admitted.add(row.id);
    }
    const missing = [...new Set(input.artifactIds)].filter(id => !admitted.has(id));
    const rows: StoredArtifactAccessFacts[] = [];
    for (const ids of portableQueryChunks({ values: missing, bindingsPerValue: 1, fixedBindings: 1 })) {
        rows.push(...await tx.artifact.findMany({ where: { id: { in: [...ids] }, ...artifactVisibleWhere },
            select: artifactAccessFactsSelect(input.actorAccountId) }));
    }
    for (const row of await withArtifactAccessFactsInTx(tx, rows, input.actorAccountId)) {
        if (resolveResourceGrantAccessFromFacts(artifactGrantFacts(row), input.actorAccountId)) admitted.add(row.id);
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
    const unshared = new Map<string, ResourceGrantAccessFacts>();
    for (const ids of portableQueryChunks({ values: artifactIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.artifact.findMany({
            where: { id: { in: [...ids] }, ...artifactVisibleWhere, sharedFolderId: null, grants: { none: {} } },
            select: { id: true, accountId: true, kind: true, sharedFolderId: true },
        });
        for (const row of rows) {
            if (isUnsharedArtifactRow(row)) unshared.set(row.id, artifactGrantFacts({
                ...row, grants: [], sourceReaderAccounts: [],
            }));
        }
    }
    const remaining = artifactIds.filter(id => !unshared.has(id));
    if (remaining.length === 0) return unshared;
    const sharedRows: StoredArtifactAccessFacts[] = [];
    for (const ids of portableQueryChunks({ values: [...new Set(remaining)], bindingsPerValue: 1, fixedBindings: 0 })) {
        sharedRows.push(...await readArtifactAccessFactsBatchInTx(tx, ids));
    }
    const shared = new Map((await withArtifactAccessFactsInTx(tx, sharedRows)).map(row => [row.id, artifactGrantFacts(row, admittingKindWrite)]));
    return new Map([...unshared, ...shared]);
}

/** Artifact storage only; access policy never loads an Artifact body or content key. */
export const artifactGrantStorageAdapter: ResourceGrantStorageAdapter = {
    async readAccessFactsBatchInTx(tx, artifactIds, actorAccountId) {
        const rows: StoredArtifactAccessFacts[] = [];
        for (const ids of portableQueryChunks({ values: [...new Set(artifactIds)], bindingsPerValue: 1,
            fixedBindings: actorAccountId === undefined ? 0 : 3 })) {
            rows.push(...await readArtifactAccessFactsBatchInTx(tx, ids, actorAccountId));
        }
        return new Map((await withArtifactAccessFactsInTx(tx, rows, actorAccountId)).map(row => [row.id, artifactGrantFacts(row)]));
    },
    async readAccessFactsInTx(tx, artifactId, actorAccountId) {
        return (await artifactGrantStorageAdapter.readAccessFactsBatchInTx(tx, [artifactId], actorAccountId)).get(artifactId) ?? null;
    },
};
