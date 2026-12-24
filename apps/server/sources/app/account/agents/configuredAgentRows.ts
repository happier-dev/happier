import {
    ACP_CATALOG_ACCOUNT_ROW_KEY_V1, AcpCatalogContentV1Schema, StoredAcpCatalogContentV1Schema,
    ACP_CATALOG_ACCOUNT_CIPHER_KIND_V1,
    AcpCatalogRowMutationV1Schema, AcpCatalogRowMutationResponseV1Schema, AcpCatalogRowReadResponseV1Schema,
    assertAcpCatalogContentForModeV1, openAcpCatalogContentV1, isFreshAcpCatalogSourceV1,
    listAcpCatalogSavedSecretRefsV1, listAcpCatalogEnvelopeSavedSecretDiagnosticsV1,
    type StoredAcpCatalogContentV1, type AcpCatalogContentV1, type AcpCatalogRowMutationV1,
} from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { prepareAcpCatalogTransferV2, removeTransferredAcpCatalogSourceV2 } from '@happier-dev/protocol/acp/catalog/transferAcpCatalogV2';
import type { AccountSettingsCleanupV1 } from '@happier-dev/protocol/account/settings/accountSettingsStoredContentEnvelope';
import { isDeepStrictEqual } from 'node:util';
import { markAccountChanged } from '@/app/changes/markAccountChanged';
import { validateSavedSecretResourceReferencesInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { AccountSettingsPublicationConflict, validateAccountSettingsVersionAtPublicationInTx, writeAccountSettingsInTx } from '@/app/accountSettings/writeAccountSettingsInTx';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { openPlainAccountSettingsDbValue, PlainAccountSettingsStorageUnavailableError } from '@/app/encryption/accountSettingsStorage';
import type { TeamOperationAuthenticationContext } from '@/app/teams/actorContext';
import { inTx, type TransactionResult, type Tx } from '@/storage/inTx';
import { mutateReservedAccountScopedKvRowInTx, readReservedAccountScopedKvRowInSnapshot,
    readReservedAccountScopedKvRowMutationConflict, projectEncryptedReservedAccountScopedKvWrite,
    type ReservedAccountScopedKvRowDomain } from '@/app/kv/reservedAccountScopedKvRow';
import { decodeAccountScopedKvJson } from '@/app/kv/accountScopedKv';

/** Reads retain the original inventory; only current, complete records are new writes. */
export const configuredAgentCatalogRowDomain: ReservedAccountScopedKvRowDomain<StoredAcpCatalogContentV1, AcpCatalogContentV1> = {
    label: 'Configured ACP catalog',
    parseStoredEnvelope(value) {
        const parsed = StoredAcpCatalogContentV1Schema.safeParse(value);
        return parsed.success ? parsed.data : null;
    },
    parseCandidateEnvelope(value) {
        const parsed = AcpCatalogContentV1Schema.safeParse(value);
        return parsed.success ? parsed.data : null;
    },
    assertEnvelopeForMode: assertAcpCatalogContentForModeV1,
    readAccountScopedCiphertext: projectEncryptedReservedAccountScopedKvWrite(ACP_CATALOG_ACCOUNT_CIPHER_KIND_V1),
};

export function markConfiguredAgentCatalogRowChangedInTx(tx: Tx, input: Readonly<{ accountId: string; revision: number }>): ReturnType<typeof markAccountChanged> {
    return markAccountChanged(tx, { accountId: input.accountId, kind: 'account', entityId: ACP_CATALOG_ACCOUNT_ROW_KEY_V1,
        hint: { acpCatalog: true, revision: input.revision } });
}

export async function readConfiguredAgentCatalogRowInTx(tx: Tx, input: Readonly<{ accountId: string }>): Promise<ReturnType<typeof AcpCatalogRowReadResponseV1Schema.parse>> {
    const result = await readReservedAccountScopedKvRowInSnapshot(tx, { ...input,
        physicalKey: ACP_CATALOG_ACCOUNT_ROW_KEY_V1, domain: configuredAgentCatalogRowDomain });
    return result.status === 'present' ? { status: 'present', revision: result.revision, content: result.envelope } : result;
}

async function readFencedConfiguredAgentCatalogRowInTx(tx: Tx, input: Readonly<{ accountId: string; mode: 'plain' | 'e2ee' }>) {
    const row = await tx.userKVStore.findUnique({
        where: { accountId_key: { accountId: input.accountId, key: ACP_CATALOG_ACCOUNT_ROW_KEY_V1 } },
        select: { version: true, value: true },
    });
    if (row === null) return { status: 'absent' as const };
    if (row.value === null) return { status: 'deleted' as const, revision: row.version };
    let decoded: unknown;
    try { decoded = decodeAccountScopedKvJson(row.value); }
    catch { return { status: 'invalid-stored-content' as const }; }
    const parsed = configuredAgentCatalogRowDomain.parseStoredEnvelope(decoded);
    if (parsed === null) return { status: 'invalid-stored-content' as const };
    try { configuredAgentCatalogRowDomain.assertEnvelopeForMode(parsed, input.mode); }
    catch { return { status: 'account-mode-mismatch' as const }; }
    return { status: 'present' as const, revision: row.version, content: parsed };
}

type MutationInput = Readonly<{ accountId: string; authentication?: TeamOperationAuthenticationContext }>
    & Omit<AcpCatalogRowMutationV1, 'referencedSavedSecretIds' | 'savedSecretRevisions'>
    & Readonly<{ referencedSavedSecretIds?: readonly string[];
        savedSecretRevisions?: readonly Readonly<{ resourceId: string; expectedRevision: number }>[] }>;
type MutationResult = ReturnType<typeof AcpCatalogRowMutationResponseV1Schema.parse>;
type MutationSuccess = Extract<MutationResult, { status: 'updated' }>;
type MutationInTxResult = Exclude<MutationResult, { status: 'updated' }>
    | (Omit<MutationSuccess, 'cursor'> & TransactionResult<MutationSuccess>);
type PreparedMutationResult = Exclude<MutationResult, { status: 'updated' }>
    | (Omit<MutationSuccess, 'cursor'> & TransactionResult<MutationSuccess>
        & Readonly<{ settingsCleanup?: AccountSettingsCleanupV1 }>);

export class ConfiguredAgentCatalogTransactionAbort extends Error {
    constructor(readonly result: Exclude<MutationResult, { status: 'updated' }>) { super(result.status); }
}

/** Source admission and resource-use captures share the canonical row's fenced transaction. */
async function applyConfiguredAgentCatalogMutationInTx(tx: Tx, input: MutationInput,
    savedSecretRefs?: ReadonlyMap<string, string>): Promise<PreparedMutationResult> {
    const mutation = AcpCatalogRowMutationV1Schema.parse({ expectedRevision: input.expectedRevision, content: input.content,
        source: input.source, sourceSettingsVersion: input.sourceSettingsVersion,
        settingsCleanup: input.settingsCleanup,
        referencedSavedSecretIds: input.referencedSavedSecretIds, savedSecretRevisions: input.savedSecretRevisions });
    const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, input.accountId, "content", { includeSettings: true });
    if (fence.status === 'account_not_found') return { status: 'account-not-found' };
    if (fence.status === 'account_inconsistent') return { status: 'account-inconsistent', reason: fence.reason };
    try { assertAcpCatalogContentForModeV1(mutation.content, fence.account.currentness.encryptionMode); }
    catch { return { status: 'account-mode-mismatch' }; }
    const current = await readFencedConfiguredAgentCatalogRowInTx(tx, { accountId: input.accountId, mode: fence.account.currentness.encryptionMode });
    if (current.status !== 'present' && current.status !== 'absent' && current.status !== 'deleted') return current;
    const currentRevision = current.status === 'absent' ? 'absent' : current.revision;
    if (currentRevision !== mutation.expectedRevision) return { status: 'conflict', revision: currentRevision === 'absent' ? -1 : currentRevision };
    if (current.status === 'present' && (listAcpCatalogEnvelopeSavedSecretDiagnosticsV1(current.content).length > 0
        || current.content.t === 'plain'
        && openAcpCatalogContentV1({ mode: 'plain', material: null, content: current.content }).status !== 'opened')) {
        return { status: 'invalid-stored-content' };
    }
    if (mutation.expectedRevision === 'absent') {
        if (fence.account.settingsVersion !== mutation.sourceSettingsVersion) {
            return { status: 'settings-conflict', revision: fence.account.settingsVersion };
        }
        if (mutation.sourceSettingsVersion !== undefined) {
            validateAccountSettingsVersionAtPublicationInTx(tx, { accountId: input.accountId, expectedVersion: mutation.sourceSettingsVersion });
        }
        if (mutation.settingsCleanup?.nextSettings
            && mutation.settingsCleanup.nextSettings.t !== (fence.account.currentness.encryptionMode === 'plain' ? 'plain' : 'encrypted')) {
            return { status: 'account-mode-mismatch' };
        }
        if (fence.account.currentness.encryptionMode === 'plain') {
            try {
                const source = openPlainAccountSettingsDbValue({ accountId: input.accountId, dbValue: fence.account.settings });
                const raw = source?.t === 'plain' ? source.v : {};
                if (mutation.source === 'fresh') {
                    if (!isFreshAcpCatalogSourceV1(raw)) return { status: 'source-transfer-required' };
                } else {
                    const prepared = prepareAcpCatalogTransferV2({ rawSettings: raw, sourceSettingsVersion: fence.account.settingsVersion,
                        savedSecretRefs });
                    // Only the Settings upgrade may leave an Agent it cannot move behind.
                    if ((prepared.status !== 'ready' && (prepared.status !== 'partial' || !savedSecretRefs)) || mutation.content.t !== 'plain'
                        || !isDeepStrictEqual(prepared.record, mutation.content.v)) return { status: 'source-transfer-required' };
                }
                if (Object.hasOwn(raw, 'acpCatalogSettingsV1')) {
                    const remaining = removeTransferredAcpCatalogSourceV2(raw, new Set(mutation.content.t === 'plain'
                        ? mutation.content.v.definitions.map(definition => definition.id) : []));
                    if (!mutation.settingsCleanup || !isDeepStrictEqual(mutation.settingsCleanup.nextSettings, { t: 'plain', v: remaining })) {
                        return { status: 'source-transfer-required' };
                    }
                } else if (mutation.settingsCleanup) return { status: 'source-transfer-required' };
            } catch (error) {
                if (error instanceof PlainAccountSettingsStorageUnavailableError) return { status: 'invalid-stored-content' };
                throw error;
            }
        }
        // E2EE stays opaque: source capture and sealed cleanup are the authorized client's declarations at this exact version.
    }
    const references = mutation.content.t === 'plain'
        ? [...new Set(listAcpCatalogSavedSecretRefsV1(mutation.content.v).map(reference => reference.secretId))]
        : mutation.referencedSavedSecretIds;
    if (mutation.content.t === 'plain' && !isDeepStrictEqual([...references].sort(), [...new Set(mutation.referencedSavedSecretIds)].sort())) {
        return { status: 'invalid-reference' };
    }
    if (!(await validateSavedSecretResourceReferencesInTx(tx, { accountId: input.accountId, authentication: input.authentication,
        references, savedSecretRevisions: mutation.savedSecretRevisions ?? [] }))) return { status: 'invalid-reference' };
    const result = await mutateReservedAccountScopedKvRowInTx(tx, { accountId: input.accountId, physicalKey: ACP_CATALOG_ACCOUNT_ROW_KEY_V1,
        expectedRevision: mutation.expectedRevision, envelope: mutation.content, domain: configuredAgentCatalogRowDomain,
        admission: { fence },
        markChanged: ({ tx: changeTx, revision }) => markConfiguredAgentCatalogRowChangedInTx(changeTx, { accountId: input.accountId, revision }) });
    return result.status === 'updated' ? { ...result, ...(mutation.settingsCleanup ? { settingsCleanup: mutation.settingsCleanup } : {}) } : result;
}

/** S2 consumes the same source admission/CAS, then composes this projection into its one outer Settings write. */
export async function transferConfiguredAgentCatalogSourceInTx(tx: Tx, input: Readonly<{
    accountId: string; authentication?: TeamOperationAuthenticationContext;
    mutation: AcpCatalogRowMutationV1 & Readonly<{ expectedRevision: 'absent'; source: 'fresh' | 'predecessor'; sourceSettingsVersion: number }>;
    /** Proven incumbent promotion identities, never a client-supplied mapping. */
    savedSecretRefs?: ReadonlyMap<string, string>;
}>): Promise<PreparedMutationResult> {
    if (input.mutation.expectedRevision !== 'absent') throw new Error('ACP source transfer requires initial authority');
    return applyConfiguredAgentCatalogMutationInTx(tx, { accountId: input.accountId, authentication: input.authentication, ...input.mutation }, input.savedSecretRefs);
}

/** The ordinary row owner commits captured source cleanup in the caller's rollback boundary. */
export async function mutateConfiguredAgentCatalogRowInTx(tx: Tx, input: MutationInput): Promise<MutationInTxResult> {
    const result = await applyConfiguredAgentCatalogMutationInTx(tx, input);
    if (result.status !== 'updated') return result;
    if (result.settingsCleanup) {
        const settings = await writeAccountSettingsInTx({ tx, accountId: input.accountId,
            authenticatedTokenEpoch: input.authentication?.authenticatedTokenEpoch,
            expectedVersion: result.settingsCleanup.expectedSettingsVersion, next: { kind: 'v2', content: result.settingsCleanup.nextSettings } }).catch(error => {
                if (error instanceof PlainAccountSettingsStorageUnavailableError) throw new ConfiguredAgentCatalogTransactionAbort({ status: 'invalid-stored-content' });
                throw error;
            });
        if (settings.status !== 'success') throw new ConfiguredAgentCatalogTransactionAbort(settings.status === 'version_mismatch'
            ? { status: 'settings-conflict', revision: settings.currentVersion } : { status: 'invalid-stored-content' });
    }
    return result;
}

export async function mutateConfiguredAgentCatalogRow(input: MutationInput): Promise<MutationResult> {
    // The Account fence serializes mode, source Settings and catalog CAS. Only
    // referenced grants can change under another Account and still require SSI.
    try { return await inTx(tx => mutateConfiguredAgentCatalogRowInTx(tx, input), {
        ...((input.referencedSavedSecretIds?.length ?? 0) > 0 ? { isolationLevel: "Serializable" as const } : {}),
        transactionClass: "acp-catalog-mutate",
    }); }
    catch (error) {
        if (error instanceof ConfiguredAgentCatalogTransactionAbort) return error.result;
        const conflict = await readReservedAccountScopedKvRowMutationConflict(error);
        if (conflict) return conflict;
        if (error instanceof AccountSettingsPublicationConflict) return error.result.status === 'version_mismatch'
            ? { status: 'settings-conflict', revision: error.result.currentVersion } : { status: 'invalid-stored-content' };
        throw error;
    }
}
