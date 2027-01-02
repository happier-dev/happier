import { getArtifactUseTargetV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { mapAsyncCryptoBatchWithYield } from '@/sync/encryption/cryptoBatchYield';
import { artifactDataKeyOpeningPurposesV1, resolveArtifactDataKeyPurposeV1, resolveArtifactLibraryItemOwnKeyPurposeV1,
    shouldSealArtifactOwnDataKeyCopyV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { AccountRecipientKeyUnavailableError, sealAccountRecipientDataKey, type VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent, isPlainArtifactDataKeyMarker } from '@happier-dev/protocol/storage/artifactStoredContent';
import { MACHINE_PLAIN_DATA_KEY_MARKER, decodePlainMachineStoredContent, encodePlainMachineStoredContent, isPlainMachineDataKeyMarker } from '@happier-dev/protocol/machines/machineStoredContent';
import type { MachineOwnerShareStatementEnvelopeV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementSchemaV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { StoredMachinePublishedDaemonStateV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { createPlainSessionOwnerMetadataEnvelopeV1, encodeSessionOwnerMetadataEnvelopeV1, resolveSessionOwnerMetadataModeV1, SessionOwnerMetadataEnvelopeV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { V2SessionRecord } from '@happier-dev/protocol/sessions/control/contract';
import type { ResourceRecipientCensusRowV1 } from '@happier-dev/protocol/teams';
import { createResourceRecipientVerificationPassV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { sealArtifactRecipientKeyEnvelopesV1 } from '@happier-dev/protocol/artifacts/artifactRecipientKeyPreparationV1';
import type { ArtifactSealedForV1 } from '@happier-dev/protocol/artifacts/artifactSealedForV1';
import { openSealedArtifactHeader, sealArtifactHeader } from '@/sync/domains/artifacts/artifactSealedHeader';
import { retargetWorkflowDefinitionArtifactHeaderV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { workflowDefinitionArtifactSharingAdapterV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { createSessionOwnerMetadataResultOpenerV1, openSessionOwnerMetadataEnvelopeV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { projectSessionOwnerDisplayV1, sealSessionOwnerDisplayEnvelopeV1, SESSION_OWNER_METADATA_ACCOUNT_SCOPED_KIND, validateSessionDisplayProjectionV1, type SessionDisplayProjectionV1 } from '@happier-dev/protocol/sessions';
import type { AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { AccountEncryptionMigrateReviewCommentsDirectiveSchema, type AccountEncryptionMigrateArtifactsDirective, type AccountEncryptionMigrateMachinesDirective, type AccountEncryptionMigratePrivateLabelsDirectiveV1, type AccountEncryptionMigrateReviewCommentsDirective, type AccountEncryptionMigrateSessionsDirective, type AccountEncryptionMigrateSessionOrganizationDirective, type AccountEncryptionMigrateTodosDirective, type AccountEncryptionMigrateWorkspaceDirective, type AccountEncryptionMigrateAutomationsDirective, type AccountEncryptionMigrateAutomationsInventoryResponse } from '@happier-dev/protocol/account/encryptionMigrate';
import type { AccountEncryptionMigrateRequest } from '@happier-dev/protocol/account/encryptionMigrate';
import { WorkspaceTabsV1StoredSchema } from '@happier-dev/protocol/workspace/workspaceTabsV1';
import { classifyAccountJsonKvModeKey } from '@happier-dev/protocol/account/accountJsonKv';
import { buildItemSharesKvKeyV1, emptyItemSharesForKvKeyV1, HOME_READABLE_ITEM_RECIPIENTS_V1, nameShownItemRecipientsV1, type ItemShareAudienceV1, type ItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { emptyTeamCredentialSharesV1, TEAM_CREDENTIAL_SHARES_KV_KEY_V1 } from '@happier-dev/protocol/teams/credentials/shareRecordV1';
import { admitAccountWritePolicy, createAccountScopedStoredContentHistoryReader } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { ReviewCommentAccountEncryptionMigrationInventoryResponseV1 } from '@happier-dev/protocol/reviews/comments/content';
import type { SessionOrganizationAccountEncryptionMigrationInventory } from '@happier-dev/protocol/sessions/organization/accountEncryptionMigrationInventory';
import type { ArtifactAccessRecipientCensusResponseV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import type { PlainArtifactRevisionFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { ArtifactBodyEnvelopeV1StoredSchema, type ArtifactBlobReferenceV1, type ArtifactBlobReadResponseV1, type ArtifactBlobStoredContentV1, ArtifactBlobAccountEncryptionStageV1Schema, type ArtifactBlobAccountEncryptionStageV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { ArtifactDesignBuildPictureReferencesV1Schema } from '@happier-dev/protocol/artifacts/artifactDesignBuildV1';
import { isStoredJsonContentEnvelopeModeCompatible, type StoredJsonContentEnvelope } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import type { ArtifactAccountEncryptionMigrationInventoryV1, ArtifactAccountEncryptionMigrationOwnershipV1 } from '@happier-dev/protocol/artifacts/artifactAccountEncryptionMigrationV1';
import { decodePackageAssetArchiveBodyV1, openPackageAssetArchiveV1 } from '@happier-dev/protocol/plugins/availability';
import { openPluginUiArtifactArchive } from '@happier-dev/protocol/plugins/ui';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { HappyError } from '@/utils/errors/errors';
import { t } from '@/text';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { hashArtifactBinaryContent, openArtifactBinaryContent, sealArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { getRandomBytes } from '@/platform/cryptoRandom';
import type {
    ArtifactBody,
} from '@/sync/domains/artifacts/artifactTypes';
import {
    MachineMetadataSchema,
} from '@/sync/domains/state/storageTypes';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { openArtifactRevisionFrame, sealArtifactRevisionFrame } from '@/sync/domains/artifacts/accountArtifactEnvelope';
import type { Encryption } from '@/sync/encryption/encryption';
import { createUiAccountKvCipher } from '@/sync/encryption/accountKvCipher';
import type { RawAccountStorageEncryption } from '@/sync/encryption/accountStorageContext';
import { normalizeSessionAccessProjection } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { readSessionLayout1OwnerMetadata } from '@/sync/engine/sessions/readSessionLayout1OwnerProjection';
import type { StepSessionOwnerFactsForPlain } from '@/sync/api/session/claimWorkflowStepSession';
import { readStepSessionRunId } from '@/sync/domains/session/readStepSessionRunId';
import { getStorage, selectSessionDisplayNameSource } from '@/sync/domains/state/storage';
import { readableSessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import {
    assertAccountEncryptionMigrationScopeCurrent,
    type AccountEncryptionMigrationScope,
} from '@/sync/domains/settings/scope/accountSettingsScope';
import { buildReviewCommentAccountEncryptionMigrationDirective } from '@/sync/domains/reviews/comments/accountEncryptionMigration';
import { buildArtifactReviewGraphAccountEncryptionMigration } from './buildArtifactReviewGraphAccountEncryptionMigration';
import { buildArtifactActionTriggerDefinitionsAccountEncryptionMigration } from './buildArtifactActionTriggerDefinitionsAccountEncryptionMigration';
import type { ArtifactReviewGraphAccountEncryptionMigrationV1 } from '@happier-dev/protocol/artifacts/artifactAccountEncryptionMigrationV1';
import { buildSessionOrganizationAccountEncryptionMigrationDirective } from '@/sync/ops/sessionOrganization/sessionOrganizationDisplayEnvelope';
import { AccountEncryptionMigrationItemReadError, type AccountEncryptionMigrationItem } from './accountEncryptionMigrationItemReadError';
import { buildAccountEncryptionMigrationAutomations } from './buildAccountEncryptionMigrationAutomations';
import { decodeAccountStoredJsonContent, encodeAccountStoredJsonContent } from '@/sync/encryption/accountStoredJsonContent';
import type { DiscussionAccountEncryptionInventoryV1, AccountEncryptionMigrateDiscussionsDirectiveV1 } from '@happier-dev/protocol/discussions/accountEncryptionMigration';
import { buildAccountEncryptionDiscussionsDirective, readDiscussionSharesOfInventory, type DiscussionMigrationAttachmentTransport } from './buildAccountEncryptionDiscussionsDirective';
import type { SavedSecretResourceMaterialV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import type { AccountEncryptionMigrateSavedSecretResourcesDirectiveV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { buildAccountEncryptionSavedSecretResourcesDirective, type SavedSecretMigrationRecipients } from './buildAccountEncryptionSavedSecretResourcesDirective';
import { buildAccountEncryptionTodosDirective, readTaskSharesOfInventory, type TaskDiscussionMigrationDataKeys } from './buildAccountEncryptionTodosDirective';
import {
    buildAccountEncryptionPrivateLabelsDirective,
    type AccountEncryptionMigrationPrivateLabelCandidate,
} from './buildAccountEncryptionPrivateLabelsDirective';
import type { ResourceAccessRecipientCensusV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import type { DEPLOYMENT_VERSION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { readPlainVersionMigrationRecipients } from './fetchAccountEncryptionMigrationArtifactInventory';
import type { AccountEncryptionMigrateManagedMachinePresetsDirectiveV1,
    ManagedMachinePresetAccountEncryptionMigrationInventoryV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { buildAccountEncryptionManagedMachinePresetsDirective } from './buildAccountEncryptionManagedMachinePresetsDirective';

export class AccountEncryptionMachineKeyUnavailableError extends Error {
    readonly code = 'machine_encryption_key_unavailable';

    constructor(readonly machineId: string) {
        super('Machine data key is unavailable');
        this.name = 'AccountEncryptionMachineKeyUnavailableError';
    }
}

export type AccountEncryptionMigrationMachineRow = Readonly<{
    id: string;
    metadata: string | null;
    metadataVersion: number;
    installationId?: string | null;
    daemonState?: string | null;
    daemonStateVersion?: number;
    dataEncryptionKey?: string | null;
}>;

export type AccountEncryptionMigrationKvRow = Readonly<{
    key: string;
    value: string;
    version: number;
    resource?: ResourceAccessRecipientCensusV1;
    audience?: ItemShareAudienceV1;
}>;

export type AccountEncryptionMigrationArtifactRow = Readonly<{
    id: string;
    reviewGraph?: ArtifactReviewGraphAccountEncryptionMigrationV1;
    actionTriggerDefinitions?: ArtifactAccountEncryptionMigrationInventoryV1['items'][number]['actionTriggerDefinitions'];
    designBuilds?: ArtifactAccountEncryptionMigrationInventoryV1['items'][number]['designBuilds'];
    ownership: ArtifactAccountEncryptionMigrationOwnershipV1;
    publicAudience: ArtifactAccountEncryptionMigrationInventoryV1['items'][number]['publicAudience'];
    kindHint?: typeof DEPLOYMENT_VERSION_ARTIFACT_KIND_V1;
    migrationRecipients?: readonly ResourceRecipientCensusRowV1[];
    dataKeyPurpose?: ArtifactAccountEncryptionMigrationInventoryV1['items'][number]['dataKeyPurpose'];
    header: string;
    headerVersion: number;
    body: string;
    bodyVersion: number;
    dataEncryptionKey: string;
    provenance?: string | null;
    provenanceDataEncryptionKey?: string | null;
    revisions: readonly Readonly<{ bodyVersion: number; body: string; provenance?: string | null }>[];
}>;

export type AccountEncryptionMigrationSessionRow = Readonly<{
    id: string;
    metadataLayoutVersion: 1;
    metadataVersion: number;
    agentStateVersion: number;
    ownerMetadata: unknown;
    displayProjectionV1?: SessionDisplayProjectionV1 | null;
}> & Pick<V2SessionRecord, 'encryptionMode' | 'runtimePlacement'>
    // Only on a Workflow step, whose owner facts may still be the ones another person's computer wrote.
    & Partial<Pick<V2SessionRecord, 'origin' | 'dataEncryptionKey'>>;

export type AccountEncryptionMigrationStorageDirectives = Readonly<{
    automations?: AccountEncryptionMigrateAutomationsDirective;
    machines: AccountEncryptionMigrateMachinesDirective;
    todos: AccountEncryptionMigrateTodosDirective;
    workspace?: AccountEncryptionMigrateWorkspaceDirective;
    artifacts: AccountEncryptionMigrateArtifactsDirective;
    discussions?: AccountEncryptionMigrateDiscussionsDirectiveV1;
    sessions: AccountEncryptionMigrateSessionsDirective;
    reviewComments: AccountEncryptionMigrateReviewCommentsDirective;
    sessionOrganization:
        AccountEncryptionMigrateSessionOrganizationDirective;
    pets: Readonly<{ action: 'assert_empty' }>;
    savedSecretResources?: AccountEncryptionMigrateSavedSecretResourcesDirectiveV1;
    privateLabels?: AccountEncryptionMigratePrivateLabelsDirectiveV1;
    managedMachinePresets?: AccountEncryptionMigrateManagedMachinePresetsDirectiveV1;
}> & Pick<AccountEncryptionMigrateRequest, 'pluginRecords' | 'collections'>;

function requireEncryption(
    encryption: Encryption | null,
    domain: string,
): Encryption {
    if (!encryption) {
        throw new Error(
            `Account encryption material is unavailable for ${domain}`,
        );
    }
    return encryption;
}

function requireObject(value: unknown, domain: string): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`Invalid ${domain} content`);
    }
    return value as Record<string, unknown>;
}

function requireArtifactBody(
    value: unknown,
    artifactId: string,
): ArtifactBody {
    const parsed = ArtifactBodyEnvelopeV1StoredSchema.safeParse(value);
    if (!parsed.success) {
        throw new Error(`Invalid Artifact body (${artifactId})`);
    }
    return parsed.data;
}

function requireMachineMetadata(
    value: unknown,
    machineId: string,
): Record<string, unknown> {
    const parsed = MachineMetadataSchema.safeParse(value);
    if (!parsed.success) {
        throw new Error(`Invalid Machine metadata (${machineId})`);
    }
    return requireObject(value, `Machine metadata (${machineId})`);
}

function requireMachineDaemonState(value: unknown, machineId: string): Record<string, unknown> {
    if (!StoredMachinePublishedDaemonStateV1Schema.safeParse(value).success) {
        throw new Error(`Invalid Machine daemon state (${machineId})`);
    }
    return requireObject(value, `Machine daemon state (${machineId})`);
}

async function openMachineRows(params: Readonly<{
    rows: readonly AccountEncryptionMigrationMachineRow[];
    sourceEncryption: Encryption | null;
    scope: AccountEncryptionMigrationScope;
}>): Promise<Array<Readonly<{
    row: AccountEncryptionMigrationMachineRow;
    metadata: Record<string, unknown>;
    daemonState: unknown | null;
}>>> {
    const readScope = { ...params.scope.scope, shouldContinue: params.scope.isCurrent };
    const recoveryHistory = params.sourceEncryption?.beginSessionRecoveryHistoryRead();
    let legacyReader: ReturnType<Encryption['beginLegacyMachineStoredContentRead']> | undefined;
    const openRowReader = async (row: AccountEncryptionMigrationMachineRow) => {
        if (isPlainMachineDataKeyMarker(row.dataEncryptionKey)) return decodePlainMachineStoredContent;
        const encryption = requireEncryption(params.sourceEncryption, 'encrypted Machine storage');
        if (!row.dataEncryptionKey) {
            const reader = legacyReader ??= encryption.beginLegacyMachineStoredContentRead({ ...readScope, recoveryHistory });
            return async (ciphertext: string): Promise<unknown> => {
                const value = await reader.read(ciphertext);
                assertAccountEncryptionMigrationScopeCurrent(params.scope);
                if (value === null) throw new AccountEncryptionMachineKeyUnavailableError(row.id);
                return value;
            };
        }
        const key = await encryption.decryptEncryptionKey(row.dataEncryptionKey, {
            ...readScope, recoveryHistory, dataKeyPurpose: 'machine', workClass: 'interactive',
        });
        if (!key) throw new AccountEncryptionMachineKeyUnavailableError(row.id);
        const codec = await encryption.openEncryption(key, readScope);
        return async (ciphertext: string): Promise<unknown> => (await codec.decrypt([decodeBase64(ciphertext)]))[0] ?? null;
    };
    try {
        const opened = [];
        for (const row of params.rows) {
            if (row.metadata === null) throw new Error(`Invalid Machine metadata (${row.id})`);
            const read = await openRowReader(row);
            opened.push({
                row,
                metadata: requireMachineMetadata(await read(row.metadata), row.id),
                daemonState: row.daemonState ? requireMachineDaemonState(await read(row.daemonState), row.id) : null,
            });
        }
        return opened;
    } finally {
        legacyReader?.dispose();
        recoveryHistory?.dispose();
    }
}

type CreateMachineOwnerShareStatement = (row: AccountEncryptionMigrationMachineRow) =>
    Promise<MachineOwnerShareStatementEnvelopeV1 | undefined>;

async function buildMachineDirective(params: Readonly<{
    toMode: 'plain' | 'e2ee';
    rows: readonly AccountEncryptionMigrationMachineRow[];
    sourceEncryption: Encryption | null;
    targetEncryption: Encryption | null;
    targetAccountRecipient?: VerifiedOtherResourceRecipientV1;
    createMachineOwnerShareStatement?: CreateMachineOwnerShareStatement;
    scope: AccountEncryptionMigrationScope;
}>): Promise<AccountEncryptionMigrateMachinesDirective> {
    if (params.rows.length === 0) return { action: 'assert_empty' };
    const opened = await openMachineRows(params);
    if (params.toMode === 'plain') {
        return {
            action: 'migrate',
            items: opened.map(({ row, metadata: { ownerShareStatement: _previous, ...metadata }, daemonState }) => ({
                machineId: row.id,
                expectedDataEncryptionKey: row.dataEncryptionKey ?? null,
                expectedMetadataVersion: row.metadataVersion,
                expectedDaemonStateVersion: row.daemonStateVersion ?? 0,
                metadata: encodePlainMachineStoredContent(metadata),
                daemonState: daemonState === null
                    ? null
                    : encodePlainMachineStoredContent(daemonState),
                dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                contentPublicKeyFingerprint: null,
            })),
        };
    }

    const targetEncryption = requireEncryption(
        params.targetEncryption,
        'target Machine storage',
    );
    const recipient = params.targetAccountRecipient;
    if (recipient?.recipientAccountId !== params.scope.scope.accountId) {
        throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    }
    const targetKeys = new Map<string, Uint8Array | null>();
    for (const { row } of opened) {
        targetKeys.set(row.id, getRandomBytes(32));
    }
    await targetEncryption.initializeMachines(targetKeys);
    const contentPublicKeyFingerprint =
        computeContentPublicKeyFingerprint(recipient.publicKey);
    const items = await mapAsyncCryptoBatchWithYield(opened, async ({
        row, metadata: { ownerShareStatement: _previous, ...metadata }, daemonState,
    }) => {
        const dataKey = targetKeys.get(row.id);
        const machineEncryption =
            targetEncryption.getMachineEncryption(row.id);
        if (!dataKey || !machineEncryption) {
            throw new Error(
                `Target Machine encryption is unavailable (${row.id})`,
            );
        }
        const ownerShareStatement = await params.createMachineOwnerShareStatement?.(row);
        return {
            machineId: row.id,
            expectedDataEncryptionKey: row.dataEncryptionKey ?? null,
            expectedMetadataVersion: row.metadataVersion,
            expectedDaemonStateVersion: row.daemonStateVersion ?? 0,
            metadata: await machineEncryption.encryptRaw(ownerShareStatement ? { ...metadata, ownerShareStatement } : metadata),
            daemonState: daemonState === null
                ? null
                : await machineEncryption.encryptRaw(daemonState),
            dataEncryptionKey: (await sealAccountRecipientDataKey({
                dataKey, purpose: 'machine', randomBytes: getRandomBytes, recipient: { kind: 'other', recipient },
            })).encryptedDataKey,
            contentPublicKeyFingerprint,
        };
    }, { isCurrent: () => params.scope.isCurrent(), sequential: true });
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    return { action: 'migrate', items };
}

/** A Plain Account keeps no record of what the person shared, so nothing stored under these keys becomes one.
 * What it shares now comes from its current items. */
const emptyShareRecordForKvKey = (key: string) => key === TEAM_CREDENTIAL_SHARES_KV_KEY_V1
    ? emptyTeamCredentialSharesV1() : emptyItemSharesForKvKeyV1(key);

async function buildWorkspaceDirective(params: Readonly<{
    fromMode: 'plain' | 'e2ee';
    toMode: 'plain' | 'e2ee';
    rows: readonly AccountEncryptionMigrationKvRow[];
    sourceEncryption: Pick<RawAccountStorageEncryption, 'decryptRaw'> | null;
    targetEncryption: RawAccountStorageEncryption | null;
    /** The first records an Account that turns encryption on keeps of what it shares. */
    shares: readonly ItemSharesV1[];
}>): Promise<AccountEncryptionMigrateWorkspaceDirective> {
    const firstRecords = new Map(params.shares.map(record => [buildItemSharesKvKeyV1(record.itemKind), record]));
    if ([...firstRecords.keys()].some(key => !params.rows.some(row => row.key === key))) throw new Error('Account migration has no row for the record of shared items');
    if (params.rows.length === 0) return { action: 'assert_empty' };
    const items = [];
    for (const row of params.rows) {
        if (classifyAccountJsonKvModeKey(row.key) !== 'workspace') throw new Error('Invalid Account JSON KV migration key');
        const decoded = (firstRecords.get(row.key)
            ?? (params.fromMode === 'plain' ? emptyShareRecordForKvKey(row.key) : null))
            ?? await decodeAccountStoredJsonContent({ encoded: row.value, expectedMode: params.fromMode, encryption: params.sourceEncryption });
        const value = row.key === 'workspace:tabs:v1' || row.key.startsWith('workspace:handoff-tabs:v1:')
            ? WorkspaceTabsV1StoredSchema.parse(decoded) : decoded;
        items.push({ key: row.key, expectedVersion: row.version,
            value: await encodeAccountStoredJsonContent({ mode: params.toMode, value, encryption: params.targetEncryption }),
        });
    }
    return { action: 'migrate', items };
}

async function openArtifactRow(params: Readonly<{
    fromMode: 'plain' | 'e2ee';
    row: AccountEncryptionMigrationArtifactRow;
    sourceEncryption: Encryption | null;
}>): Promise<Readonly<{
    header: Readonly<Record<string, unknown>>;
    sealedFor?: ArtifactSealedForV1 | null;
    body: ArtifactBody;
    provenance: PlainArtifactRevisionFrameV1 | undefined;
    revisions: readonly Readonly<{ bodyVersion: number; expectedBody: string; body: ArtifactBody;
        expectedProvenance: string | null; provenance: PlainArtifactRevisionFrameV1 | undefined }>[];
    encryption: ArtifactEncryption | null;
    cannotOpen: (cause?: unknown) => AccountEncryptionMigrationItemReadError;
}>> {
    let item: AccountEncryptionMigrationItem = { kind: 'artifact' };
    const setItemFromHeader = (header: Readonly<Record<string, unknown>>) => {
        const target = getArtifactUseTargetV1({ artifactId: params.row.id, header, body: null });
        const title = typeof header.title === 'string' ? header.title.trim() || undefined : undefined;
        const kind = target.kind === 'prompt_doc' || target.kind === 'prompt_bundle' ? 'prompt'
            : target.kind === 'workflow' ? 'workflow' : target.kind === 'open' ? 'document' : 'artifact';
        item = { kind, title };
    };
    const cannotOpen = (cause?: unknown) => new AccountEncryptionMigrationItemReadError(item, cause);
    const readPlainBody = (stored: string) => {
        try {
            return requireArtifactBody(decodePlainArtifactStoredContent(stored), params.row.id);
        } catch (cause) {
            throw cannotOpen(cause);
        }
    };
    if ((params.fromMode === 'plain') !== isPlainArtifactDataKeyMarker(params.row.dataEncryptionKey)) {
        throw cannotOpen(new Error('Artifact content does not match the source Account mode'));
    }
    const hasPrivateMetadata = params.row.provenance != null || params.row.revisions.some(revision => revision.provenance != null);
    const provenanceDataKey = params.fromMode === 'e2ee' && hasPrivateMetadata && params.row.provenanceDataEncryptionKey
        ? await requireEncryption(params.sourceEncryption, 'encrypted Artifact private metadata')
            .decryptEncryptionKey(params.row.provenanceDataEncryptionKey, { dataKeyPurpose: 'artifact-provenance', workClass: 'interactive' })
        : null;
    const openProvenance = (bodyVersion: number, provenance?: string | null, contentDataKey?: Uint8Array) =>
        openArtifactRevisionFrame({ mode: params.fromMode, artifactId: params.row.id, bodyVersion, provenance,
            dataKey: provenanceDataKey, contentDataKey }).catch((cause: unknown) => { throw cannotOpen(cause); });
    if (params.fromMode === 'plain') {
        let header: Readonly<Record<string, unknown>>;
        try {
            header = requireObject(decodePlainArtifactStoredContent(params.row.header), 'Artifact header');
        } catch (cause) {
            throw cannotOpen(cause);
        }
        setItemFromHeader(header);
        if (params.row.provenanceDataEncryptionKey != null) {
            throw cannotOpen(new Error('Plain Artifact has client private metadata key'));
        }
        return {
            encryption: null,
            cannotOpen,
            provenance: await openProvenance(params.row.bodyVersion, params.row.provenance),
            header,
            body: readPlainBody(params.row.body),
            revisions: await Promise.all(params.row.revisions.map(async revision => ({
                bodyVersion: revision.bodyVersion,
                expectedBody: revision.body,
                body: readPlainBody(revision.body),
                expectedProvenance: revision.provenance ?? null,
                provenance: await openProvenance(revision.bodyVersion, revision.provenance),
            }))),
        };
    }
    const encryption = requireEncryption(
        params.sourceEncryption,
        'encrypted Artifact storage',
    );
    const purpose = params.row.dataKeyPurpose ?? 'artifact';
    const purposes = purpose === 'artifact' ? artifactDataKeyOpeningPurposesV1('artifact')
        : purpose === 'account-notice' ? [purpose] as const : [purpose, 'artifact'] as const;
    let dataKey: Uint8Array | null = null;
    for (const dataKeyPurpose of purposes) {
        dataKey = await encryption.decryptEncryptionKey(params.row.dataEncryptionKey, {
            workClass: 'interactive',
            ...(dataKeyPurpose === 'library-item' ? { dataKeyPurpose, artifactId: params.row.id } : { dataKeyPurpose }),
        });
        if (dataKey) break;
    }
    if (!dataKey) {
        throw cannotOpen(new Error('Failed to open Artifact data key'));
    }
    const artifactEncryption = new ArtifactEncryption(dataKey);
    const [openedHeader, body] = await Promise.all([
        openSealedArtifactHeader(artifactEncryption, params.row.id, params.row.header),
        artifactEncryption.decryptBody(params.row.body),
    ]);
    if (!openedHeader) throw cannotOpen();
    setItemFromHeader(openedHeader.header);
    if (!body) throw cannotOpen();
    const provenance = await openProvenance(params.row.bodyVersion, params.row.provenance, dataKey);
    const revisions = await Promise.all(params.row.revisions.map(async revision => {
        const body = await artifactEncryption.decryptBody(revision.body);
        if (!body) throw cannotOpen();
        return { bodyVersion: revision.bodyVersion, expectedBody: revision.body, body,
            expectedProvenance: revision.provenance ?? null,
            provenance: await openProvenance(revision.bodyVersion, revision.provenance, dataKey) };
    }));
    return { ...openedHeader, body, provenance, revisions, encryption: artifactEncryption, cannotOpen };
}

export async function buildArtifactDirective(params: Readonly<{
    fromMode: 'plain' | 'e2ee';
    toMode: 'plain' | 'e2ee';
    rows: readonly AccountEncryptionMigrationArtifactRow[];
    sourceEncryption: Encryption | null;
    targetEncryption: Encryption | null;
    readRecipients?: (artifactId: string) => Promise<ArtifactAccessRecipientCensusResponseV1>;
    reportSharedRecipients?: (recipients: readonly ResourceRecipientCensusRowV1[], artifactId: string) => void;
    /** Lends the new key of each Artifact, for content of its own that is sealed with it. */
    withArtifactDataKey?: (artifactId: string, dataKey: Uint8Array) => void;
    targetAccountRecipient?: VerifiedOtherResourceRecipientV1;
    readBlob?: (artifactId: string, blobId: string) => Promise<ArtifactBlobReadResponseV1>;
    stageBlob?: (artifactId: string, blobId: string, content: ArtifactBlobStoredContentV1) => Promise<ArtifactBlobAccountEncryptionStageV1>;
    scope: AccountEncryptionMigrationScope;
}>): Promise<AccountEncryptionMigrateArtifactsDirective> {
    if (params.rows.length === 0) return { action: 'assert_empty' };
    const verifyRecipient = createResourceRecipientVerificationPassV1();
    const items = await mapAsyncCryptoBatchWithYield(params.rows, async (row) => {
        const opened = await openArtifactRow({
            fromMode: params.fromMode,
            row,
            sourceEncryption: params.sourceEncryption,
        });
        // What an Artifact keeps beside its text is named by the Artifact too.
        const cannotOpen = (cause: unknown): never => { throw opened.cannotOpen(cause); };
        const dataKeyPurpose = resolveArtifactDataKeyPurposeV1(opened.header.kind);
        const libraryPurpose = resolveArtifactLibraryItemOwnKeyPurposeV1(opened.header);
        if (row.dataKeyPurpose !== undefined && row.dataKeyPurpose !== dataKeyPurpose) {
            throw new Error(`Artifact data key purpose does not match the opened header (${row.id})`);
        }
        const ownership = row.ownership;
        let body = opened.body;
        let revisions = opened.revisions;
        if (ownership.kind !== 'ordinary') {
            // Release-owned proof comes only from the qualified migration reader.
            // Opened E2EE bytes receive the same archive verification as plain bytes.
            const convertArchiveBody = async (body: ArtifactBody): Promise<ArtifactBody> => {
                const archiveBody = typeof body.body === 'string' ? body.body : null;
                if (archiveBody !== null) {
                    if (ownership.kind === 'packageAsset') {
                        if (openPackageAssetArchiveV1({ expectedDescriptor: ownership.descriptor,
                            header: opened.header, body: decodePackageAssetArchiveBodyV1(archiveBody) })) return body;
                    } else {
                        const archive = await openPluginUiArtifactArchive({ pluginId: ownership.pluginId,
                            expectedArtifactDigest: ownership.slot.artifactDigest, header: opened.header,
                            body: archiveBody });
                        if (archive && archive.artifactGraph.artifactId === ownership.slot.artifactId
                            && archive.artifactGraph.tier === ownership.slot.tier
                            && archive.artifactGraph.hostUiApiRange === ownership.slot.hostUiApiRange) {
                            return params.toMode === 'plain' && archive.encodeBodyV1
                                ? { ...body, body: archive.encodeBodyV1() }
                                : body;
                        }
                    }
                }
                throw new Error(`Invalid qualified Artifact migration archive (${row.id})`);
            };
            body = await convertArchiveBody(body);
            const converted = [];
            for (const revision of revisions) {
                converted.push({ ...revision, body: await convertArchiveBody(revision.body) });
            }
            revisions = converted;
        }
        const expectedRevision = { headerVersion: row.headerVersion, bodyVersion: row.bodyVersion };
        const header = workflowDefinitionArtifactSharingAdapterV1.canShare({
            artifactId: row.id, header: opened.header, revision: expectedRevision,
        }) ? retargetWorkflowDefinitionArtifactHeaderV1({
            artifactId: row.id, header: opened.header, expectedRevision,
            nextRevision: { headerVersion: row.headerVersion + 1, bodyVersion: row.bodyVersion },
        }) : opened.header;
        const binaryBodies = [body, ...revisions.map(revision => revision.body)]
            .map(body => body.body).filter(body => body !== null && typeof body === 'object');
        const sourceBlobs = new Map<string, ArtifactBlobReferenceV1>();
        const retainReference = (reference: ArtifactBlobReferenceV1) => {
            const existing = sourceBlobs.get(reference.blobId);
            if (existing) {
                if (reference.sizeBytes !== existing.sizeBytes || reference.sha256 !== existing.sha256) {
                    throw new Error('Artifact retained file reference is inconsistent');
                }
                return;
            }
            sourceBlobs.set(reference.blobId, reference);
        };
        binaryBodies.forEach(retainReference);

        const convertBuilds = async (encryption: ArtifactEncryption | null) => {
            if (!row.designBuilds?.length) return {};
            const designBuilds = [];
            const openBuildContent = async (content: StoredJsonContentEnvelope, label: string) => {
                if (!isStoredJsonContentEnvelopeModeCompatible(params.fromMode, content)) {
                    throw new Error(`${label} does not match the source Account mode`);
                }
                const raw = content.t === 'plain' ? content.v : await opened.encryption?.decryptHeaderRaw(content.c);
                return requireObject(raw, label);
            };
            const sealBuildContent = async (value: Record<string, unknown>): Promise<StoredJsonContentEnvelope> => encryption
                ? { t: 'encrypted', c: await encryption.encryptHeader(value) }
                : { t: 'plain', v: value };
            for (const { number, manifest, decisions, blobIds } of row.designBuilds) {
                const value = await openBuildContent(manifest, 'Artifact Design Build manifest');
                const pictures = ArtifactDesignBuildPictureReferencesV1Schema.parse(value);
                const references = pictures.views.flatMap(({ reference, built }) => [reference, built])
                    .filter(picture => picture !== undefined);
                const referenceIds = new Set(references.map(reference => reference.blobId));
                if (referenceIds.size !== blobIds.length || blobIds.some(id => !referenceIds.has(id))) {
                    throw new Error('Artifact Design Build pictures do not match the retained blobs');
                }
                references.forEach(retainReference);
                // The projection is only for blob metadata. Reseal the original manifest without changing it.
                designBuilds.push({
                    number,
                    expectedManifest: manifest,
                    manifest: await sealBuildContent(value),
                    ...(decisions ? { decisions: {
                        expected: decisions,
                        replacement: await sealBuildContent(await openBuildContent(decisions, 'Artifact Design Build decisions')),
                    } } : {}),
                });
            }
            return { designBuilds };
        };

        const convertBlobs = async (encryption: ArtifactEncryption | null) => {
            const blobs = [];
            // Retain only references across uploads, not every historical file's opened bytes.
            for (const [blobId, reference] of sourceBlobs) {
                if (!params.readBlob) throw new Error('Artifact migration binary reader is unavailable');
                if (!params.stageBlob) throw new Error('Artifact migration binary uploader is unavailable');
                const stored = await params.readBlob(row.id, blobId);
                assertAccountEncryptionMigrationScopeCurrent(params.scope);
                if (stored.blobId !== blobId) throw new Error('Artifact migration binary identity changed');
                const bytes = await openArtifactBinaryContent({ reference, content: stored.content, mode: params.fromMode, encryption: opened.encryption })
                    .catch(cannotOpen);
                const sourceBytes = decodeBase64(stored.content.t === 'plain' ? stored.content.v : stored.content.c);
                const expectedContentSha256 = hashArtifactBinaryContent(sourceBytes);
                const content = await sealArtifactBinaryContent(bytes, params.toMode, encryption);
                const staged = ArtifactBlobAccountEncryptionStageV1Schema.parse(await params.stageBlob(row.id, blobId, content));
                assertAccountEncryptionMigrationScopeCurrent(params.scope);
                const encoded = content.t === 'plain' ? content.v : content.c;
                if (staged.t !== content.t || staged.contentSha256 !== hashArtifactBinaryContent(decodeBase64(encoded))) {
                    throw new Error('Artifact migration binary upload integrity changed');
                }
                blobs.push({ blobId, expectedContentSha256, content: staged });
            }
            return blobs;
        };
        if (params.toMode === 'plain') {
            return {
                artifactId: row.id,
                ...(row.reviewGraph ? { reviewGraph: { expected: row.reviewGraph, target: await buildArtifactReviewGraphAccountEncryptionMigration({
                    reviewId: row.id, graph: row.reviewGraph, fromMode: params.fromMode, toMode: params.toMode,
                    sourceEncryption: opened.encryption, targetEncryption: null }).catch(cannotOpen) } } : {}),
                ...(row.actionTriggerDefinitions ? { actionTriggerDefinitions: { expected: row.actionTriggerDefinitions,
                    target: await buildArtifactActionTriggerDefinitionsAccountEncryptionMigration({
                        definitions: row.actionTriggerDefinitions, fromMode: params.fromMode, toMode: params.toMode,
                        sourceEncryption: opened.encryption, targetEncryption: null }).catch(cannotOpen) } } : {}),
                expectedHeaderVersion: row.headerVersion,
                expectedBodyVersion: row.bodyVersion,
                expectedDataEncryptionKey: row.dataEncryptionKey,
                expectedProvenance: row.provenance ?? null,
                expectedProvenanceDataEncryptionKey: row.provenanceDataEncryptionKey ?? null,
                provenance: await sealArtifactRevisionFrame({ mode: 'plain', frame: opened.provenance }),
                provenanceDataEncryptionKey: null,
                recipientKeyEnvelopes: [],
                ...await convertBuilds(null).catch(cannotOpen),
                blobs: await convertBlobs(null),
                header: encodePlainArtifactStoredContent(header),
                body: encodePlainArtifactStoredContent(body),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                revisions: await Promise.all(revisions.map(async revision => ({
                    bodyVersion: revision.bodyVersion, expectedBody: revision.expectedBody,
                    body: encodePlainArtifactStoredContent(revision.body),
                    expectedProvenance: revision.expectedProvenance,
                    provenance: await sealArtifactRevisionFrame({ mode: 'plain', frame: revision.provenance }),
                }))),
            };
        }
        const currentRecipient = params.targetAccountRecipient;
        if (!currentRecipient || currentRecipient.recipientAccountId !== params.scope.scope.accountId) {
            throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
        }
        const sealOwnerKey = async (dataKey: Uint8Array, purpose: typeof dataKeyPurpose | 'artifact-provenance') =>
            (await sealAccountRecipientDataKey({ dataKey, purpose,
                randomBytes: getRandomBytes, recipient: { kind: 'other', recipient: currentRecipient } })).encryptedDataKey;
        const recipients = await readArtifactMigrationRecipients(row, params.scope, params.fromMode, params.readRecipients);
        assertAccountEncryptionMigrationScopeCurrent(params.scope);
        const dataKey = ArtifactEncryption.generateDataEncryptionKey();
        params.withArtifactDataKey?.(row.id, dataKey);
        const hasManagersPart = [opened, ...revisions].some(({ provenance }) => provenance?.managers !== undefined);
        const provenanceDataKey = hasManagersPart ? ArtifactEncryption.generateDataEncryptionKey() : null;
        const artifactEncryption = new ArtifactEncryption(dataKey);
        const item = {
            artifactId: row.id,
            ...(row.reviewGraph ? { reviewGraph: { expected: row.reviewGraph, target: await buildArtifactReviewGraphAccountEncryptionMigration({
                reviewId: row.id, graph: row.reviewGraph, fromMode: params.fromMode, toMode: params.toMode,
                sourceEncryption: opened.encryption, targetEncryption: artifactEncryption }).catch(cannotOpen) } } : {}),
            ...(row.actionTriggerDefinitions ? { actionTriggerDefinitions: { expected: row.actionTriggerDefinitions,
                target: await buildArtifactActionTriggerDefinitionsAccountEncryptionMigration({
                    definitions: row.actionTriggerDefinitions, fromMode: params.fromMode, toMode: params.toMode,
                    sourceEncryption: opened.encryption, targetEncryption: artifactEncryption }).catch(cannotOpen) } } : {}),
            ...await convertBuilds(artifactEncryption).catch(cannotOpen),
            blobs: await convertBlobs(artifactEncryption),
            expectedHeaderVersion: row.headerVersion,
            expectedBodyVersion: row.bodyVersion,
            expectedDataEncryptionKey: row.dataEncryptionKey,
            expectedProvenance: row.provenance ?? null,
            expectedProvenanceDataEncryptionKey: row.provenanceDataEncryptionKey ?? null,
            provenance: await sealArtifactRevisionFrame({ mode: 'e2ee', frame: opened.provenance, dataKey: provenanceDataKey, contentDataKey: dataKey }),
            provenanceDataEncryptionKey: provenanceDataKey === null ? null : await sealOwnerKey(provenanceDataKey, 'artifact-provenance'),
            recipientKeyEnvelopes: await sealArtifactRecipientKeyEnvelopesV1({
                // The Home could read this item until now, so the people it names keep it and the owner's first record names them.
                admits: HOME_READABLE_ITEM_RECIPIENTS_V1, actor: { accountId: params.scope.scope.accountId }, dataKey, contentPurpose: dataKeyPurpose, provenanceDataKey: provenanceDataKey ?? undefined,
                homeId: resolvePortableServerIdentityForRoutingId(params.scope.scope.serverId) ?? undefined,
                recipients,
                randomBytes: getRandomBytes, replaceExisting: true, verifyRecipient }),
            // A plugin's stored files have no recipients and keep their exact header.
            header: ownership.kind === 'ordinary' ? await sealArtifactHeader(artifactEncryption, row.id, header, { ...opened.sealedFor, ownerAccountId: params.scope.scope.accountId })
                : await artifactEncryption.encryptHeader(header),
            body: await artifactEncryption.encryptBody(body),
            dataEncryptionKey: params.fromMode === 'plain'
                && shouldSealArtifactOwnDataKeyCopyV1(header)
                ? encodeBase64(await requireEncryption(params.targetEncryption, 'target Artifact storage')
                    .sealOwnResourceDataKey(dataKey, { custody: 'content-root',
                        ...(libraryPurpose ? { purpose: libraryPurpose, artifactId: row.id } : { purpose: dataKeyPurpose }) }), 'base64')
                : await sealOwnerKey(dataKey, dataKeyPurpose),
            revisions: await Promise.all(revisions.map(async revision => ({
                bodyVersion: revision.bodyVersion, expectedBody: revision.expectedBody,
                body: await artifactEncryption.encryptBody(revision.body),
                expectedProvenance: revision.expectedProvenance,
                provenance: await sealArtifactRevisionFrame({ mode: 'e2ee', frame: revision.provenance, dataKey: provenanceDataKey, contentDataKey: dataKey }),
            }))),
        };
        params.reportSharedRecipients?.(recipients, row.id);
        return item;
    }, { isCurrent: () => params.scope.isCurrent(), sequential: true });
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    return { action: 'migrate', items };
}

/** The owner facts of a step Session the Account's own key doesn't open; `null` stops the change. */
type OpenStepSessionOwnerMetadata = (row: AccountEncryptionMigrationSessionRow) => Promise<StepSessionOwnerFactsForPlain>;

async function buildSessionDirective(params: Readonly<{
    fromMode: 'plain' | 'e2ee';
    toMode: 'plain' | 'e2ee';
    rows: readonly AccountEncryptionMigrationSessionRow[];
    sourceCredentials: AuthCredentials;
    targetCredentials: AuthCredentials | null;
    targetWritePolicy: ReturnType<typeof admitAccountWritePolicy>;
    sourceAccountCurrentness?: AccountEncryptionCurrentnessResponse;
    sourceStorage: AccountScopedStorageContext;
    scope: AccountEncryptionMigrationScope;
    openStepSessionOwnerMetadata?: OpenStepSessionOwnerMetadata;
}>): Promise<AccountEncryptionMigrateSessionsDirective> {
    if (params.rows.length === 0) return { action: 'assert_empty' };
    const seenSessionIds = new Set<string>();
    const targetCredentials = params.targetCredentials;
    if (params.toMode === 'e2ee' && !targetCredentials) {
        throw new Error(
            'Target Account encryption material is unavailable for Sessions',
        );
    }
    const targetMaterial = params.toMode === 'e2ee'
        ? (() => {
            if (!targetCredentials) {
                throw new Error(
                    'Target Account encryption material is unavailable for Sessions',
                );
            }
            return resolveAccountScopedCryptoMaterialFromCredentials(
                targetCredentials, true, true,
            );
        })()
        : null;
    const history = createAccountScopedStoredContentHistoryReader(params.sourceStorage.readPredecessorHistory);
    const buildItem = async (row: AccountEncryptionMigrationSessionRow) => {
        if (seenSessionIds.has(row.id)) {
            throw new Error(
                `Duplicate Session migration row (${row.id})`,
            );
        }
        seenSessionIds.add(row.id);
        const ownerMetadataTargetMode = resolveSessionOwnerMetadataModeV1({
            accountMode: params.toMode, sessionMode: row.encryptionMode, runtimePlacement: row.runtimePlacement,
        });
        const { ownerRead } = await history.open({
            kind: SESSION_OWNER_METADATA_ACCOUNT_SCOPED_KIND,
            mode: params.fromMode, content: row.ownerMetadata,
        }, predecessorHistory => {
            const ownerRead = readSessionLayout1OwnerMetadata({
                // This owner-only inventory comes from the Account migration endpoint.
                access: normalizeSessionAccessProjection({ share: null }, { allowLegacy: true }),
                accountMode: params.fromMode,
                session: row,
                accountCurrentness: params.sourceAccountCurrentness,
                ownerMetadataEnvelope: row.ownerMetadata,
                credentials: params.sourceCredentials,
                readAccountMaterial: () => params.sourceStorage.material,
                ...(predecessorHistory ? { openAccountOwnerMetadata: (material, ciphertext) =>
                    createSessionOwnerMetadataResultOpenerV1(material, predecessorHistory)(ciphertext) } : {}),
            });
            return { status: ownerRead.kind === 'unavailable' && ownerRead.reason === 'invalid_ciphertext'
                ? 'unavailable' : 'settled', ownerRead };
        });
        const currentDisplay = row.encryptionMode ? validateSessionDisplayProjectionV1({
            projection: row.displayProjectionV1, sessionMode: row.encryptionMode,
            metadataVersion: row.metadataVersion, metadataLayoutVersion: row.metadataLayoutVersion,
        }) : null;
        const expectedOwnerDisplay = currentDisplay?.ok ? currentDisplay.projection.owner : undefined;
        const witness = {
            sessionId: row.id,
            ...(expectedOwnerDisplay !== undefined ? { expectedOwnerDisplay } : {}),
            expectedMetadataLayoutVersion: row.metadataLayoutVersion,
        };
        let owner;
        if (ownerRead.kind === 'owner') {
            owner = ownerRead;
        } else {
            const modeMismatch = ownerRead.kind === 'unavailable' && ownerRead.reason === 'account_mode_mismatch';
            const envelope = SessionOwnerMetadataEnvelopeV1Schema.safeParse(row.ownerMetadata);
            const blocked = () => {
                const name = readableSessionDisplayTitle(selectSessionDisplayNameSource(
                    getStorage().getState(), row.id, params.scope.scope.serverId,
                )) ?? row.id;
                return new HappyError(t('settingsAccount.encryptionSessionOwnerUnavailable', { name }), true, {
                    ...(modeMismatch ? { code: 'session_owner_metadata_account_mode_mismatch' } : {}),
                });
            };
            if (!readStepSessionRunId(row.origin) || row.encryptionMode !== 'e2ee'
                || !envelope.success || envelope.data.t !== 'encrypted') throw blocked();

            // The Plain Account can carry the already-retained E2EE tuple back unchanged.
            const step = params.fromMode === 'plain' ? 'retain'
                : modeMismatch ? null : await params.openStepSessionOwnerMetadata?.(row);
            if (step === 'retain') {
                return { ...witness, expectedOwnerMetadata: envelope.data, ownerMetadata: envelope.data };
            }
            if (!step) throw blocked();
            owner = { ownerMetadata: step, ownerMetadataEnvelope: envelope.data };
        }
        // Crossing plaintext loses the Session birth proof, even when the owner record is retained.
        const { sessionId: _birthProof, ...ownerMetadataForConversion } = owner.ownerMetadata;
        const ownerMetadata = ownerMetadataTargetMode === 'plain'
            ? owner.ownerMetadataEnvelope.t === 'plain' ? owner.ownerMetadataEnvelope
                : createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadataForConversion)
            : (() => {
                if (!targetMaterial) {
                    throw new Error(
                        'Target Account encryption material is unavailable for Sessions',
                    );
                }
                return sealSessionOwnerMetadataEnvelopeV1({
                    material: targetMaterial,
                    writePolicy: params.targetWritePolicy,
                    ownerMetadata: ownerMetadataForConversion,
                    randomBytes: getRandomBytes,
                });
            })();
        if (ownerMetadataTargetMode === 'e2ee') {
            if (!targetMaterial) {
                throw new Error(
                    'Target Account encryption material is unavailable for Sessions',
                );
            }
            const reopened = openSessionOwnerMetadataEnvelopeV1({
                accountMode: ownerMetadataTargetMode,
                envelope: ownerMetadata,
                material: targetMaterial,
            });
            if (
                !reopened.ok
                || encodeSessionOwnerMetadataEnvelopeV1(
                    createPlainSessionOwnerMetadataEnvelopeV1(
                        reopened.ownerMetadata,
                    ),
                )
                    !== encodeSessionOwnerMetadataEnvelopeV1(
                        createPlainSessionOwnerMetadataEnvelopeV1(
                            ownerMetadataForConversion,
                        ),
                    )
            ) {
                throw new Error(
                    `Target Session owner metadata verification failed (${row.id})`,
                );
            }
        }
        // The full owner document is already open under the captured Account identity.
        // Only outer/shared admission is needed: the Session DEK is unrelated to this leaf.
        const ownerDisplay = currentDisplay?.ok ? sealSessionOwnerDisplayEnvelopeV1({
            accountMode: params.toMode,
            display: projectSessionOwnerDisplayV1(ownerMetadataForConversion, {
                accountMode: params.toMode,
                isBot: (currentDisplay.projection.shared.t === 'plain'
                    ? currentDisplay.projection.shared.v.display.bot
                    : ownerMetadataForConversion.work?.bot)?.kind === 'bot',
            }),
            material: targetMaterial, writePolicy: params.targetWritePolicy, randomBytes: getRandomBytes,
        }) : null;
        if (ownerDisplay && !ownerDisplay.ok) {
            throw new Error(`Target Session owner display verification failed (${row.id})`);
        }
        return {
            ...witness,
            expectedOwnerMetadata: owner.ownerMetadataEnvelope,
            ownerMetadata,
            ...(ownerDisplay?.ok ? { ownerDisplay: ownerDisplay.envelope } : {}),
        };
    };
    const items: Awaited<ReturnType<typeof buildItem>>[] = [];
    try {
        for (const row of params.rows) items.push(await buildItem(row));
        return { action: 'migrate', items };
    } finally {
        history.dispose();
    }
}

/** Plain Deployment Versions carry their Project audience in the migration inventory. */
export async function readArtifactMigrationRecipients(
    row: AccountEncryptionMigrationArtifactRow,
    scope: AccountEncryptionMigrationScope,
    fromMode: 'plain' | 'e2ee',
    readCensus?: (artifactId: string) => Promise<ArtifactAccessRecipientCensusResponseV1>,
): Promise<readonly ResourceRecipientCensusRowV1[]> {
    if (row.ownership.kind !== 'ordinary') return [];
    const accountId = scope.scope.accountId;
    const versionRecipients = fromMode === 'plain' ? readPlainVersionMigrationRecipients(row) : undefined;
    if (versionRecipients !== undefined) {
        return versionRecipients.filter(recipient => recipient.recipientAccountId !== accountId);
    }
    if (!readCensus) throw new Error('Artifact migration recipient census is unavailable');
    const census = await readCensus(row.id);
    assertAccountEncryptionMigrationScopeCurrent(scope);
    if (census.artifactId !== row.id || census.ownerAccountId !== accountId
        || census.access !== 'owner' || census.encryptionMode !== fromMode
        || (census.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER) !== row.dataEncryptionKey) {
        throw new Error('Artifact migration recipient census changed');
    }
    return census.recipients.filter(recipient => recipient.recipientAccountId !== accountId);
}

export async function buildAccountEncryptionMigrationStorageDirectives(
    params: Readonly<{
        fromMode: 'plain' | 'e2ee';
        toMode: 'plain' | 'e2ee';
        sourceEncryption: Encryption | null;
        targetEncryption: Encryption | null;
        machines: readonly AccountEncryptionMigrationMachineRow[];
        createMachineOwnerShareStatement?: CreateMachineOwnerShareStatement;
        todos: readonly AccountEncryptionMigrationKvRow[];
        workspace?: readonly AccountEncryptionMigrationKvRow[];
        artifacts: readonly AccountEncryptionMigrationArtifactRow[];
        /** The first records use the audiences the Plain Account currently shares with. */
        artifactShares?: ItemSharesV1;
        reportPreparedShares?: (shares: readonly ItemSharesV1[]) => void;
        machinePresetShares?: ItemSharesV1;
        savedSecretShares?: ItemSharesV1;
        discussionsInventory?: DiscussionAccountEncryptionInventoryV1;
        readDiscussionAttachment?: DiscussionMigrationAttachmentTransport['readAttachment'];
        stageDiscussionAttachment?: DiscussionMigrationAttachmentTransport['stageAttachment'];
        sessions: readonly AccountEncryptionMigrationSessionRow[];
        reviewCommentsInventory:
            ReviewCommentAccountEncryptionMigrationInventoryResponseV1;
        sessionOrganizationInventory:
            SessionOrganizationAccountEncryptionMigrationInventory;
        automationsInventory?: AccountEncryptionMigrateAutomationsInventoryResponse;
        plainBrokerReviewAuthority?: Parameters<typeof buildAccountEncryptionMigrationAutomations>[0]['plainBrokerReviewAuthority'];
        targetWritePolicy?: Parameters<typeof buildAccountEncryptionMigrationAutomations>[0]['targetWritePolicy'];
        resolveSession?: Parameters<typeof buildAccountEncryptionMigrationAutomations>[0]['resolveSession'];
        readAutomationTitle?: Parameters<typeof buildAccountEncryptionMigrationAutomations>[0]['readAutomationTitle'];
        stageWorkflowRunFilm?: Parameters<typeof buildAccountEncryptionMigrationAutomations>[0]['stageFilm'];
        sessionSourceCredentials: AuthCredentials;
        sessionTargetCredentials: AuthCredentials | null;
        targetAccountRecipient?: VerifiedOtherResourceRecipientV1;
        targetRecipientHomeId?: string;
        sourceAccountCurrentness?: AccountEncryptionCurrentnessResponse;
        sourceStorage: AccountScopedStorageContext;
        scope: AccountEncryptionMigrationScope;
        /** The network reader captured for this exact Home/Account transition. */
        readArtifactRecipients?: (artifactId: string) => Promise<ArtifactAccessRecipientCensusResponseV1>;
        openStepSessionOwnerMetadata?: OpenStepSessionOwnerMetadata;
        reportSharedRecipients?: (recipients: readonly ResourceRecipientCensusRowV1[]) => void;
        readArtifactBlob?: (artifactId: string, blobId: string) => Promise<ArtifactBlobReadResponseV1>;
        stageArtifactBlob?: (artifactId: string, blobId: string, content: ArtifactBlobStoredContentV1) => Promise<ArtifactBlobAccountEncryptionStageV1>;
        /** The owner's Saved Secret materials read for this exact transition. */
        savedSecretResources?: readonly SavedSecretResourceMaterialV1[];
        savedSecretRecipientCensuses?: SavedSecretMigrationRecipients;
        readKeptSavedSecretOwnerKeys?: () => Promise<readonly Uint8Array[] | undefined>;
        /** Account-owned opaque labels enumerated by their ordinary read routes. */
        privateLabels?: readonly AccountEncryptionMigrationPrivateLabelCandidate[];
        managedMachinePresetsInventory?: ManagedMachinePresetAccountEncryptionMigrationInventoryV1;
    }>,
): Promise<AccountEncryptionMigrationStorageDirectives> {
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    if (params.artifacts.some(row => row.publicAudience === 'retained')) {
        throw new HappyError(t('settingsAccount.encryptionConversionLinksRetained'), false, {
            code: 'migration_incomplete', details: { domain: 'artifacts' },
        });
    }
    const machines = await buildMachineDirective({
        toMode: params.toMode,
        rows: params.machines,
        sourceEncryption: params.sourceEncryption,
        targetEncryption: params.targetEncryption,
        targetAccountRecipient: params.targetAccountRecipient,
        createMachineOwnerShareStatement: params.createMachineOwnerShareStatement,
        scope: params.scope,
    });
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    const hasReviewComments = params.reviewCommentsInventory.items.length > 0;
    const organization = params.sessionOrganizationInventory;
    const sourceCurrentness = params.sourceAccountCurrentness;
    const targetWritePolicy = params.targetWritePolicy ?? admitAccountWritePolicy({
        mode: params.toMode, accountScopedWriteV2At: sourceCurrentness?.accountScopedWriteV2At ?? null,
    });
    const hasRawKvRows = params.todos.length > 0 || Boolean(params.workspace?.length);
    const usesCurrentSourceKv = hasRawKvRows && params.sourceStorage.writePolicy.writeRule === 'current';
    const sourceAccountStorage = params.sourceStorage;
    const sourceKvCipher = usesCurrentSourceKv && sourceAccountStorage.mode === 'e2ee'
        ? createUiAccountKvCipher('e2ee', sourceAccountStorage.material,
            { readPredecessorHistory: sourceAccountStorage.readPredecessorHistory })
        : null;
    const sourceRawEncryption = sourceKvCipher
        ? { decryptRaw: async (ciphertext: string) => (await sourceKvCipher.open(ciphertext)).value }
        : params.sourceEncryption;
    const targetRawEncryption = (() => {
        if (!hasRawKvRows || targetWritePolicy.writeRule !== 'current') return params.targetEncryption;
        if (!params.sessionTargetCredentials) throw new Error('Target Account encryption material is unavailable for KV');
        const material = resolveAccountScopedCryptoMaterialFromCredentials(params.sessionTargetCredentials, true, true);
        const cipher = createUiAccountKvCipher('e2ee', material, { writePolicy: targetWritePolicy });
        return { encryptRaw: cipher.seal, decryptRaw: async (ciphertext: string) => (await cipher.open(ciphertext)).value };
    })();
    const startsRecords = params.fromMode === 'plain' && params.toMode === 'e2ee';
    let artifactShares = startsRecords ? params.artifactShares : undefined;
    const taskShares = startsRecords ? readTaskSharesOfInventory(params.scope.scope.accountId, params.todos) : undefined;
    const commentedArtifactIds = new Set(params.discussionsInventory?.items.flatMap(row => 'recipients' in row && row.commentedArtifactId ? [row.commentedArtifactId] : []));
    const artifactDataKeys = new Map<string, Uint8Array>();
    const artifacts = await buildArtifactDirective({
        fromMode: params.fromMode,
        toMode: params.toMode,
        rows: params.artifacts,
        sourceEncryption: params.sourceEncryption,
        targetEncryption: params.targetEncryption,
        readRecipients: params.readArtifactRecipients,
        reportSharedRecipients: (recipients, artifactId) => {
            params.reportSharedRecipients?.(recipients);
            if (artifactShares) artifactShares = nameShownItemRecipientsV1(artifactShares, artifactId, recipients.map(recipient => recipient.recipientAccountId));
        },
        targetAccountRecipient: params.targetAccountRecipient,
        withArtifactDataKey: (artifactId, dataKey) => { if (commentedArtifactIds.has(artifactId)) artifactDataKeys.set(artifactId, dataKey.slice()); },
        readBlob: params.readArtifactBlob,
        stageBlob: params.stageArtifactBlob,
        scope: params.scope,
    });
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    const shares = [artifactShares, taskShares, startsRecords ? readDiscussionSharesOfInventory(params.discussionsInventory) : undefined,
        startsRecords ? params.machinePresetShares : undefined, startsRecords ? params.savedSecretShares : undefined].filter(record => record !== undefined);
    const workspace = params.workspace === undefined ? undefined : await buildWorkspaceDirective({
        fromMode: params.fromMode, toMode: params.toMode, rows: params.workspace,
        sourceEncryption: sourceRawEncryption, targetEncryption: targetRawEncryption, shares,
    });
    if (workspace) params.reportPreparedShares?.(shares);
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    const sessions = await buildSessionDirective({
        fromMode: params.fromMode,
        toMode: params.toMode,
        rows: params.sessions,
        sourceCredentials: params.sessionSourceCredentials,
        targetCredentials: params.sessionTargetCredentials,
        targetWritePolicy,
        sourceAccountCurrentness: params.sourceAccountCurrentness,
        sourceStorage: sourceAccountStorage,
        scope: params.scope,
        openStepSessionOwnerMetadata: params.openStepSessionOwnerMetadata,
    });
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    const sourceReviewMaterial = params.toMode === 'plain' && hasReviewComments
        ? sourceAccountStorage.material ?? undefined
        : undefined;
    const targetReviewMaterial = params.toMode === 'e2ee' && hasReviewComments && params.sessionTargetCredentials
        ? resolveAccountScopedCryptoMaterialFromCredentials(params.sessionTargetCredentials, true, true)
        : undefined;
    const reviewComments =
        AccountEncryptionMigrateReviewCommentsDirectiveSchema.parse(
            await buildReviewCommentAccountEncryptionMigrationDirective({
                toMode: params.toMode,
                inventory: params.reviewCommentsInventory,
                sourceMaterial: sourceReviewMaterial,
                targetMaterial: targetReviewMaterial,
                targetWritePolicy: params.targetWritePolicy,
                readPredecessorHistory: sourceAccountStorage.readPredecessorHistory,
                openLegacyCiphertext: params.sourceEncryption
                    ? async (ciphertext) =>
                        await params.sourceEncryption!.decryptRaw(
                            ciphertext,
                        )
                    : undefined,
                randomBytes: getRandomBytes,
            }),
        );
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    const sessionOrganization =
        await buildSessionOrganizationAccountEncryptionMigrationDirective({
            toMode: params.toMode,
            inventory: organization,
            targetWritePolicy: params.targetWritePolicy,
            sourceMaterial: sourceAccountStorage.material,
            readPredecessorHistory: sourceAccountStorage.readPredecessorHistory,
            targetCredentials: params.sessionTargetCredentials,
        });
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    const automations = params.automationsInventory
        ? await buildAccountEncryptionMigrationAutomations({ accountId: params.scope.scope.accountId,
            fromMode: params.fromMode, toMode: params.toMode, inventory: params.automationsInventory,
            sourceStorage: sourceAccountStorage, targetCredentials: params.sessionTargetCredentials,
            sourceCredentials: params.sessionSourceCredentials, sourceContentKeyFingerprint: sourceCurrentness?.contentKeyFingerprint,
            targetAccountRecipient: params.targetAccountRecipient, targetRecipientHomeId: params.targetRecipientHomeId,
            stageFilm: params.stageWorkflowRunFilm,
            targetWritePolicy: params.targetWritePolicy, resolveSession: params.resolveSession,
            plainBrokerReviewAuthority: params.plainBrokerReviewAuthority, readAutomationTitle: params.readAutomationTitle })
        : undefined;
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    const savedSecretResources = params.savedSecretResources
        ? await buildAccountEncryptionSavedSecretResourcesDirective({
            accountId: params.scope.scope.accountId, fromMode: params.fromMode, toMode: params.toMode,
            resources: params.savedSecretResources,
            recipientCensuses: params.savedSecretRecipientCensuses,
            targetRecipientHomeId: params.targetRecipientHomeId,
            readSourceOwnerKeys: params.sourceEncryption
                ? () => params.sourceEncryption!.readSavedSecretOwnerKeys?.() ?? Promise.resolve(undefined)
                : params.readKeptSavedSecretOwnerKeys,
            readTargetOwnerKeys: () => params.targetEncryption?.readSavedSecretOwnerKeys?.(undefined, false) ?? Promise.resolve(undefined),
            openSourceDataKey: async encryptedDataKey => params.sourceEncryption
                ? await params.sourceEncryption.decryptEncryptionKey(encryptedDataKey,
                    { ...params.scope.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive' })
                : null,
            ...(params.targetAccountRecipient ? { targetAccountRecipient: params.targetAccountRecipient } : {}),
        })
        : undefined;
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    const privateLabels = params.privateLabels
        ? await buildAccountEncryptionPrivateLabelsDirective({
            accountId: params.scope.scope.accountId,
            fromMode: params.fromMode,
            toMode: params.toMode,
            candidates: params.privateLabels,
            sourceEncryption: params.sourceEncryption,
            targetEncryption: params.targetEncryption,
            ...(params.targetAccountRecipient ? { targetAccountRecipient: params.targetAccountRecipient } : {}),
            scope: params.scope,
        })
        : undefined;
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    const managedMachinePresets = params.managedMachinePresetsInventory
        ? await buildAccountEncryptionManagedMachinePresetsDirective({
            accountId: params.scope.scope.accountId, fromMode: params.fromMode, toMode: params.toMode,
            inventory: params.managedMachinePresetsInventory,
            openSourceDataKey: async envelope => params.sourceEncryption
                ? await params.sourceEncryption.decryptEncryptionKey(envelope,
                    { ...params.scope.scope, dataKeyPurpose: 'machine-preset', workClass: 'interactive' })
                : null,
            ...(params.toMode === 'e2ee' ? { sealOwnDataKey: async (dataKey: Uint8Array) =>
                encodeBase64(await requireEncryption(params.targetEncryption, 'target Preset storage')
                    .sealOwnResourceDataKey(dataKey, { custody: 'content-root', purpose: 'machine-preset' }), 'base64') } : {}),
            ...(params.targetAccountRecipient ? { targetAccountRecipient: params.targetAccountRecipient } : {}),
        }) : undefined;
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    const discussionTaskKeys = new Set(params.discussionsInventory?.items.flatMap(row => 'taskKey' in row ? [row.taskKey] : []));
    const taskDataKeys = new Map<string, TaskDiscussionMigrationDataKeys>();
    let todos: AccountEncryptionMigrateTodosDirective;
    let discussions: AccountEncryptionMigrateDiscussionsDirectiveV1 | undefined;
    try {
        todos = await buildAccountEncryptionTodosDirective({
            fromMode: params.fromMode, toMode: params.toMode, rows: params.todos,
            sourceEncryption: params.sourceEncryption, targetEncryption: params.targetEncryption, scope: params.scope,
            sourceRawEncryption, targetRawEncryption,
            targetAccountRecipient: params.targetAccountRecipient,
            reportSharedRecipients: params.reportSharedRecipients,
            withTaskDataKeys: (key, keys) => {
                if (discussionTaskKeys.has(key)) taskDataKeys.set(key, { source: keys.source?.slice() ?? null, target: keys.target?.slice() ?? null });
            },
        });
        if (params.discussionsInventory) discussions = await buildAccountEncryptionDiscussionsDirective({
            inventory: params.discussionsInventory, fromMode: params.fromMode, toMode: params.toMode,
            sourceEncryption: params.sourceEncryption, scope: params.scope, taskDataKeys, artifactDataKeys,
            readAttachment: params.readDiscussionAttachment, stageAttachment: params.stageDiscussionAttachment,
            reportSharedRecipients: params.reportSharedRecipients,
            targetAccountRecipient: params.targetAccountRecipient,
        });
    } finally {
        for (const keys of taskDataKeys.values()) {
            keys.source?.fill(0);
            keys.target?.fill(0);
        }
        for (const dataKey of artifactDataKeys.values()) dataKey.fill(0);
    }
    return {
        ...(automations ? { automations } : {}),
        ...(savedSecretResources ? { savedSecretResources } : {}),
        ...(privateLabels ? { privateLabels } : {}),
        ...(managedMachinePresets ? { managedMachinePresets } : {}),
        ...(discussions ? { discussions } : {}),
        machines,
        todos,
        ...(workspace ? { workspace } : {}),
        artifacts,
        sessions,
        reviewComments,
        sessionOrganization,
        pets: { action: 'assert_empty' },
    };
}
