import {
    assertProfileRecordContentForModeV1, ProfileRecordContentV1Schema, parseStoredProfileRecordContentV1,
    ProfileRowMutationV1Schema, type ProfileRecordContentV1, type ProfileRowMutationV1, type ProfileRowV1,
    PROFILE_RECORD_ACCOUNT_SCOPED_BLOB_KIND_V1,
    type ProfileRowsListResponseV1,
    ProfileProviderConversionMutationV1Schema, type ProfileProviderConversionMutationV1, type ProfileProviderConversionResponseV1,
    assertProfileRecordSecretMaterialPromotedV1, ProfileSecretPromotionRequiredError,
    hasChangedReadonlyProfileDefinitionV1,
    type ProfileRecordV1,
} from '@happier-dev/protocol/profiles/profileRecordV1';
import { isLegacyProfileSourcePreservingCloneV1, readEffectiveProfileSecretBindingsV1, removeProfilePreferenceReferencesV1, resolveProfileCatalogAuthorityV1 } from '@happier-dev/protocol/profiles/read';
import { prepareBuiltinProfileAttachmentV1 } from '@happier-dev/protocol/profiles/profileOperations';
import type { ArtifactSharingResourceV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import type { ProfileTransferControlV1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import type { AccountSettingsStoredContentEnvelope } from '@happier-dev/protocol/account/settings/accountSettingsStoredContentEnvelope';
import { isDeepStrictEqual } from 'node:util';
import type { Tx } from '@/storage/inTx';
import { inTx, transactionResult, type TransactionResult } from '@/storage/inTx';
import { markAccountChanged, markAccountChangesBatch } from '@/app/changes/markAccountChanged';
import { validateSavedSecretResourceReferenceSetsInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { deriveAccountEncryptionCurrentnessFromRow } from '@/app/encryption/accountContentKeyAdmission';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { openPlainAccountSettingsDbValue, PlainAccountSettingsStorageUnavailableError } from '@/app/encryption/accountSettingsStorage';
import { AccountSettingsPublicationConflict, writeAccountSettingsInTx } from '@/app/accountSettings/writeAccountSettingsInTx';
import type { TeamOperationAuthenticationContext } from '@/app/teams/actorContext';
import { PROFILE_ACCOUNT_KV_PREFIX, PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, PROFILE_TRANSFER_ACCOUNT_KV_KEY, buildProfilePhysicalKey, parseProfilePhysicalKey } from '@/app/kv/accountScopedKv';
import {
    readReservedAccountScopedKvRowInSnapshot, readReservedAccountScopedKvRowInTx, readReservedAccountScopedKvRowWithModeInTx,
    readReservedAccountScopedKvRowsWithModeInTx, captureExactReservedKvRowsInSnapshot, listReservedAccountScopedKvRowsInTx, projectEncryptedReservedAccountScopedKvWrite,
    mutateReservedAccountScopedKvRowInTx, mutateReservedAccountScopedKvRowsInTx,
    readReservedAccountScopedKvRowMutationConflict,
    type ReservedAccountScopedKvRowDomain, type ReservedAccountScopedKvRowFailure, type ReservedAccountScopedKvRowReadResult,
} from '@/app/kv/reservedAccountScopedKvRow';
import type { ProfileTransferContentV1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { profileTransferDomain, readProfileTransferControlInTx, profileTransferControlReadResponseV1 } from './profileTransferControl';
import { readArtifactsForCallerInTx, projectPlainArtifactSharingResourceV1 } from '@/app/artifacts/artifactAccessService';
import { mutateProviderConnectionsRowInTx } from '@/app/account/providers/connectionRows';
import { PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { readUserKvMutationConflict } from '@/app/kv/kvMutate';

export const profileRecordDomain: ReservedAccountScopedKvRowDomain<ProfileRecordContentV1> = {
    label: 'Profile record',
    parseStoredEnvelope: parseStoredProfileRecordContentV1,
    parseCandidateEnvelope(value) { const parsed = ProfileRecordContentV1Schema.safeParse(value); return parsed.success ? parsed.data : null; },
    assertEnvelopeForMode: assertProfileRecordContentForModeV1,
    readAccountScopedCiphertext: projectEncryptedReservedAccountScopedKvWrite(PROFILE_RECORD_ACCOUNT_SCOPED_BLOB_KIND_V1),
};

/** A reference guard has no payload in either Account mode. Only its tombstone revision exists. */
const profileReferenceGuardDomain: ReservedAccountScopedKvRowDomain<ProfileRecordContentV1> = {
    label: 'Profile reference guard', parseStoredEnvelope: () => null, parseCandidateEnvelope: () => null,
    assertEnvelopeForMode: () => { throw new Error('Profile reference guard cannot contain a payload'); },
};

export async function readProfileReferenceGuardInTx(tx: Tx, input: Readonly<{ accountId: string }>): Promise<
    Readonly<{ status: 'ready'; revision: number | 'absent' }> | ReservedAccountScopedKvRowFailure
> {
    const result = await readReservedAccountScopedKvRowInSnapshot(tx, { accountId: input.accountId,
        physicalKey: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, domain: profileReferenceGuardDomain });
    if (result.status === 'absent') return { status: 'ready', revision: 'absent' };
    if (result.status === 'deleted') return { status: 'ready', revision: result.revision };
    return result.status === 'present' ? { status: 'invalid-stored-content' } : result;
}

async function markProfileReferenceGuardChangedInTx(tx: Tx, input: Readonly<{ accountId: string; revision: number }>): ReturnType<typeof markAccountChanged> {
    return markAccountChanged(tx, { accountId: input.accountId, kind: 'account', entityId: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY,
        hint: { profiles: true, referenceGuardRevision: input.revision } });
}

export async function advanceProfileReferenceGuardInTx(tx: Tx, input: Readonly<{ accountId: string; expectedRevision: number | 'absent' }>) {
    return mutateReservedAccountScopedKvRowInTx(tx, { accountId: input.accountId, physicalKey: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY,
        expectedRevision: input.expectedRevision, envelope: null, domain: profileReferenceGuardDomain,
        markChanged: ({ tx, revision }) => markProfileReferenceGuardChangedInTx(tx, { accountId: input.accountId, revision }) });
}

export async function markProfileRowChangedInTx(tx: Tx, input: Readonly<{ accountId: string; id: string; revision: number }>): ReturnType<typeof markAccountChanged> {
    const [publication] = await markAccountChangesBatch(tx, [{ accountIds: [input.accountId], entityId: buildProfilePhysicalKey(input.id),
        hint: { profiles: true, id: input.id, revision: input.revision } }]);
    return publication!;
}

export async function readProfileRowInTx(tx: Tx, input: Readonly<{ accountId: string; id: string }>) {
    const result = await readReservedAccountScopedKvRowInSnapshot(tx, { accountId: input.accountId,
        physicalKey: buildProfilePhysicalKey(input.id), domain: profileRecordDomain });
    return projectProfileRow(input.id, result);
}

function projectProfileRow(id: string, result: ReservedAccountScopedKvRowReadResult<ProfileRecordContentV1>) {
    if (result.status === 'present') {
        if (result.envelope.t === 'plain' && result.envelope.v.id !== id) return { status: 'invalid-stored-content' as const };
        return { status: 'present' as const, revision: result.revision, content: result.envelope };
    }
    return result;
}

export async function readProfileRowWithTransferInTx(tx: Tx, input: Readonly<{ accountId: string; id: string }>) {
    const key = buildProfilePhysicalKey(input.id);
    const read = await captureExactReservedKvRowsInSnapshot(tx, input.accountId, [key, PROFILE_TRANSFER_ACCOUNT_KV_KEY]);
    return { row: projectProfileRow(input.id, read(key, profileRecordDomain)),
        transferControl: profileTransferControlReadResponseV1(read(PROFILE_TRANSFER_ACCOUNT_KV_KEY, profileTransferDomain)) };
}

function projectProfileReferenceGuardResult(
    result: ReservedAccountScopedKvRowReadResult<unknown>,
): Readonly<{ status: 'ready'; revision: number | 'absent' }> | ReservedAccountScopedKvRowFailure {
    if (result.status === 'absent') return { status: 'ready', revision: 'absent' };
    if (result.status === 'deleted') return { status: 'ready', revision: result.revision };
    return result.status === 'present' ? { status: 'invalid-stored-content' } : result;
}

export async function listProfileRowsInTx(tx: Tx, input: Readonly<{ accountId: string; cursor?: string; limit?: number }>): Promise<ProfileRowsListResponseV1> {
    const result = await listReservedAccountScopedKvRowsInTx(tx, { ...input, physicalPrefix: PROFILE_ACCOUNT_KV_PREFIX,
        domain: profileRecordDomain, diagnostics: true });
    if (result.status !== 'listed') return result;
    const companions = await readReservedAccountScopedKvRowsWithModeInTx<unknown>(tx, {
        accountId: input.accountId,
        mode: result.mode,
        items: [
            { physicalKey: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, domain: profileReferenceGuardDomain },
            { physicalKey: PROFILE_TRANSFER_ACCOUNT_KV_KEY, domain: profileTransferDomain },
        ],
    });
    const guard = projectProfileReferenceGuardResult(
        companions.get(PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY) ?? { status: 'absent' },
    );
    if (guard.status !== 'ready') return guard;
    const control = (companions.get(PROFILE_TRANSFER_ACCOUNT_KV_KEY) ?? { status: 'absent' }) as ReservedAccountScopedKvRowReadResult<ProfileTransferContentV1>;
    if (control.status !== 'present' && control.status !== 'absent' && control.status !== 'deleted') return control;
    const rows: ProfileRowV1[] = [];
    const diagnostics: Array<{ id: string; revision: number; reason: 'invalid-stored-content' }> = [];
    for (const row of result.rows) {
        const id = parseProfilePhysicalKey(row.physicalKey);
        if (id === null) return { status: 'invalid-stored-content' };
        if (row.envelope?.t === 'plain' && row.envelope.v.id !== id) {
            diagnostics.push({ id, revision: row.revision, reason: 'invalid-stored-content' });
        } else rows.push({ id, revision: row.revision, content: row.envelope });
    }
    for (const row of result.diagnostics) {
        const id = parseProfilePhysicalKey(row.physicalKey);
        if (id === null) return { status: 'invalid-stored-content' };
        diagnostics.push({ id, revision: row.revision, reason: row.reason });
    }
    return { status: 'listed', rows, nextCursor: result.nextCursor, complete: result.complete && diagnostics.length === 0,
        diagnostics, referenceGuardRevision: guard.revision, transferControl: profileTransferControlReadResponseV1(control) };
}

/** Caller holds its Account transition fence; this census performs no domain writes. */
export async function validateProfileReferenceCensusInTx(tx: Tx, input: Readonly<{
    accountId: string; referenceGuardRevision: number | 'absent'; rows: readonly Readonly<{ id: string; revision: number }>[];
    expectedAccountMode?: 'plain' | 'e2ee';
}>): Promise<Readonly<{ status: 'ready'; rows: readonly ProfileRowV1[] }> | Readonly<{ status: 'reference-conflict' }> | ReservedAccountScopedKvRowFailure> {
    const account = await tx.account.findUnique({
        where: { id: input.accountId },
        select: { encryptionMode: true, publicKey: true, contentPublicKey: true, contentPublicKeySig: true },
    });
    if (!account) return { status: 'account-not-found' };
    if (input.expectedAccountMode !== undefined && account.encryptionMode !== input.expectedAccountMode) {
        return { status: 'account-mode-mismatch' };
    }
    const currentness = deriveAccountEncryptionCurrentnessFromRow(account);
    if (currentness.status !== 'ready') {
        return { status: 'account-inconsistent', reason: currentness.reason };
    }
    const accountMode = currentness.currentness.encryptionMode;
    const guard = projectProfileReferenceGuardResult(await readReservedAccountScopedKvRowWithModeInTx(tx, {
        accountId: input.accountId,
        mode: accountMode,
        physicalKey: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY,
        domain: profileReferenceGuardDomain,
    }));
    if (guard.status !== 'ready') return guard;
    if (guard.revision !== input.referenceGuardRevision) return { status: 'reference-conflict' };
    const listed = await listReservedAccountScopedKvRowsInTx(tx, { accountId: input.accountId,
        mode: accountMode, physicalPrefix: PROFILE_ACCOUNT_KV_PREFIX, domain: profileRecordDomain });
    if (listed.status !== 'listed') return listed;
    const captured = new Map(input.rows.map(row => [row.id, row.revision]));
    if (captured.size !== input.rows.length || listed.rows.length !== captured.size) return { status: 'reference-conflict' };
    const rows: ProfileRowV1[] = [];
    for (const row of listed.rows) {
        const id = parseProfilePhysicalKey(row.physicalKey);
        if (id === null || (row.envelope?.t === 'plain' && row.envelope.v.id !== id)) return { status: 'invalid-stored-content' };
        if (captured.get(id) !== row.revision) return { status: 'reference-conflict' };
        rows.push({ id, revision: row.revision, content: row.envelope });
    }
    return { status: 'ready', rows };
}

export type ProfileRowsMutationResult = Readonly<{ status: 'updated'; rows: readonly ProfileRowV1[]; referenceGuardRevision: number; cursor: number }>
    | Readonly<{ status: 'conflict'; revision: number }> | Readonly<{ status: 'settings-conflict'; revision: number }>
    | Readonly<{ status: 'invalid-reference'; reason?: string }> | ReservedAccountScopedKvRowFailure;

type ProfileRowsMutationSuccess = Extract<ProfileRowsMutationResult, { status: 'updated' }>;
type ProfileRowsMutationInTxResult = Exclude<ProfileRowsMutationResult, { status: 'updated' }>
    | (Omit<ProfileRowsMutationSuccess, 'cursor'> & TransactionResult<ProfileRowsMutationSuccess>);

export class ProfileRowTransactionAbort extends Error {
    constructor(readonly result: Exclude<ProfileRowsMutationResult, { status: 'updated' }>) { super(result.status); this.name = 'ProfileRowTransactionAbort'; }
}

function plainProfileDestinationAuthority(accountId: string, settings: string | null, control: ProfileTransferControlV1 | null,
    admittedSettings?: AccountSettingsStoredContentEnvelope | null): boolean {
    const opened = admittedSettings === undefined ? openPlainAccountSettingsDbValue({ accountId, dbValue: settings }) : admittedSettings;
    return resolveProfileCatalogAuthorityV1({ rawSettings: opened?.t === 'plain' ? opened.v : {}, control }) === 'destination';
}

type ProfileRowsMutationInput = Readonly<{
    accountId: string; mutations: readonly ProfileRowMutationV1[]; expectedReferenceGuardRevision?: number | 'absent';
    authentication?: TeamOperationAuthenticationContext;
}>;

/** The named Provider owner reaches this same transaction only after its complete captured proof is admitted. */
async function applyProfileRowsInTx(tx: Tx, input: ProfileRowsMutationInput,
    operationOwner: 'ordinary' | 'provider-conversion',
    admittedSettings?: AccountSettingsStoredContentEnvelope | null,
): Promise<ProfileRowsMutationInTxResult> {
    const mutations = input.mutations.map(mutation => ProfileRowMutationV1Schema.parse(mutation));
    if (mutations.length === 0 || new Set(mutations.map(mutation => mutation.id)).size !== mutations.length) return { status: 'invalid-stored-content' };
    const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, input.accountId, "content", { includeSettings: true });
    if (fence.status === 'account_not_found') return { status: 'account-not-found' };
    if (fence.status === 'account_inconsistent') return { status: 'account-inconsistent', reason: fence.reason };
    const accountMode = fence.account.currentness.encryptionMode;
    const needsTransferControl = mutations.some(mutation => mutation.operation !== 'import') && accountMode === 'plain';
    const kvItemsByKey = new Map<string, Readonly<{ physicalKey: string; domain: ReservedAccountScopedKvRowDomain<unknown> }>>();
    kvItemsByKey.set(PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, {
        physicalKey: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY,
        domain: profileReferenceGuardDomain,
    });
    if (needsTransferControl) {
        kvItemsByKey.set(PROFILE_TRANSFER_ACCOUNT_KV_KEY, {
            physicalKey: PROFILE_TRANSFER_ACCOUNT_KV_KEY,
            domain: profileTransferDomain,
        });
    }
    for (const mutation of mutations) {
        if (mutation.operation === 'clone-legacy' && mutation.legacyCloneSource) {
            const key = buildProfilePhysicalKey(mutation.legacyCloneSource.id);
            if (!kvItemsByKey.has(key)) {
                kvItemsByKey.set(key, { physicalKey: key, domain: profileRecordDomain });
            }
        }
        if (mutation.operation === 'import' || mutation.operation === 'update' || mutation.operation === 'remove') {
            const key = buildProfilePhysicalKey(mutation.id);
            if (!kvItemsByKey.has(key)) {
                kvItemsByKey.set(key, { physicalKey: key, domain: profileRecordDomain });
            }
        }
    }
    const preloadedKvRows = await readReservedAccountScopedKvRowsWithModeInTx<unknown>(tx, {
        accountId: input.accountId,
        mode: accountMode,
        items: [...kvItemsByKey.values()],
    });
    if (needsTransferControl) {
        const control = (preloadedKvRows.get(PROFILE_TRANSFER_ACCOUNT_KV_KEY) ?? { status: 'absent' }) as ReservedAccountScopedKvRowReadResult<ProfileTransferContentV1>;
        if (control.status !== 'present' && control.status !== 'absent' && control.status !== 'deleted') return control;
        try {
            if (!plainProfileDestinationAuthority(input.accountId, fence.account.settings,
                control.status === 'present' && control.envelope.t === 'plain' ? control.envelope.v : null, admittedSettings)) return { status: 'invalid-stored-content' };
        } catch (error) {
            if (error instanceof PlainAccountSettingsStorageUnavailableError) return { status: 'invalid-stored-content' };
            throw error;
        }
    }
    const guard = projectProfileReferenceGuardResult(
        preloadedKvRows.get(PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY) ?? { status: 'absent' },
    );
    if (guard.status !== 'ready') return guard;
    if (input.expectedReferenceGuardRevision !== undefined && guard.revision !== input.expectedReferenceGuardRevision) {
        return { status: 'conflict', revision: guard.revision === 'absent' ? -1 : guard.revision };
    }
    const readPreloadedProfileRow = (id: string) => {
        const result = (preloadedKvRows.get(buildProfilePhysicalKey(id)) ?? { status: 'absent' }) as ReservedAccountScopedKvRowReadResult<ProfileRecordContentV1>;
        if (result.status === 'present') {
            if (result.envelope.t === 'plain' && result.envelope.v.id !== id) return { status: 'invalid-stored-content' as const };
            return { status: 'present' as const, revision: result.revision, content: result.envelope };
        }
        return result;
    };
    const neededArtifactIds = new Set<string>();
    for (const mutation of mutations) {
        if (mutation.operation === 'clone-legacy' && mutation.legacyCloneSource) {
            const source = readPreloadedProfileRow(mutation.legacyCloneSource.id);
            if (source.status === 'present') {
                const sourceArtifactId = source.content.t === 'plain'
                    ? (source.content.v.definition.kind === 'artifact' ? source.content.v.definition.artifactId : undefined)
                    : mutation.legacyCloneSource.artifactRevision?.artifactId;
                if (sourceArtifactId) neededArtifactIds.add(sourceArtifactId);
            }
        }
        const artifactId = mutation.content?.t === 'plain'
            ? (mutation.content.v.definition.kind === 'artifact' ? mutation.content.v.definition.artifactId : null)
            : mutation.artifactRevision?.artifactId;
        if (artifactId) neededArtifactIds.add(artifactId);
    }
    const preloadedArtifacts = neededArtifactIds.size > 0
        ? await readArtifactsForCallerInTx(tx, input.accountId, [...neededArtifactIds])
        : new Map<string, Awaited<ReturnType<typeof readArtifactsForCallerInTx>> extends ReadonlyMap<string, infer V> ? V : never>();
    let nextPlainSettings = accountMode === 'plain'
        ? admittedSettings === undefined ? openPlainAccountSettingsDbValue({ accountId: input.accountId, dbValue: fence.account.settings }) : admittedSettings : null;
    let settingsCleanup: ProfileRowMutationV1['settingsCleanup'];
    const savedSecretCaptures: Array<Parameters<typeof validateSavedSecretResourceReferenceSetsInTx>[1]['captures'][number]> = [];
    for (const mutation of mutations) {
        let previousDefinition: ProfileRecordV1['definition'] | undefined;
        let previousReadonlyRecord: ProfileRecordV1 | undefined;
        if (mutation.operation === 'clone-legacy') {
            const capture = mutation.legacyCloneSource;
            if (!capture) return { status: 'invalid-reference' };
            const source = readPreloadedProfileRow(capture.id);
            if (source.status === 'absent' || source.status === 'deleted') return {
                status: 'conflict', revision: source.status === 'deleted' ? source.revision : -1 };
            if (source.status !== 'present') return source;
            if (source.revision !== capture.revision) return { status: 'conflict', revision: source.revision };
            const sourceArtifactId = source.content.t === 'plain'
                ? (source.content.v.definition.kind === 'artifact' ? source.content.v.definition.artifactId : undefined)
                : capture.artifactRevision?.artifactId;
            if (source.content.t === 'plain' && Boolean(sourceArtifactId) !== Boolean(capture.artifactRevision)) return { status: 'invalid-reference' };
            const sourceArtifacts = new Map<string, ArtifactSharingResourceV1>();
            if (sourceArtifactId) {
                const artifactCapture = capture.artifactRevision;
                if (!artifactCapture || artifactCapture.artifactId !== sourceArtifactId) return { status: 'invalid-reference' };
                const artifact = preloadedArtifacts.get(sourceArtifactId);
                if (!artifact || !artifact.ok || artifact.artifact.headerVersion !== artifactCapture.headerVersion
                    || artifact.artifact.bodyVersion !== artifactCapture.bodyVersion) return { status: 'invalid-reference' };
                if (source.content.t === 'plain') {
                    const resource = projectPlainArtifactSharingResourceV1(artifact.artifact);
                    if (!resource) return { status: 'invalid-reference' };
                    sourceArtifacts.set(sourceArtifactId, resource);
                }
            }
            if (mutation.content?.t === 'plain' && (source.content.t !== 'plain'
                || !isLegacyProfileSourcePreservingCloneV1({ source: source.content.v,
                    record: mutation.content.v, artifactsById: sourceArtifacts }))) return { status: 'invalid-reference' };
        }
        if (mutation.operation === 'attach-builtin') {
            if (!mutation.settingsCleanup) return { status: 'invalid-reference' };
            if (mutation.content?.t === 'plain') {
                const prepared = prepareBuiltinProfileAttachmentV1(mutation.content.v,
                    nextPlainSettings?.t === 'plain' ? nextPlainSettings.v : {});
                if (prepared.record.enabled !== mutation.content.v.enabled) return { status: 'invalid-stored-content' };
                nextPlainSettings = { t: 'plain', v: prepared.nextSettings };
            }
        }
        if (mutation.content?.t === 'plain') {
            try { assertProfileRecordSecretMaterialPromotedV1(mutation.content.v); }
            catch (error) {
                if (error instanceof ProfileSecretPromotionRequiredError) return { status: 'invalid-reference', reason: error.code };
                throw error;
            }
        }
        if (mutation.operation === 'import' || mutation.operation === 'update') {
            const current = readPreloadedProfileRow(mutation.id);
            if (current.status === 'deleted') return { status: 'conflict', revision: current.revision };
            if (current.status === 'absent' && mutation.operation === 'update') return { status: 'conflict', revision: -1 };
            if (current.status !== 'present' && current.status !== 'absent') return current;
            if (operationOwner === 'ordinary' && mutation.operation === 'update' && current.status === 'present' && current.content.t === 'plain'
                && mutation.content?.t === 'plain') previousReadonlyRecord = current.content.v;
        }
        if (mutation.operation === 'remove') {
            const current = readPreloadedProfileRow(mutation.id);
            if (current.status !== 'present' && current.status !== 'absent' && current.status !== 'deleted') return current;
            if (current.status === 'present' && current.content.t === 'plain') previousDefinition = current.content.v.definition;
        }
        if (mutation.content?.t === 'encrypted' && mutation.artifactRevision === undefined) return { status: 'invalid-reference' };
        const artifactId = mutation.content?.t === 'plain'
            ? (mutation.content.v.definition.kind === 'artifact' ? mutation.content.v.definition.artifactId : null)
            : mutation.artifactRevision?.artifactId;
        const artifactsById = new Map<string, ArtifactSharingResourceV1>();
        if (artifactId) {
            const capture = mutation.artifactRevision;
            if (!capture) return { status: 'invalid-reference' };
            const current = preloadedArtifacts.get(artifactId);
            if (!current || !current.ok || current.artifact.headerVersion !== capture.headerVersion
                || current.artifact.bodyVersion !== capture.bodyVersion) return { status: 'invalid-reference' };
            if (mutation.content?.t === 'plain') {
                const resource = projectPlainArtifactSharingResourceV1(current.artifact);
                if (!resource) return { status: 'invalid-reference' };
                artifactsById.set(artifactId, resource);
            }
        }
        const bindings = mutation.content?.t === 'plain'
            ? readEffectiveProfileSecretBindingsV1(mutation.content.v, { artifactsById }) : undefined;
        if (bindings === null) return { status: 'invalid-reference' };
        if (previousReadonlyRecord && mutation.content?.t === 'plain'
            && hasChangedReadonlyProfileDefinitionV1(previousReadonlyRecord, mutation.content.v,
                artifactId ? artifactsById.get(artifactId) : undefined)) {
            return { status: 'invalid-reference', reason: 'profile-read-only' };
        }
        const references = bindings === undefined ? mutation.referencedSavedSecretIds : [...new Set(Object.values(bindings))];
        if (mutation.content?.t === 'plain' && !isDeepStrictEqual([...references].sort(), [...new Set(mutation.referencedSavedSecretIds)].sort())) return { status: 'invalid-reference' };
        savedSecretCaptures.push({
            references, savedSecretRevisions: mutation.savedSecretRevisions ?? [], allowPersonal: mutation.operation === 'import',
        });
        if (mutation.operation === 'remove' && nextPlainSettings?.t === 'plain') {
            const next = removeProfilePreferenceReferencesV1(nextPlainSettings.v, mutation.id, previousDefinition);
            if (!isDeepStrictEqual(next, nextPlainSettings.v) && !mutation.settingsCleanup) return { status: 'invalid-stored-content' };
            nextPlainSettings = { t: 'plain', v: next };
        }
        if (mutation.settingsCleanup) {
            if (settingsCleanup !== undefined) return { status: 'invalid-stored-content' };
            settingsCleanup = mutation.settingsCleanup;
        }
    }
    if (!await validateSavedSecretResourceReferenceSetsInTx(tx, {
        accountId: input.accountId, authentication: input.authentication, captures: savedSecretCaptures,
    })) return { status: 'invalid-reference' };
    if (settingsCleanup !== undefined && nextPlainSettings?.t === 'plain' && !isDeepStrictEqual(nextPlainSettings, settingsCleanup.nextSettings)) return { status: 'invalid-stored-content' };
    let settingsChanged = false;
    if (settingsCleanup) {
        const settings = await writeAccountSettingsInTx({ tx, accountId: input.accountId,
            authenticatedTokenEpoch: input.authentication?.authenticatedTokenEpoch,
            expectedVersion: settingsCleanup.expectedSettingsVersion, next: { kind: 'v2', content: settingsCleanup.nextSettings } });
        if (settings.status === 'version_mismatch') return { status: 'settings-conflict', revision: settings.currentVersion };
        if (settings.status !== 'success') return { status: 'invalid-stored-content' };
        settingsChanged = true;
    }
    const guardKey = PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY;
    const result = await mutateReservedAccountScopedKvRowsInTx(tx, { accountId: input.accountId, fence,
        mutations: [...mutations.map(mutation => ({ physicalKey: buildProfilePhysicalKey(mutation.id), expectedRevision: mutation.expectedRevision,
            envelope: mutation.content, domain: profileRecordDomain })),
            { physicalKey: guardKey, expectedRevision: guard.revision, envelope: null, domain: profileReferenceGuardDomain }],
        markChanged: ({ tx, physicalKey, revision }) => physicalKey === guardKey
            ? markProfileReferenceGuardChangedInTx(tx, { accountId: input.accountId, revision })
            : markProfileRowChangedInTx(tx, { accountId: input.accountId, id: parseProfilePhysicalKey(physicalKey)!, revision }),
    });
    if (result.status !== 'updated') {
        const refusal = result.status === 'conflict' ? { status: 'conflict' as const, revision: result.revision } : result;
        if (settingsChanged) throw new ProfileRowTransactionAbort(refusal);
        return refusal;
    }
    const guardRow = result.rows.find(row => row.physicalKey === guardKey)!;
    const updated = { status: 'updated' as const, referenceGuardRevision: guardRow.revision,
        rows: mutations.map(mutation => ({ id: mutation.id, revision: result.rows.find(row => row.physicalKey === buildProfilePhysicalKey(mutation.id))!.revision, content: mutation.content })) };
    return Object.assign(transactionResult(() => ({ ...updated,
        cursor: result.resolveResult().rows.find(row => row.physicalKey === guardKey)!.cursor })), updated);
}

/** Ordinary edits and S2 attachment changes preserve captured readonly definitions. */
export async function mutateProfileRowsInTx(tx: Tx, input: ProfileRowsMutationInput): Promise<ProfileRowsMutationInTxResult> {
    return applyProfileRowsInTx(tx, input, 'ordinary');
}

export async function mutateProfileRows(input: Parameters<typeof mutateProfileRowsInTx>[1]): Promise<ProfileRowsMutationResult> {
    try { return await inTx(tx => mutateProfileRowsInTx(tx, input), {
        ...(profileMutationsCaptureSharedResources(input.mutations) ? { isolationLevel: "Serializable" as const } : {}),
    }); }
    catch (error) {
        if (error instanceof ProfileRowTransactionAbort) return error.result;
        const conflict = await readReservedAccountScopedKvRowMutationConflict(error);
        if (conflict) return conflict;
        if (error instanceof AccountSettingsPublicationConflict) return error.result.status === 'version_mismatch'
            ? { status: 'settings-conflict', revision: error.result.currentVersion } : { status: 'invalid-stored-content' };
        throw error;
    }
}

/** The Account fence covers local rows; declared shared resources retain SSI. */
export function profileMutationsCaptureSharedResources(mutations: readonly ProfileRowMutationV1[]): boolean {
    return mutations.some(mutation => Boolean(mutation.artifactRevision || mutation.legacyCloneSource?.artifactRevision)
        || mutation.referencedSavedSecretIds.length > 0 || (mutation.savedSecretRevisions?.length ?? 0) > 0);
}

class ProfileProviderConversionTransactionAbort extends Error {
    constructor(readonly result: ProfileProviderConversionResponseV1) { super(result.status); }
}

/** The incumbent translation commits its Provider catalog, Settings and captured Profile batch together. */
export async function convertProfileProvidersInTx(tx: Tx, input: Readonly<{
    accountId: string; mutation: ProfileProviderConversionMutationV1; authentication?: TeamOperationAuthenticationContext;
}>): Promise<ProfileProviderConversionResponseV1> {
    const mutation = ProfileProviderConversionMutationV1Schema.parse(input.mutation);
    const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, input.accountId, "content", { includeSettings: true });
    if (fence.status === 'account_not_found') return { status: 'account-not-found' };
    if (fence.status === 'account_inconsistent') return { status: 'account-inconsistent', reason: fence.reason };
    if (fence.account.currentness.encryptionMode !== mutation.expectedAccountMode) return { status: 'account-mode-mismatch' };
    const control = await readProfileTransferControlInTx(tx, input);
    if (control.status !== 'present' && control.status !== 'absent' && control.status !== 'deleted') return control;
    const revision = control.status === 'absent' ? 'absent' : control.revision;
    if (revision !== mutation.expectedProfileTransferRevision) return { status: 'conflict', revision: revision === 'absent' ? -1 : revision };
    if (mutation.expectedAccountMode === 'plain' && mutation.mutations.length > 0) {
        try {
            if (!plainProfileDestinationAuthority(input.accountId, fence.account.settings,
                control.status === 'present' && control.envelope.t === 'plain' ? control.envelope.v : null)) return { status: 'invalid-stored-content' };
        } catch (error) {
            if (error instanceof PlainAccountSettingsStorageUnavailableError) return { status: 'invalid-stored-content' };
            throw error;
        }
    }
    const census = await validateProfileReferenceCensusInTx(tx, { accountId: input.accountId,
        expectedAccountMode: mutation.expectedAccountMode, referenceGuardRevision: mutation.expectedReferenceGuardRevision,
        rows: mutation.profileCensus });
    if (census.status !== 'ready') return census;
    const provider = await mutateProviderConnectionsRowInTx(tx, { accountId: input.accountId,
        authentication: input.authentication, ...mutation.providerMutation });
    if (provider.status === 'conflict') return { status: 'provider-conflict', revision: provider.revision };
    if (provider.status !== 'updated') return provider;
    const settings = await writeAccountSettingsInTx({ tx, accountId: input.accountId,
        authenticatedTokenEpoch: input.authentication?.authenticatedTokenEpoch,
        expectedVersion: mutation.expectedSettingsVersion, expectedProfileTransferRevision: mutation.expectedProfileTransferRevision,
        next: { kind: 'v2', content: mutation.nextSettings } });
    if (settings.status === 'version_mismatch') throw new ProfileProviderConversionTransactionAbort({ status: 'settings-conflict', revision: settings.currentVersion });
    if (settings.status === 'profile_transfer_mismatch') throw new ProfileProviderConversionTransactionAbort({ status: 'reference-conflict' });
    if (settings.status !== 'success') throw new ProfileProviderConversionTransactionAbort({ status: 'invalid-stored-content' });
    if (mutation.mutations.length === 0) return { status: 'updated', settingsVersion: settings.version, providerRevision: provider.revision,
        rows: [], referenceGuardRevision: mutation.expectedReferenceGuardRevision };
    const rows = await applyProfileRowsInTx(tx, { accountId: input.accountId, mutations: mutation.mutations,
        expectedReferenceGuardRevision: mutation.expectedReferenceGuardRevision, authentication: input.authentication }, 'provider-conversion', mutation.nextSettings);
    if (rows.status !== 'updated') throw new ProfileProviderConversionTransactionAbort(rows);
    return { status: 'updated', settingsVersion: settings.version, providerRevision: provider.revision,
        rows: [...rows.rows], referenceGuardRevision: rows.referenceGuardRevision };
}

export async function convertProfileProviders(input: Parameters<typeof convertProfileProvidersInTx>[1]): Promise<ProfileProviderConversionResponseV1> {
    try { return await inTx(tx => convertProfileProvidersInTx(tx, input), {
        ...(profileMutationsCaptureSharedResources(input.mutation.mutations)
            || input.mutation.providerMutation.referencedSavedSecretIds.length > 0
            || (input.mutation.providerMutation.savedSecretRevisions?.length ?? 0) > 0
            ? { isolationLevel: "Serializable" as const } : {}),
    }); }
    catch (error) {
        if (error instanceof ProfileProviderConversionTransactionAbort) return error.result;
        const conflict = await readUserKvMutationConflict(error);
        if (conflict) return { status: conflict.key === PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1 ? 'provider-conflict' : 'conflict', revision: conflict.version };
        if (error instanceof AccountSettingsPublicationConflict) return error.result.status === 'version_mismatch'
            ? { status: 'settings-conflict', revision: error.result.currentVersion }
            : error.result.status === 'profile_transfer_mismatch' ? { status: 'reference-conflict' } : { status: 'invalid-stored-content' };
        throw error;
    }
}
