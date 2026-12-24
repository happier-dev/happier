import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import type { ItemRecipientAdmissionV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { readItemShareAdmissions } from '@/sync/ops/teams/shareRecordTransport';
import { formatSavedSecretCatalogReferenceV1, formatSavedSecretCatalogFingerprintV1, SavedSecretCatalogEntryV1Schema, SavedSecretResourceEnvelopeCensusRequestV1Schema, SavedSecretResourceEnvelopeCensusResponseV1Schema, SavedSecretResourceOwedEnvelopeCensusResponseV1Schema, type SavedSecretGrantAutomationScopeV1, type SavedSecretResourceEnvelopeCensusRecipientV1, type SavedSecretResourceMaterialV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { listAccountSettingsSavedSecretReferences, listSavedSecretPersonalImportSourceReferencesV1, listSavedSecretReferenceCatalogRefsV1, promotePersonalSavedSecretReference,
    promoteLegacyInferenceSavedSecretReferenceV1, promoteLegacyVoiceSavedSecretReferenceV1,
    type SavedSecretLegacyInferenceCredentialV1, type SavedSecretLegacyChatCredentialV1, type SavedSecretLegacyVoiceCredentialV1,
    deriveSavedSecretImportResourceIdV1, hasLegacySavedSecretSourceV1, readSavedSecretTransferSourceV1, type SavedSecretUnreadableImportV1, type SavedSecretReferenceCatalogsV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import type { AccountSettingsHistorySavedSecretTransferV1 } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { openSavedSecretResourceStoredContentV1, sealSavedSecretResourceStoredContentV1, SavedSecretResourceContentV1Schema, sealSavedSecretResourceRecipientEnvelopesV1, prepareSavedSecretResourceUpdateContentV1, isHostedWorkerConsentAllowedOnE2eeAccount, type HostedWorkerSecretConsentV1, type SavedSecretExternalSourceV1, type SavedSecretResourceContentV1, type SavedSecretResourceSourceV1, type SavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { SavedSecretBackupRekeyRequiredV1Schema, type SavedSecretBackupRekeyRequiredV1, SavedSecretResourceActionErrorCodeV1Schema, SHARED_SAVED_SECRET_ACTION_PATHS_V1, SharedSavedSecretCreateInputV1Schema, SharedSavedSecretPromoteInputV1Schema, SharedSavedSecretMutationOutputV1Schema, SavedSecretResourceEnvelopeRepairOutputV1Schema, SharedSavedSecretPromoteOutputV1Schema, type SharedSavedSecretUpdateInputV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import type { HostedTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import type { SavedSecret } from '@happier-dev/protocol/profiles/backendProfileSchema';
import type { SavedSecretLegacyImportResult, SavedSecretVerifiedImportReference } from '@/sync/domains/settings/savedSecretTypes';
import { bindHomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';

import { readSavedSecretCatalog, readSavedSecretCatalogInContext, readSavedSecretReferenceInContext,
    type SavedSecretReferenceRevisionProof } from '@/sync/api/account/apiSavedSecretCatalog';
import { prepareRemoteHostCatalogMutationInContext, readRemoteHostCatalogRowInContext } from '@/sync/api/account/apiRemoteHostCatalog';
import { openRemoteHostCatalogContentV1, REMOTE_HOST_ACCOUNT_CIPHER_KIND_V1, RemoteHostCatalogRecordV1Schema,
    type RemoteHostCatalogRowMutationV1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import { prepareNotificationChannelCatalogMutationInContext, readNotificationChannelCatalogRowInContext } from '@/sync/api/account/apiNotificationChannelCatalog';
import { NotificationChannelCatalogRecordV1Schema, type NotificationChannelCatalogMutationV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { withProfileAccount, admitProfileAccount, readProfileCatalogInContext, readProfileTransferSourceInContext, prepareProfileRecordMutationsInContext, type ProfileAccountContext } from '@/sync/api/account/apiProfileCatalog';
import { loadAiLaunchProfileArtifacts, resolveProfileCatalogAuthorityV1, removeTransferredProfileSourcesV1, listTransferredProfileIdsV1 } from '@happier-dev/protocol/profiles/read';
import type { ArtifactSharingResourceV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { requireOneShotAccountSettingsMutationApplied, syncSettings } from '@/sync/engine/settings/syncSettings';
import { openAccountSettingsStoredContent } from '@/sync/domains/settings/accountSettingsNormalization';
import { normalizeAccountSettingsHistoryAfterTransfer } from '@/sync/engine/settings/accountSettingsHistoryRestore';
import type { AccountSettingsHistorySavedSecretRecoveryV1 } from '@happier-dev/protocol/account/settings/accountSettingsHistoryClientV1';
import { materializeSavedSecretResources } from '@/sync/engine/settings/materializeSavedSecretResources';
import { applySavedSecretCatalogEntryAcknowledgement } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { decryptSecretValueWithKeys, type SecretString } from '@/sync/encryption/secretSettings';
import { decryptSecretValueForAccount } from '@happier-dev/protocol/crypto/settingsSecretStringsV1';
import type { AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { resolveSettingsSecretsKeySet } from '@/sync/encryption/resolveSettingsSecretsKeySet';
import { AccountStorageCurrentnessUnavailableError, resolveAccountStorageContext } from '@/sync/encryption/accountStorageContext';
import { fetchAccountEncryptionMode } from '@/sync/api/account/apiAccountEncryptionMode';
import type { Encryption } from '@/sync/encryption/encryption';
import type { ProfileRecordV1, ProfileRowV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import type { ProfileCatalogSnapshotV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';
import { requestHomeDomain } from '@/sync/api/home/homeServerActionTransport';
import { isActionApprovalDeclinedErrorCode, parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { homeDomainActionFailureFromDomainFailure, homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import { readSafeFailureDetails, type ActionFailureContext } from '@/utils/errors/alertActionFailure';
import { HappyError } from '@/utils/errors/errors';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readHomeAccountDepartures, readHomeAccountReadRevision } from '@/sync/runtime/orchestration/homeAccountChange';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import { sealOwnerSavedSecretResourceEnvelope } from '@/sync/encryption/savedSecretOwnerEnvelope';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';
import { isTeamActionApprovalPendingError, runTeamAction, type HomeDomainFailure } from '@/sync/ops/teams/teamActionClient';
import { captureSavedSecretReferenceCatalogsInContext, captureSavedSecretNotificationChannelsInContext, prepareSavedSecretReferenceCatalogMutationsInContext,
    publishAcknowledgedSavedSecretReferenceCatalogsInContext, resolveSavedSecretReferenceContentInContext,
    type SavedSecretReferenceContent, type SavedSecretReferenceStorage,
    type SavedSecretReferenceCatalogFacets, type SavedSecretReferenceCatalogKey } from './savedSecretReferenceCatalogs';
import type { SavedSecretCatalogRevisionsV1, SavedSecretReferenceCensusV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { parseSavedSecretRefV1, type SharedSavedSecretReferenceSelectionV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { awaitActionApprovalResult } from '@/components/approvals/actionApprovalContinuation';
import type { SavedSecretPrivateCreationApprovalOptions } from '@/components/secrets/useSavedSecretCatalog';
import { prepareManagedMachinePresetSavedSecretPromotionRewritesInContext } from '@/sync/ops/machines/machinePresetCollectionClientImpl';

export type { SavedSecretLegacyImportResult } from '@/sync/domains/settings/savedSecretTypes';
export { openSavedSecretDisclosureInContext, recordSavedSecretDisclosureInContext, isSavedSecretDisclosureStorageCurrentInContext } from './savedSecretDisclosure';
export { copyUsedSavedSecretResourcesToTeam, type SavedSecretTeamCopy, type SavedSecretTeamCopyResult } from './savedSecretResourceTeamCopy';
export { deleteSavedSecretResource, projectSavedSecretResourceDeleteFailure, type SavedSecretResourceDeleteResult } from './savedSecretDeletion';

type SavedSecretMutationOutput = Readonly<{ resourceId: string; revision: number }>;
/** The outer plaintext Action already owns policy and live input custody. */
export type SavedSecretAdmittedMutationExecute = typeof runTeamAction;
type SavedSecretApprovalHandlers<T> = Readonly<{
    onApprovalSucceeded?: (value: T) => void | Promise<void>;
    onApprovalFailed?: (code: string, failure?: ActionExecuteFailure) => void;
}>;

type HealthySavedSecretResourceMaterialV1 = Extract<
    SavedSecretResourceMaterialV1,
    Readonly<{ resourceId: string }>
>;

function isHealthySavedSecretResourceMaterialV1(
    resource: SavedSecretResourceMaterialV1,
): resource is HealthySavedSecretResourceMaterialV1 {
    return 'resourceId' in resource;
}

type SavedSecretRecipientPreparationPending = Readonly<{
    status: 'pending';
    skippedRecipientAccountIds?: readonly string[];
}>;

type SavedSecretRecipientPreparation = Readonly<{ preparation?: SavedSecretRecipientPreparationPending }>;
const SAVED_SECRET_RECIPIENT_PREPARATION_PENDING = { preparation: { status: 'pending' } } as const;

export type SavedSecretResourceOperationResult =
    | (Readonly<{ ok: true }> & SavedSecretRecipientPreparation)
    | Readonly<{ ok: false; reason: 'changed' | 'unavailable' | 'failed' | 'outcome_unknown' | 'recipient_mode_unsupported';
        failure?: Readonly<{ code: string; context?: ActionFailureContext; actionFailure?: ActionExecuteFailure }> }>;

export type SavedSecretResourceUpdateResult = SavedSecretResourceOperationResult
    | Readonly<{ ok: false; reason: 'backup_rekey_required'; details: SavedSecretBackupRekeyRequiredV1;
        failure?: Exclude<SavedSecretResourceOperationResult, Readonly<{ ok: true }>>['failure'] }>;

type SavedSecretUpdateApprovalHandlers = Readonly<{
    onApprovalSucceeded?: (value: SavedSecretMutationOutput & SavedSecretRecipientPreparation) => void | Promise<void>;
    onApprovalFailed?: (code: string, result: Exclude<SavedSecretResourceUpdateResult, Readonly<{ ok: true }>>) => void;
}>;

/** Safe diagnostic projection shared by Saved Secret mutation consumers. */
export function projectSavedSecretResourceOperationFailure(failure: HomeDomainFailure<string>,
    actionFailure?: ActionExecuteFailure,
): Exclude<SavedSecretResourceOperationResult, Readonly<{ ok: true }>> {
    const canonicalFailure = actionFailure ?? homeDomainActionFailureFromDomainFailure('secrets', {
        ...failure, ...(failure.details === undefined ? {} : { details: readSafeFailureDetails(failure.details) }),
    });
    const code = canonicalFailure.errorCode;
    return { ok: false, reason: operationFailureReason(failure.kind),
        ...(code ? { failure: { code, actionFailure: canonicalFailure, context: {
            ...readSafeFailureDetails(failure.details), kind: failure.kind,
            ...(failure.httpStatus === undefined ? {} : { httpStatus: failure.httpStatus }),
        } } } : {}) };
}

/** Both private Action and shared Resource updates consume the same Home refusal. */
export function projectSavedSecretResourceUpdateFailure(failure: HomeDomainFailure<string>,
    actionFailure?: ActionExecuteFailure,
): Exclude<SavedSecretResourceUpdateResult, Readonly<{ ok: true }>> {
    if (failure.code === 'backup_rekey_required') {
        const details = SavedSecretBackupRekeyRequiredV1Schema.safeParse(failure.details);
        if (details.success) return { ...projectSavedSecretResourceOperationFailure(failure, actionFailure),
            reason: 'backup_rekey_required', details: details.data };
    }
    return projectSavedSecretResourceOperationFailure(failure, actionFailure);
}

export function readSavedSecretResourceApprovalFailure(code: string, failure?: ActionExecuteFailure) {
    const actionFailure = readActionFailureEnvelope(failure) ?? undefined;
    return [homeDomainFailureFromActionFailure(actionFailure ?? { errorCode: code }), actionFailure] as const;
}

export function readSavedSecretResourceOperationError(error: unknown): HomeDomainFailure<string> | null {
    const actionFailure = parseActionExecuteFailure(error)
        ?? (error && typeof error === 'object' && 'actionFailure' in error ? readActionFailureEnvelope(error.actionFailure) : null);
    if (actionFailure) return homeDomainFailureFromActionFailure(actionFailure);
    if (error instanceof HappyError && error.code) {
        return homeDomainFailureFromActionFailure({
            ...(error.requestId === undefined ? {} : { requestId: error.requestId }),
            ...(error.effectAttempted === undefined ? {} : { effectAttempted: error.effectAttempted }),
            ...(error.failureCause === undefined ? {} : { failureCause: error.failureCause }),
            errorCode: error.code, details: { ...readSafeFailureDetails(error.details),
                ...(error.status === undefined ? {} : { httpStatus: error.status }) },
        });
    }
    return error instanceof AccountStorageCurrentnessUnavailableError
        ? homeDomainFailureFromActionFailure({ errorCode: error.code }) : null;
}

export function projectSavedSecretResourceOperationError(error: unknown): Exclude<SavedSecretResourceOperationResult, Readonly<{ ok: true }>> {
    const failure = readSavedSecretResourceOperationError(error);
    return failure ? projectSavedSecretResourceOperationFailure(failure) : { ok: false, reason: 'failed' };
}

function projectSavedSecretResourceUpdateError(error: unknown): Exclude<SavedSecretResourceUpdateResult, Readonly<{ ok: true }>> {
    const failure = readSavedSecretResourceOperationError(error);
    return failure ? projectSavedSecretResourceUpdateFailure(failure) : { ok: false, reason: 'failed' };
}

export type SavedSecretPromotionResult =
    | Readonly<{ ok: true; resourceRef: string }>
    | Exclude<SavedSecretResourceOperationResult, Readonly<{ ok: true }>>;

export type SavedSecretCreationResult =
    | (Readonly<{ ok: true; resourceRef: string; revision: number }> & SavedSecretRecipientPreparation)
    | Exclude<SavedSecretResourceOperationResult, Readonly<{ ok: true }>>;

export function operationFailureReason(kind: 'conflict' | 'outcome_unknown' | string): Exclude<SavedSecretResourceOperationResult, Readonly<{ ok: true }>>['reason'] {
    if (kind === 'recipient_mode_unsupported') return 'recipient_mode_unsupported';
    if (kind === 'conflict') return 'changed';
    if (kind === 'outcome_unknown') return 'outcome_unknown';
    return 'failed';
}

type RemoteHostReferenceCapture = NonNullable<SavedSecretReferenceCensusV1['remoteHosts']>;
async function captureRemoteHostReferences(context: ProfileAccountContext, { mode, material, history }: SavedSecretReferenceContent): Promise<Readonly<{
    hosts: SavedSecretReferenceCatalogsV1['remoteHostRecords']; capture: RemoteHostReferenceCapture;
}> | null> {
    // Consumes the caller's admitted mode; Home's census fence decides it again at the write.
    context.assertCurrent();
    const row = await readRemoteHostCatalogRowInContext(context);
    if (row.status === 'absent') return { hosts: undefined, capture: { revision: 'absent', resourceRefs: [] } };
    if (row.status === 'deleted') return { hosts: null, capture: { revision: row.revision, resourceRefs: [] } };
    if (row.status !== 'present') return null;
    const opened = await history.open({ kind: REMOTE_HOST_ACCOUNT_CIPHER_KIND_V1, mode, content: row.content },
        predecessorHistory => openRemoteHostCatalogContentV1({ content: row.content, mode, material, predecessorHistory }));
    if (opened.status !== 'ready') return null;
    context.assertCurrent();
    return { hosts: opened.hosts, capture: { revision: row.revision,
        resourceRefs: [...new Set(opened.hosts.flatMap(host => [host.ssh.passwordSecretRef, host.ssh.identityPrivateKeySecretRef])
            .filter((ref): ref is string => typeof ref === 'string'))] } };
}
function profileReferenceCensus(catalog: Extract<ProfileCatalogSnapshotV1, { status: 'ready' }>, accountMode: 'plain' | 'e2ee',
    artifactsById: ReadonlyMap<string, ArtifactSharingResourceV1> | undefined, remoteHosts: RemoteHostReferenceCapture,
    catalogs: SavedSecretCatalogRevisionsV1, notificationChannels: NonNullable<SavedSecretReferenceCensusV1['notificationChannels']>) {
    const artifacts = [...(artifactsById?.values() ?? [])].map(artifact => {
        if (!artifact.revision || !artifact.access) throw new Error('saved_secret_artifact_census_unavailable');
        return { artifactId: artifact.artifactId, ...artifact.revision };
    });
    return { accountMode, remoteHosts, catalogs, notificationChannels, profileTransferRevision: catalog.controlRevision, ...(artifacts.length ? { artifacts } : {}), profiles: {
        referenceGuardRevision: catalog.referenceGuardRevision,
        rows: [
            ...catalog.records.map(({ record, revision }) => ({ id: record.id, revision })),
            ...(catalog.tombstones ?? []).map(({ id, revision }) => ({ id, revision })),
        ],
    } };
}

export type SavedSecretReferenceStateCaptureResult =
    | Readonly<{ ok: false; reason: 'changed' | 'unavailable' }>
    | Readonly<{
        ok: true;
        baseline: Awaited<ReturnType<typeof readProfileTransferSourceInContext>>;
        profiles: Extract<ProfileCatalogSnapshotV1, { status: 'ready' }>;
        catalogs: SavedSecretReferenceCatalogsV1 & Readonly<{ artifactsById: ReadonlyMap<string, ArtifactSharingResourceV1> }>;
        referenceCensus: SavedSecretReferenceCensusV1;
    }>;

/** One complete captured source/reference inventory for composite credential mutations. */
export async function captureSavedSecretReferenceStateInContext(context: ProfileAccountContext, accountMode: 'plain' | 'e2ee',
    expected: Readonly<{ expectedSettingsVersion?: number; expectedProfileTransferRevision?: number | 'absent';
        onProfilePage?: NonNullable<Parameters<typeof readProfileCatalogInContext>[2]>['onPage']; storage?: SavedSecretReferenceStorage }> = {},
): Promise<SavedSecretReferenceStateCaptureResult> {
    try {
        const content = await resolveSavedSecretReferenceContentInContext(context, accountMode, expected.storage);
        const [profiles, remoteHosts, referenceCatalogs, notificationChannels, baseline] = await Promise.all([
            readProfileCatalogInContext(context, undefined, { readSourceBaseline: true, onPage: expected.onProfilePage }),
            captureRemoteHostReferences(context, content),
            captureSavedSecretReferenceCatalogsInContext(context, content),
            captureSavedSecretNotificationChannelsInContext(context, content),
            readProfileTransferSourceInContext(context),
        ]).finally(content.history.dispose);
        context.assertCurrent();
        if (profiles.status !== 'ready' || !remoteHosts || !referenceCatalogs || !notificationChannels) return { ok: false, reason: 'unavailable' };
        if (baseline.mode !== accountMode
            || expected.expectedSettingsVersion !== undefined && baseline.source.version !== expected.expectedSettingsVersion
            || expected.expectedProfileTransferRevision !== undefined && profiles.controlRevision !== expected.expectedProfileTransferRevision) {
            return { ok: false, reason: 'changed' };
        }
        const control = profiles.control?.record ?? null;
        const effectiveSource = control && resolveProfileCatalogAuthorityV1({ rawSettings: baseline.source.raw, control }) === 'destination'
            ? removeTransferredProfileSourcesV1(baseline.source.raw, listTransferredProfileIdsV1(control)) : baseline.source.raw;
        const artifactsById = await loadAiLaunchProfileArtifacts([...profiles.records.map(row => row.record),
            ...(Array.isArray(effectiveSource.profiles) ? effectiveSource.profiles : [])],
            { read: (id, options) => context.workflowArtifacts.read(id, options) });
        context.assertCurrent();
        const catalogs = { ...referenceCatalogs.catalogs, notificationChannels: notificationChannels.catalog,
            profileRecords: profiles.records.map(({ record }) => record), artifactsById, profileControl: control,
            remoteHostRecords: remoteHosts.hosts };
        listSavedSecretReferenceCatalogRefsV1(catalogs);
        return { ok: true, baseline, profiles, catalogs,
            referenceCensus: profileReferenceCensus(profiles, accountMode, artifactsById, remoteHosts.capture, referenceCatalogs.revisions, notificationChannels.census) };
    } catch {
        try { context.assertCurrent(); }
        catch { return { ok: false, reason: 'changed' }; }
        return { ok: false, reason: 'unavailable' };
    }
}

export type SavedSecretResourceRecipientReadiness =
    | Readonly<{ ok: true; revision: number; recipients: readonly SavedSecretResourceEnvelopeCensusRecipientV1[] }>
    | Readonly<{ ok: false; failure: HomeDomainFailure<string> }>
    /** Local refusal when the census has no stable revision. */
    | Readonly<{ ok: false; code: string }>;

/**
 * The owner's per-recipient view of one E2EE resource: who is authorized, whether
 * each can hold an envelope at all (Plain Account, encryption not set up, keys
 * inconsistent) and whether their envelope is prepared. It is the one census
 * reader; envelope preparation consumes the same answer.
 */
export async function readSavedSecretResourceRecipientReadiness(params: Readonly<{
    scope: ServerAccountScope;
    resourceId: string;
}>): Promise<SavedSecretResourceRecipientReadiness> {
    const recipients: SavedSecretResourceEnvelopeCensusRecipientV1[] = [];
    let revision: number | null = null;
    let cursor: string | undefined;
    do {
        const request = bindHomeDomainHttpRequestV1({
            transport: { method: 'GET', path: '/v1/account/saved-secrets/resources/envelope-census' },
            inputSchema: SavedSecretResourceEnvelopeCensusRequestV1Schema,
            input: { resourceId: params.resourceId, ...(cursor ? { cursor } : {}), limit: 100 },
        });
        const census = await requestHomeDomain({
            scope: params.scope,
            path: request.path,
            method: request.method,
            effect: 'read',
            input: request.body,
            schema: SavedSecretResourceEnvelopeCensusResponseV1Schema,
            errorSchema: SavedSecretResourceActionErrorCodeV1Schema,
        });
        if (!census.ok) return census;
        // A page from another revision describes a different audience.
        if (revision !== null && census.value.revision !== revision) return { ok: false, code: 'resource_changed' };
        revision = census.value.revision;
        recipients.push(...census.value.recipients);
        cursor = census.value.nextCursor ?? undefined;
    } while (cursor);
    return revision === null ? { ok: false, code: 'invalid' } : { ok: true, revision, recipients };
}

async function repairSavedSecretResourceEnvelopesBestEffort(params: Readonly<{
    scope: ServerAccountScope;
    resourceId: string;
    expectedRevision: number;
    resourceDataKey: Uint8Array;
    storedContent: SavedSecretResourceStoredContentV1 | null;
}>): Promise<SavedSecretRecipientPreparation> {
    try {
        const census = await readSavedSecretResourceRecipientReadiness(params);
        if (!census.ok || census.revision !== params.expectedRevision) {
            return SAVED_SECRET_RECIPIENT_PREPARATION_PENDING;
        }
        const unavailable = census.recipients.filter(recipient => recipient.readiness.status === 'unavailable');
        const admits = (await readItemShareAdmissions(params.scope, 'saved_secret'))(params.resourceId);
        const repaired = await writeSavedSecretResourceRecipientEnvelopes({ ...params, admits, recipients: census.recipients });
        const unrecorded = census.recipients.some(recipient => recipient.envelopeStatus !== 'prepared'
            && recipient.account.accountId !== params.scope.accountId && !admits(recipient.account.accountId));
        if (repaired && unavailable.length === 0 && !unrecorded) return {};
        const skippedRecipientAccountIds = unavailable.flatMap(recipient =>
            recipient.signedXWingRecipient ? [] : [recipient.account.accountId]);
        return skippedRecipientAccountIds.length > 0
            ? { preparation: { status: 'pending', skippedRecipientAccountIds } }
            : SAVED_SECRET_RECIPIENT_PREPARATION_PENDING;
    } catch {
        // The resource mutation already completed. A later census can settle preparation.
        return SAVED_SECRET_RECIPIENT_PREPARATION_PENDING;
    }
}

/** Seals and writes the envelopes the census says are owed at one revision; nothing owed writes nothing. */
async function writeSavedSecretResourceRecipientEnvelopes(params: Readonly<{
    scope: ServerAccountScope;
    resourceId: string;
    expectedRevision: number;
    resourceDataKey: Uint8Array;
    storedContent: SavedSecretResourceStoredContentV1 | null;
    recipients: readonly SavedSecretResourceEnvelopeCensusRecipientV1[];
    admits: ItemRecipientAdmissionV1;
    signal?: AbortSignal;
}>): Promise<boolean> {
    const keyEnvelopes = await sealSavedSecretResourceRecipientEnvelopesV1({
        recipients: params.recipients, admits: params.admits, resourceDataKey: params.resourceDataKey, randomBytes: getRandomBytes,
        purpose: 'saved-secret', homeId: getServerProfileById(params.scope.serverId)?.serverIdentityId,
        actor: {
            accountId: params.scope.accountId,
            readXWingPublicKey: async () => {
                const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
                const account = await captureLazyActionAccountContext(params.scope.serverId, params.signal);
                try {
                    if (account.accountId !== params.scope.accountId) return null;
                    const { encryption } = await account.resolveAccountEncryption(params.signal);
                    const publicKey = await encryption?.readOwnAccountXWingPublicKey();
                    account.assertCurrent();
                    return publicKey;
                } finally {
                    account.dispose();
                }
            },
        },
    });
    if (keyEnvelopes.length === 0) return true;
    // An old envelope doesn't say what it belongs to: only a key that opens this Secret's own content is sent on.
    if (!openSavedSecretResourceStoredContentV1({ resourceId: params.resourceId, mode: 'e2ee',
        storedContent: params.storedContent, resourceDataKey: params.resourceDataKey })) return false;
    const repaired = await requestHomeDomain({
        scope: params.scope,
        path: '/v1/account/saved-secrets/resources/envelopes/repair',
        method: 'POST',
        effect: 'write',
        input: {
            resourceId: params.resourceId,
            expectedRevision: params.expectedRevision,
            keyEnvelopes,
        },
        schema: SavedSecretResourceEnvelopeRepairOutputV1Schema,
        ...(params.signal ? { signal: params.signal } : {}),
    });
    return repaired.ok;
}

async function repairCatalogedSavedSecretResourceEnvelopesBestEffort(params: Readonly<{
    scope: ServerAccountScope;
    resource: HealthySavedSecretResourceMaterialV1;
    expectedRevision: number;
    decryptDataKeyEnvelope: (encryptedDataKey: string) => Promise<Uint8Array | null>;
}>): Promise<SavedSecretRecipientPreparation> {
    if (!params.resource.recipientEnvelope) return SAVED_SECRET_RECIPIENT_PREPARATION_PENDING;
    const resourceDataKey = await params.decryptDataKeyEnvelope(params.resource.recipientEnvelope.encryptedDataKey);
    if (!resourceDataKey) return SAVED_SECRET_RECIPIENT_PREPARATION_PENDING;
    try {
        return await repairSavedSecretResourceEnvelopesBestEffort({
            scope: params.scope,
            resourceId: params.resource.resourceId,
            expectedRevision: params.expectedRevision,
            resourceDataKey,
            storedContent: params.resource.storedContent,
        });
    } finally {
        resourceDataKey.fill(0);
    }
}

/**
 * Prepares every owed recipient envelope of one owned E2EE resource at its
 * current revision, opening the data key from this owner's own envelope. Used
 * after an approved write and by the owner's explicit "Finish sharing".
 */
export async function repairApprovedSavedSecretResourceEnvelopesBestEffort(params: Readonly<{
    scope: ServerAccountScope;
    resourceId: string;
    expectedRevision: number;
    decryptDataKeyEnvelope?: (encryptedDataKey: string) => Promise<Uint8Array | null>;
}>): Promise<SavedSecretRecipientPreparation> {
    return await withProfileAccount<SavedSecretRecipientPreparation>(params.scope, undefined, async (context, mode) => {
        if (mode !== 'e2ee') return {};
        const { encryption } = await context.resolveAccountEncryption();
        if (!encryption) return SAVED_SECRET_RECIPIENT_PREPARATION_PENDING;
        const catalog = await readSavedSecretCatalogInContext(context, undefined,
            { resourceId: params.resourceId, expectedRevision: params.expectedRevision });
        context.assertCurrent();
        if (!catalog.ok) return SAVED_SECRET_RECIPIENT_PREPARATION_PENDING;
        const resource = catalog.resources.find((candidate): candidate is HealthySavedSecretResourceMaterialV1 => (
            isHealthySavedSecretResourceMaterialV1(candidate)
            && candidate.resourceId === params.resourceId
        ));
        if (!resource || resource.entry.revision !== params.expectedRevision) return SAVED_SECRET_RECIPIENT_PREPARATION_PENDING;
        return await repairCatalogedSavedSecretResourceEnvelopesBestEffort({
            scope: params.scope,
            resource,
            expectedRevision: params.expectedRevision,
            decryptDataKeyEnvelope: params.decryptDataKeyEnvelope ?? (encryptedDataKey => encryption.decryptEncryptionKey(encryptedDataKey, { ...params.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive' })),
        });
    }).catch(() => SAVED_SECRET_RECIPIENT_PREPARATION_PENDING);
}

const owedSavedSecretEnvelopeSweeps = createScopedResolutionSingleFlight<void>();

/**
 * Prepares the envelopes this Account owes as a custodian, without changing any
 * resource.
 *
 * A recipient becomes able to open a shared Saved Secret only once the
 * custodian has wrapped its data key for that recipient's content key, and the
 * mutation paths do that only for the mutation they are already performing. A
 * recipient who became E2EE-ready afterwards — or whose own content key
 * changed — therefore waits for a custodian mutation that may never come. This
 * sweep closes that gap from the Saved Secrets surface: it asks the Home's
 * census which authorized recipients are ready and still lack a usable
 * envelope, and prepares exactly those.
 *
 * Both Home routes it reaches are custodian-only and E2EE-only, so a resource
 * received from someone else, or one this Account keeps in plaintext, is not
 * asked about at all.
 */
export async function repairCustodiedSavedSecretResourceEnvelopesBestEffort(params: Readonly<{
    scope: ServerAccountScope;
    encryption: Pick<Encryption, 'decryptEncryptionKey'>;
    /** Closing the surface releases its demand. A concurrent Team repair can keep the sweep running. */
    signal?: AbortSignal;
}>): Promise<void> {
    const { scope, signal } = params;
    // Demand after a Home change or credential replacement must get its own census.
    const key = JSON.stringify([serverAccountScopeKeySuffix(scope), readHomeAccountDepartures(scope.serverId),
        readHomeAccountReadRevision(scope.serverId)]);
    try {
        await owedSavedSecretEnvelopeSweeps.run(key, sharedSignal =>
            sweepOwedSavedSecretResourceEnvelopes({ ...params, signal: sharedSignal }), { signal });
    } catch (error) {
        // A surface closing ends its own demand normally.
        if (!signal?.aborted) throw error;
    }
}

async function sweepOwedSavedSecretResourceEnvelopes(params: Parameters<typeof repairCustodiedSavedSecretResourceEnvelopesBestEffort>[0]): Promise<void> {
    const signal = params.signal;
    // One custodian-wide census names only what is owed; a sweep with nothing owed stops after it.
    const owed = await requestHomeDomain({
        scope: params.scope,
        path: '/v1/account/saved-secrets/resources/envelope-census/owed',
        method: 'GET',
        effect: 'read',
        input: undefined,
        schema: SavedSecretResourceOwedEnvelopeCensusResponseV1Schema,
        ...(signal ? { signal } : {}),
    });
    if (!owed.ok || owed.value.resources.length === 0 || signal?.aborted) return;
    // A replaced recovery key leaves this Account's own envelope owed; its retained copy opens through recovery history.
    const ownEnvelopeOwed = owed.value.resources.some(census =>
        census.recipients.some(recipient => recipient.account.accountId === params.scope.accountId));
    let catalog = await readSavedSecretCatalog(params.scope, signal, ownEnvelopeOwed ? 'read' : undefined);
    // A browser refuses the preference on an earlier Home at another origin; other people's envelopes are still repaired.
    if (!catalog.ok && ownEnvelopeOwed && !signal?.aborted) catalog = await readSavedSecretCatalog(params.scope, signal);
    if (!catalog.ok) return;
    const admissions = await readItemShareAdmissions(params.scope, 'saved_secret', signal);
    for (const census of owed.value.resources) {
        if (signal?.aborted) return;
        const resource = catalog.resources.find((candidate): candidate is HealthySavedSecretResourceMaterialV1 => (
            isHealthySavedSecretResourceMaterialV1(candidate) && candidate.resourceId === census.resourceId
            && candidate.encryptionMode === 'e2ee' && candidate.entry.relationship === 'owner'));
        // The census and the owner's own envelope must describe the same revision.
        if (!resource?.recipientEnvelope || resource.entry.revision !== census.revision) continue;
        const resourceDataKey = await params.encryption.decryptEncryptionKey(resource.recipientEnvelope.encryptedDataKey, {
            // The owner's own copy may need recovery history, which only interactive work reads.
            ...params.scope, dataKeyPurpose: 'saved-secret', signal, ...(ownEnvelopeOwed ? { workClass: 'interactive' as const } : {}),
        }).catch(() => null);
        if (!resourceDataKey) continue;
        try {
            if (signal?.aborted) return;
            await writeSavedSecretResourceRecipientEnvelopes({ scope: params.scope, resourceId: census.resourceId,
                expectedRevision: census.revision, resourceDataKey, storedContent: resource.storedContent, recipients: census.recipients, admits: admissions(census.resourceId), ...(signal ? { signal } : {}) }).catch(() => false);
        } finally {
            resourceDataKey.fill(0);
        }
    }
}

/**
 * Sealing and the owner envelope have one owner for standalone and atomic domain writes. Explicit hosted worker
 * consents (a token the person chose to let their Home use, e.g. to deploy) store the value readable by that Home.
 * On an end-to-end encrypted Account the Home admits only the consents the shared allowlist names, so any other is
 * refused here with the Home's own code before the value leaves the device. No other secret is ever stored plain here.
 */
type ConnectedAccountSavedSecret = Extract<SavedSecretResourceContentV1, { v: 3 }>;
type HomeCloudSessionCredentialCopy = ConnectedAccountSavedSecret['cloudSessionCredential'];

export async function prepareSavedSecretResourceCreateInContext(
    context: Pick<ProfileAccountContext, 'resolveAccountEncryption' | 'assertCurrent' | 'accountId'>
        & Partial<Pick<ProfileAccountContext, 'request' | 'serverIdentityId'>>,
    accountMode: 'plain' | 'e2ee',
    input: Readonly<{ resourceId: string; displayName: string; kind: SavedSecret['kind']; value?: string; source?: SavedSecretResourceSourceV1 | ConnectedAccountSavedSecret['source'];
        accountGrants: readonly string[]; teamGrants: readonly string[]; groupGrants: readonly string[];
        hostedWorkerConsents?: readonly HostedWorkerSecretConsentV1[];
        cloudSessionCredential?: HomeCloudSessionCredentialCopy }>,
): Promise<Readonly<{ input: ReturnType<typeof SharedSavedSecretCreateInputV1Schema.parse>;
    resourceDataKey: Uint8Array | null; dispose(): void }>> {
    const hostedWorkerConsents = input.hostedWorkerConsents?.length ? [...input.hostedWorkerConsents] : undefined;
    const linkedLogin = input.source?.kind === 'qualified-connected-account';
    if (accountMode === 'e2ee' && hostedWorkerConsents?.some(consent => !isHostedWorkerConsentAllowedOnE2eeAccount(consent, linkedLogin))) {
        throw new HappyError('Home-readable secret refused on an end-to-end encrypted Account', false,
            { code: 'account_mode_mismatch', effectAttempted: false });
    }
    const mode = hostedWorkerConsents ? 'plain' : accountMode;
    const { encryption } = await context.resolveAccountEncryption();
    context.assertCurrent();
    if (mode === 'e2ee' && !encryption) throw new Error('saved_secret_encryption_unavailable');
    const resourceDataKey = mode === 'e2ee' ? getRandomBytes(32) : null;
    try {
        const name = input.displayName;
        const kind = input.kind;
        const source = input.source;
        const content = SavedSecretResourceContentV1Schema.parse(source?.kind === 'qualified-connected-account'
            ? { v: 3, name, kind, source, ...(hostedWorkerConsents ? { hostedWorkerConsents } : {}),
                ...(input.cloudSessionCredential ? { cloudSessionCredential: input.cloudSessionCredential } : {}) }
            : source
                ? { v: 2, name, kind, source }
                : { v: 1, name, kind, value: input.value, ...(hostedWorkerConsents ? { hostedWorkerConsents } : {}) });
        const storedContent = resourceDataKey
            ? sealSavedSecretResourceStoredContentV1({ resourceId: input.resourceId, mode: 'e2ee', resourceDataKey, content, randomBytes: getRandomBytes })
            : sealSavedSecretResourceStoredContentV1({ resourceId: input.resourceId, mode: 'plain', content });
        const keyEnvelopes = encryption && resourceDataKey
            ? [await sealOwnerSavedSecretResourceEnvelope(context, resourceDataKey, encryption)] : [];
        const prepared = SharedSavedSecretCreateInputV1Schema.parse({ resourceId: input.resourceId, displayName: input.displayName,
            kind: input.kind, encryptionMode: mode, storedContent, accountGrants: [...input.accountGrants],
            teamGrants: [...input.teamGrants], groupGrants: [...input.groupGrants], ...(keyEnvelopes.length ? { keyEnvelopes } : {}) });
        context.assertCurrent();
        return { input: prepared, resourceDataKey, dispose: () => { resourceDataKey?.fill(0); } };
    } catch (error) { resourceDataKey?.fill(0); throw error; }
}

type SavedSecretResourceCreationResult<TSuccess> =
    | TSuccess
    | Readonly<{ ok: false; reason: Exclude<Extract<SavedSecretResourceOperationResult, { ok: false }>['reason'], 'outcome_unknown'>;
        failure?: Extract<SavedSecretResourceOperationResult, { ok: false }>['failure'] }>
    | Readonly<{ ok: false; reason: 'outcome_unknown'; failure?: Extract<SavedSecretResourceOperationResult, { ok: false }>['failure'];
        verifyOutcome?: () => Promise<SavedSecretResourceCreationResult<TSuccess>> }>;

export type SavedSecretCatalogResourceCreationResult = SavedSecretResourceCreationResult<Readonly<{
    ok: true; resourceRefs: ReadonlyMap<string, string>; resourceFingerprints: ReadonlyMap<string, string>;
}>>;

/** Read back the immutable sent operation; an uncertain receipt never authorizes another write. */
function catalogCreationOutcomeVerifier<TSuccess extends Extract<SavedSecretCatalogResourceCreationResult, { ok: true }>>(params: Readonly<{
    scope: ServerAccountScope;
    originalContext: ProfileAccountContext;
    input: ReturnType<typeof SharedSavedSecretPromoteInputV1Schema.parse>;
    success: TSuccess;
    verifyIntent?: (context: ProfileAccountContext) => Promise<TSuccess | null>;
}>): () => Promise<SavedSecretResourceCreationResult<TSuccess>> {
    const credentialScopeKey = resolveAuthCredentialsScopeKey(params.originalContext.credentials);
    const mode = params.input.referenceCensus.accountMode;
    const creations = [params.input, ...(params.input.additionalSavedSecretResources ?? [])];
    const mutations = params.input.catalogMutations ?? {};
    const keys = Object.keys(mutations) as SavedSecretReferenceCatalogKey[];
    const unknown = (): SavedSecretResourceCreationResult<TSuccess> => ({ ok: false, reason: 'outcome_unknown', verifyOutcome: verify });
    const verify = async (): Promise<SavedSecretResourceCreationResult<TSuccess>> => {
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        let context: ProfileAccountContext | undefined;
        try {
            if (!params.originalContext.accountLifetime.isCurrent()) return unknown();
            context = await captureLazyActionAccountContext(params.scope.serverId);
            if (context.accountId !== params.scope.accountId
                || resolveAuthCredentialsScopeKey(context.credentials) !== credentialScopeKey
                || await context.resolveAccountMode() !== mode) return unknown();
            const content = await resolveSavedSecretReferenceContentInContext(context, mode);
            const catalogs = await captureSavedSecretReferenceCatalogsInContext(context, content, keys).finally(content.history.dispose);
            if (!catalogs || keys.some(key => {
                const mutation = mutations[key];
                return !mutation || catalogs.revisions[key] !== (mutation.expectedRevision === 'absent' ? 0 : mutation.expectedRevision + 1)
                    || !sameStrictJsonValue(catalogs.storedContents[key], mutation.content);
            })) return unknown();
            const material = await readSavedSecretCatalogInContext(context);
            if (!material.ok) return unknown();
            const resources: HealthySavedSecretResourceMaterialV1[] = [];
            for (const creation of creations) {
                const matching = material.resources.filter((row): row is HealthySavedSecretResourceMaterialV1 => isHealthySavedSecretResourceMaterialV1(row)
                    && row.resourceId === creation.resourceId);
                if (matching.length !== 1 || !isHealthySavedSecretResourceMaterialV1(matching[0]!)) return unknown();
                const resource = matching[0]!;
                const audience = resource.entry.audience;
                if (resource.entry.relationship !== 'owner'
                    || (resource.entry.owner?.accountId ?? resource.entry.ownerAccountId) !== context.accountId
                    || resource.entry.revision !== 1 || resource.entry.materialStatus !== 'ready' || !resource.entry.capabilities.use
                    || resource.encryptionMode !== creation.encryptionMode
                    || !sameStrictJsonValue(resource.storedContent, creation.storedContent)
                    || !audience || audience.accounts.length || audience.teams.length || audience.groups.length
                    || creation.accountGrants?.length || creation.teamGrants?.length || creation.groupGrants?.length) return unknown();
                const envelopes = creation.keyEnvelopes ?? [];
                if (creation.encryptionMode === 'plain') {
                    if (envelopes.length || resource.recipientEnvelope !== null) return unknown();
                } else {
                    const envelope = envelopes[0];
                    if (envelopes.length !== 1 || !envelope || envelope.recipientAccountId !== context.accountId
                        || !sameStrictJsonValue(resource.recipientEnvelope, {
                            encryptedDataKey: envelope.encryptedDataKey,
                            recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint,
                        })) return unknown();
                }
                resources.push(resource);
            }
            const encryption = resources.some(resource => resource.encryptionMode === 'e2ee')
                ? (await context.resolveAccountEncryption()).encryption : null;
            const currentContext = context;
            const opened = await materializeSavedSecretResources({ resources,
                decryptDataKeyEnvelope: (encryptedDataKey, dataKeyPurpose) => encryption
                    ? encryption.decryptEncryptionKey(encryptedDataKey, { serverId: currentContext.serverId, accountId: currentContext.accountId,
                        dataKeyPurpose, workClass: 'interactive' })
                    : Promise.resolve(null) });
            if (resources.some(resource => !opened.entries.some(entry => entry.ref === resource.entry.ref
                && entry.materialStatus === 'ready' && entry.capabilities.use))) return unknown();
            const success = params.verifyIntent ? await params.verifyIntent(context) : params.success;
            if (!success) return unknown();
            const currentMode = encryption
                ? (await resolveAccountStorageContext(context.credentials, { encryption, request: context.request, usage: 'fresh-authority' })).mode
                : (await fetchAccountEncryptionMode(context.credentials, { request: context.request, usage: 'fresh-authority' })).mode;
            context.assertCurrent();
            if (!params.originalContext.accountLifetime.isCurrent() || currentMode !== mode) return unknown();
            return success;
        } catch { return unknown(); }
        finally { context?.dispose(); }
    };
    return verify;
}

/** Prove the sourceful part of the same sent transaction, never a reconstructed save. */
async function verifyFullCreationIntentInContext(context: ProfileAccountContext,
    input: ReturnType<typeof SharedSavedSecretPromoteInputV1Schema.parse>,
    settings: Readonly<Record<string, unknown>>,
): Promise<number | null> {
    const census = input.referenceCensus;
    if ('scope' in census || input.expectedSettingsVersion === undefined) return null;
    const mutations = input.catalogMutations ?? {};
    const profileRows = new Map<string, ProfileRowV1>();
    const captured = await captureSavedSecretReferenceStateInContext(context, census.accountMode, {
        onProfilePage: page => { if (page.status === 'listed') for (const row of page.rows) profileRows.set(row.id, row); },
    });
    if (!captured.ok) return null;
    const expectedSettingsVersion = input.expectedSettingsVersion + (input.nextSettings === null ? 0 : 1);
    if (captured.baseline.source.version !== expectedSettingsVersion
        || !sameStrictJsonValue(captured.baseline.source.raw, settings)) return null;
    const nextRevision = (revision: number | 'absent') => revision === 'absent' ? 0 : revision + 1;
    // The current top-only/null-Settings transaction keeps the Profile guard;
    // the sourceful general transaction advances it exactly once, even with no Profile edits.
    const topOnly = input.nextSettings === null && input.profileMutations.length === 0
        && (input.remoteHostMutation !== undefined || input.notificationChannelMutation !== undefined)
        && Object.keys(mutations).length === 0;
    const changedProfiles = new Map(input.profileMutations.map(row => [row.id, row]));
    const postCatalogs = census.catalogs ? { ...census.catalogs } : undefined;
    for (const key of Object.keys(mutations) as SavedSecretReferenceCatalogKey[]) {
        if (!postCatalogs) return null;
        postCatalogs[key] = nextRevision(mutations[key]!.expectedRevision);
    }
    const expectedCensus = { ...census,
        ...(postCatalogs ? { catalogs: postCatalogs } : {}),
        profiles: { referenceGuardRevision: topOnly ? census.profiles.referenceGuardRevision : nextRevision(census.profiles.referenceGuardRevision),
            rows: census.profiles.rows.map(row => ({ ...row, revision: row.revision + (changedProfiles.has(row.id) ? 1 : 0) })) },
        ...(input.notificationChannelMutation ? { notificationChannels: {
            revision: nextRevision(input.notificationChannelMutation.expectedRevision),
            resourceRefs: input.notificationChannelMutation.savedSecretRevisions.map(row => row.resourceRef),
        } } : {}),
        ...(input.remoteHostMutation ? { remoteHosts: {
            revision: nextRevision(input.remoteHostMutation.expectedRevision),
            resourceRefs: input.remoteHostMutation.referencedSavedSecretRevisions.map(row =>
                formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: row.resourceId })),
        } } : {}),
    };
    if (!sameStrictJsonValue(captured.referenceCensus, expectedCensus)) return null;
    for (const mutation of input.profileMutations) {
        const row = profileRows.get(mutation.id);
        if (!row || row.revision !== nextRevision(mutation.expectedRevision)
            || !sameStrictJsonValue(row.content, mutation.content)) return null;
    }
    if (input.notificationChannelMutation) {
        const row = await readNotificationChannelCatalogRowInContext({
            request: (path, init) => context.request(path, init, { retry: 'none' }),
            isCurrent: context.accountLifetime.isCurrent,
        });
        if (row.status !== 'present' || row.revision !== nextRevision(input.notificationChannelMutation.expectedRevision)
            || !sameStrictJsonValue(row.content, input.notificationChannelMutation.content)) return null;
    }
    if (input.remoteHostMutation) {
        const row = await readRemoteHostCatalogRowInContext(context);
        if (row.status !== 'present' || row.revision !== nextRevision(input.remoteHostMutation.expectedRevision)
            || !sameStrictJsonValue(row.content, input.remoteHostMutation.content)) return null;
    }
    context.assertCurrent();
    return expectedSettingsVersion;
}

export type SavedSecretFullReferenceResourceMutationCapture = Readonly<{
    rawSettings: Readonly<Record<string, unknown>>;
    settingsVersion: number;
    catalogs: SavedSecretReferenceCatalogsV1;
    catalogRevisions: SavedSecretCatalogRevisionsV1;
    resourceRefs: ReadonlyMap<string, string>;
    resourceFingerprints: ReadonlyMap<string, string>;
    context: ProfileAccountContext;
    accountMode: 'plain' | 'e2ee';
}>;
export type SavedSecretFullReferenceResourceMutationCandidate = Readonly<{
    settings: Readonly<Record<string, unknown>>;
    catalogs: SavedSecretReferenceCatalogsV1;
}>;

export type SavedSecretFullReferenceResourceCreationResult = SavedSecretResourceCreationResult<Readonly<{
    ok: true; settingsVersion: number; resourceRefs: ReadonlyMap<string, string>; resourceFingerprints: ReadonlyMap<string, string>;
}>>;

export type SavedSecretResourceCreationDraft = SavedSecret | Readonly<{
    id: string; name: string; kind: SavedSecret['kind']; source: SavedSecretExternalSourceV1;
}>;

type ConnectedAccountSavedSecretDraft = Readonly<Pick<ConnectedAccountSavedSecret, 'name' | 'kind' | 'source'>
    & { id: string; hostedWorkerConsents: readonly HostedWorkerSecretConsentV1[]; cloudSessionCredential?: HomeCloudSessionCredentialCopy }>;

type SavedSecretStandaloneResourceCreationParams = Readonly<{
    scope: ServerAccountScope;
    resources: readonly (SavedSecretResourceCreationDraft | ConnectedAccountSavedSecretDraft)[];
    referenceScope: 'resources';
    termsAcceptance?: HostedTermsAcceptance;
    executeAdmittedMutation?: SavedSecretAdmittedMutationExecute;
}>;

async function prepareCreationDraftInContext(context: ProfileAccountContext, accountMode: 'plain' | 'e2ee',
    resource: SavedSecretResourceCreationDraft | ConnectedAccountSavedSecretDraft) {
    return prepareSavedSecretResourceCreateInContext(context, accountMode, {
        resourceId: resource.id, displayName: resource.name, kind: resource.kind,
        ...('source' in resource ? { source: resource.source } : { value: resource.encryptedValue.value }),
        ...('hostedWorkerConsents' in resource ? { hostedWorkerConsents: resource.hostedWorkerConsents } : {}),
        ...('cloudSessionCredential' in resource ? { cloudSessionCredential: resource.cloudSessionCredential } : {}),
        accountGrants: [], teamGrants: [], groupGrants: [],
    });
}

type SavedSecretCatalogResourceCreationParams = Readonly<{
    scope: ServerAccountScope;
    resources: readonly SavedSecretResourceCreationDraft[];
    referenceScope?: 'catalogs';
    catalogKeys: readonly SavedSecretReferenceCatalogKey[];
    selectedSecrets?: readonly SharedSavedSecretReferenceSelectionV1[];
    mutateCatalogs: (capture: Readonly<{
        catalogs: SavedSecretReferenceCatalogFacets;
        catalogRevisions: Partial<SavedSecretCatalogRevisionsV1>;
        resourceRefs: ReadonlyMap<string, string>;
        resourceFingerprints: ReadonlyMap<string, string>;
        context: ProfileAccountContext;
        accountMode: 'plain' | 'e2ee';
    }>) => Readonly<{ catalogs: SavedSecretReferenceCatalogFacets }>
        | Readonly<{ ok: false; reason: 'changed' | 'unavailable' }>
        | Promise<Readonly<{ catalogs: SavedSecretReferenceCatalogFacets }>
            | Readonly<{ ok: false; reason: 'changed' | 'unavailable' }>>;
}> & SavedSecretApprovalHandlers<Extract<SavedSecretCatalogResourceCreationResult, { ok: true }>>;
export type SavedSecretFullReferenceResourceCreationParams = Readonly<{
    scope: ServerAccountScope;
    resources: readonly SavedSecret[];
    referenceScope: 'full';
    originalSource?: Readonly<{ rawSettings: Readonly<Record<string, unknown>>; settingsVersion: number }>;
    /** Preserve exact material proofs already admitted by the notification source owner. */
    notificationSavedSecretRevisions?: readonly SavedSecretReferenceRevisionProof[];
    mutateCatalogs: (capture: SavedSecretFullReferenceResourceMutationCapture) => SavedSecretFullReferenceResourceMutationCandidate
        | Readonly<{ ok: false; reason: 'changed' | 'unavailable' }>
        | Promise<SavedSecretFullReferenceResourceMutationCandidate | Readonly<{ ok: false; reason: 'changed' | 'unavailable' }>>;
}> & SavedSecretApprovalHandlers<Extract<SavedSecretFullReferenceResourceCreationResult, { ok: true }>>;

/**
 * A Connected Account credential whose declared secret fields are held by new
 * Saved Secret resources: the resources and the credential that references
 * them commit in the resource owner's one transaction, or neither does.
 */
export async function createSavedSecretResourcesWithConnectedAccountCredentialInContext(
    context: ProfileAccountContext,
    params: Readonly<{
        scope: ServerAccountScope;
        secrets: readonly Readonly<{ resourceId: string; displayName: string; kind: SavedSecret['kind']; value: string }>[];
        credential: NonNullable<ReturnType<typeof SharedSavedSecretPromoteInputV1Schema.parse>['connectedAccountCredentialMutation']>;
    }>,
): Promise<Readonly<{ status: 'applied'; credential?: { success: true; credentialRevision: string; configurationRevision: string | null } }>
    | Readonly<{ status: 'conflict' | 'unavailable' | 'outcome_unknown' | 'invalid' }>> {
    const prepared: Awaited<ReturnType<typeof prepareSavedSecretResourceCreateInContext>>[] = [];
    try {
        if (context.serverId !== params.scope.serverId || context.accountId !== params.scope.accountId || !params.secrets.length) return { status: 'unavailable' };
        return await admitProfileAccount<Awaited<ReturnType<typeof createSavedSecretResourcesWithConnectedAccountCredentialInContext>>>(context, async (_context, accountMode) => {
            for (const secret of params.secrets) {
                prepared.push(await prepareSavedSecretResourceCreateInContext(context, accountMode, { ...secret,
                    accountGrants: [], teamGrants: [], groupGrants: [] }));
            }
            const [first, ...additional] = prepared;
            const input = SharedSavedSecretPromoteInputV1Schema.parse({ ...first!.input,
                ...(additional.length ? { additionalSavedSecretResources: additional.map(resource => resource.input) } : {}),
                nextSettings: null, profileMutations: [], referenceCensus: { scope: 'catalogs', accountMode, catalogs: {} },
                connectedAccountCredentialMutation: params.credential });
            // The Connected Account parent already owns admission and approval.
            const outcome = await requestHomeDomain({ scope: params.scope,
                path: SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote'], method: 'POST', effect: 'write',
                input, schema: SharedSavedSecretPromoteOutputV1Schema,
                signal: context.invocationSignal, requestAuthority: context });
            context.assertResultCurrent('write');
            if (outcome.ok) {
                if (outcome.value.resourceId !== first!.input.resourceId) return { status: 'outcome_unknown' };
                return { status: 'applied', ...(outcome.value.connectedAccountCredential
                    ? { credential: { success: true, ...outcome.value.connectedAccountCredential } } : {}) };
            }
            if (outcome.failure.kind === 'outcome_unknown') return { status: 'outcome_unknown' };
            return { status: outcome.failure.kind === 'conflict' ? 'conflict' : 'invalid' };
        });
    } catch {
        return { status: 'unavailable' };
    } finally {
        for (const resource of prepared) resource.dispose();
    }
}

/** New credentials and their existing destination bindings commit through one S2 transaction. */
export function createSavedSecretResourcesWithCatalogMutation(params: SavedSecretFullReferenceResourceCreationParams): Promise<SavedSecretFullReferenceResourceCreationResult>;
export function createSavedSecretResourcesWithCatalogMutation(params: SavedSecretCatalogResourceCreationParams): Promise<SavedSecretCatalogResourceCreationResult>;
export function createSavedSecretResourcesWithCatalogMutation(params: SavedSecretStandaloneResourceCreationParams): Promise<SavedSecretCatalogResourceCreationResult>;
export async function createSavedSecretResourcesWithCatalogMutation(
    params: SavedSecretFullReferenceResourceCreationParams | SavedSecretCatalogResourceCreationParams | SavedSecretStandaloneResourceCreationParams,
): Promise<SavedSecretFullReferenceResourceCreationResult | SavedSecretCatalogResourceCreationResult> {
    try {
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const context = await captureLazyActionAccountContext(params.scope.serverId);
        try {
            return params.referenceScope === 'full'
                ? await createSavedSecretResourcesWithCatalogMutationInContext(context, params)
                : params.referenceScope === 'resources'
                    ? await createSavedSecretResourcesWithCatalogMutationInContext(context, params)
                    : await createSavedSecretResourcesWithCatalogMutationInContext(context, params);
        } finally { context.dispose(); }
    } catch (error) {
        if (isTeamActionApprovalPendingError(error)) throw error;
        return projectSavedSecretResourceOperationError(error);
    }
}

/** Borrow the initiating Account lifetime; only the caller disposes this context. */
export function createSavedSecretResourcesWithCatalogMutationInContext(context: ProfileAccountContext, params: SavedSecretFullReferenceResourceCreationParams): Promise<SavedSecretFullReferenceResourceCreationResult>;
export function createSavedSecretResourcesWithCatalogMutationInContext(context: ProfileAccountContext, params: SavedSecretCatalogResourceCreationParams): Promise<SavedSecretCatalogResourceCreationResult>;
export function createSavedSecretResourcesWithCatalogMutationInContext(context: ProfileAccountContext, params: SavedSecretStandaloneResourceCreationParams): Promise<SavedSecretCatalogResourceCreationResult>;
export async function createSavedSecretResourcesWithCatalogMutationInContext(
    context: ProfileAccountContext,
    params: SavedSecretFullReferenceResourceCreationParams | SavedSecretCatalogResourceCreationParams | SavedSecretStandaloneResourceCreationParams,
): Promise<SavedSecretFullReferenceResourceCreationResult | SavedSecretCatalogResourceCreationResult> {
    const prepared: Awaited<ReturnType<typeof prepareSavedSecretResourceCreateInContext>>[] = [];
    try {
        if (context.serverId !== params.scope.serverId || context.accountId !== params.scope.accountId) {
            return { ok: false, reason: 'changed' };
        }
        context.assertCurrent();
        if (params.referenceScope === 'resources') {
            if (!params.resources.length || new Set(params.resources.map(resource => resource.id)).size !== params.resources.length) {
                return { ok: false, reason: 'unavailable' };
            }
            return await admitProfileAccount<SavedSecretCatalogResourceCreationResult>(context, async (_context, accountMode) => {
                for (const resource of params.resources) prepared.push(await prepareCreationDraftInContext(context, accountMode, resource));
                const [first, ...additional] = prepared;
                const terms = params.termsAcceptance ? { termsAcceptance: params.termsAcceptance } : {};
                const input = SharedSavedSecretPromoteInputV1Schema.parse({ ...first!.input, ...terms,
                    ...(additional.length ? { additionalSavedSecretResources: additional.map(resource => ({ ...resource.input, ...terms })) } : {}),
                    nextSettings: null, profileMutations: [], referenceCensus: { scope: 'catalogs', accountMode, catalogs: {} } });
                const execute = params.executeAdmittedMutation ?? runTeamAction;
                const outcome = await execute({ scope: params.scope, actionId: 'secrets.shared.promote', input,
                    parse: value => SharedSavedSecretPromoteOutputV1Schema.parse(value) });
                context.assertResultCurrent('write');
                if (outcome.kind !== 'succeeded') return projectSavedSecretResourceOperationFailure(outcome.failure);
                if (outcome.value.resourceId !== first!.input.resourceId) return { ok: false, reason: 'outcome_unknown' };
                const resourceRefs = new Map(params.resources.map(resource => [resource.id,
                    formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resource.id })]));
                return { ok: true, resourceRefs, resourceFingerprints: new Map([...resourceRefs].map(([id, ref]) => [id,
                    formatSavedSecretCatalogFingerprintV1({ ref, source: 'shared_resource', revision: 1 })!])) };
            });
        }
        if (params.referenceScope === 'full') {
            if (!params.resources.length || new Set(params.resources.map(resource => resource.id)).size !== params.resources.length) {
                return { ok: false, reason: 'unavailable' };
            }
            return await admitProfileAccount<SavedSecretFullReferenceResourceCreationResult>(context, async (_context, accountMode, material, _policy, readPredecessorHistory) => {
                const captured = await captureSavedSecretReferenceStateInContext(context, accountMode, { storage: { mode: accountMode, material, readPredecessorHistory } });
                if (!captured.ok) return captured;
                const { catalogs, profiles, baseline, referenceCensus } = captured;
                if (params.originalSource && (params.originalSource.settingsVersion !== baseline.source.version
                    || !sameStrictJsonValue(params.originalSource.rawSettings, baseline.source.raw))) {
                    return { ok: false, reason: 'changed' };
                }
                const catalogRevisions = referenceCensus.catalogs;
                const artifactsById = catalogs.artifactsById;
                if (!catalogRevisions || !artifactsById) return { ok: false, reason: 'unavailable' };
                const resourceRefs = new Map(params.resources.map(resource => [resource.id,
                    formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resource.id })]));
                const resourceFingerprints = new Map([...resourceRefs].map(([id, ref]) => [id,
                    formatSavedSecretCatalogFingerprintV1({ ref, source: 'shared_resource', revision: 1 })!]));
                const candidate = await params.mutateCatalogs({ rawSettings: baseline.source.raw, settingsVersion: baseline.source.version,
                    catalogs, catalogRevisions, resourceRefs, resourceFingerprints, context, accountMode });
                context.assertCurrent();
                if ('ok' in candidate) return candidate;
                // These admitted facets are source proof, not callback-owned mutation destinations.
                if (candidate.catalogs.artifactsById !== artifactsById
                    || !sameStrictJsonValue(candidate.catalogs.profileControl, catalogs.profileControl)
                    || candidate.catalogs.profileRecords.length !== profiles.records.length
                    || candidate.catalogs.profileRecords.some(record => !profiles.records.some(row => row.record.id === record.id))) {
                    return { ok: false, reason: 'unavailable' };
                }
                if (!sameStrictJsonValue(candidate.catalogs.notificationChannels, catalogs.notificationChannels)
                    && !NotificationChannelCatalogRecordV1Schema.safeParse(candidate.catalogs.notificationChannels).success) {
                    return { ok: false, reason: 'unavailable' };
                }
                if (!sameStrictJsonValue(candidate.catalogs.remoteHostRecords, catalogs.remoteHostRecords)
                    && !RemoteHostCatalogRecordV1Schema.safeParse({ v: 1, hosts: candidate.catalogs.remoteHostRecords }).success) {
                    return { ok: false, reason: 'unavailable' };
                }
                let nextSettings = { ...candidate.settings };
                let nextCatalogs = candidate.catalogs;
                for (const resource of params.resources) {
                    // Fresh destination bindings already use the supplied resource ref.
                    // Only a real candidate personal record needs canonical promotion/removal.
                    if (!readSavedSecretTransferSourceV1(nextSettings).secrets.some(secret => secret.id === resource.id)) continue;
                    const promoted = promotePersonalSavedSecretReference(nextSettings, { secretId: resource.id,
                        expectedUpdatedAt: resource.updatedAt, sharedSecretRef: resourceRefs.get(resource.id)! }, nextCatalogs);
                    const { settings, ...rewrittenCatalogs } = promoted;
                    nextSettings = { ...settings };
                    nextCatalogs = { ...nextCatalogs, ...rewrittenCatalogs };
                }
                if ([...resourceRefs.values()].some(ref => listAccountSettingsSavedSecretReferences(nextSettings, ref, nextCatalogs).length === 0)) {
                    return { ok: false, reason: 'unavailable' };
                }
                const pendingResourceIds = params.resources.map(resource => resource.id);
                const pendingRevisions = pendingResourceIds.map(resourceId => ({ resourceId, expectedRevision: 1 }));
                const nextRecords = new Map(nextCatalogs.profileRecords.map(record => [record.id, record]));
                const profileMutations = await prepareProfileRecordMutationsInContext(context, {
                    records: profiles.records.flatMap(row => {
                        const record = nextRecords.get(row.record.id)!;
                        return sameStrictJsonValue(record, row.record) ? [] : [{ record, revision: row.revision }];
                    }), expectedMode: accountMode, catalog: profiles, artifactsById, savedSecretRevisions: pendingRevisions,
                });
                const catalogMutations = await prepareSavedSecretReferenceCatalogMutationsInContext(context, {
                    catalogs: nextCatalogs, previousCatalogs: catalogs, revisions: catalogRevisions, accountMode,
                    sourceSettingsVersion: baseline.source.version, pendingResourceIds,
                });
                let notificationChannelMutation: NotificationChannelCatalogMutationV1 | undefined;
                if (!sameStrictJsonValue(nextCatalogs.notificationChannels, catalogs.notificationChannels)) {
                    const record = nextCatalogs.notificationChannels;
                    const census = referenceCensus.notificationChannels;
                    if (!record || !census) return { ok: false, reason: 'unavailable' };
                    notificationChannelMutation = await prepareNotificationChannelCatalogMutationInContext(context, {
                        record, expectedRevision: census.revision, expectedMode: accountMode, pendingResourceIds,
                        ...(params.notificationSavedSecretRevisions === undefined ? {} : {
                            savedSecretRevisions: [...params.notificationSavedSecretRevisions, ...pendingRevisions],
                        }),
                        ...(census.revision === 'absent' ? { sourceSettingsVersion: baseline.source.version } : {}),
                    });
                }
                let remoteHostMutation: RemoteHostCatalogRowMutationV1 | undefined;
                if (!sameStrictJsonValue(nextCatalogs.remoteHostRecords, catalogs.remoteHostRecords)) {
                    const hosts = nextCatalogs.remoteHostRecords;
                    const census = referenceCensus.remoteHosts;
                    if (!hosts || !census) return { ok: false, reason: 'unavailable' };
                    remoteHostMutation = await prepareRemoteHostCatalogMutationInContext(context, {
                        record: { v: 1, hosts: [...hosts] }, expectedRevision: census.revision,
                        expectedMode: accountMode, pendingResourceIds,
                        ...(census.revision === 'absent' ? { sourceSettingsVersion: baseline.source.version } : {}),
                    });
                }
                for (const resource of params.resources) {
                    const value = resource.encryptedValue.value;
                    if (typeof value !== 'string') return { ok: false, reason: 'unavailable' };
                    prepared.push(await prepareSavedSecretResourceCreateInContext(context, accountMode, {
                        resourceId: resource.id, displayName: resource.name, kind: resource.kind, value,
                        accountGrants: [], teamGrants: [], groupGrants: [],
                    }));
                }
                const { encryption } = await context.resolveAccountEncryption();
                const settingsKeys = await resolveSettingsSecretsKeySet({ credentials: context.credentials, scope: params.scope });
                context.assertCurrent();
                const success = { ok: true as const, resourceRefs, resourceFingerprints };
                let verifyOutcome: (() => Promise<SavedSecretFullReferenceResourceCreationResult>) | undefined;
                let refused: HomeDomainFailure<string> | undefined;
                const mutation = await syncSettings({ credentials: context.credentials, encryption,
                    settingsSecretsKey: settingsKeys?.writeKey ?? null, settingsSecretsReadKeys: settingsKeys?.readKeys ?? [],
                    settingsScope: params.scope, requestContext: { scope: params.scope, endpointUrl: context.endpointUrl, request: context.request },
                    pendingSettings: {}, clearPendingSettings: () => {}, oneShotServerSettingsMutation: {
                        expectedSettingsVersion: baseline.source.version, expectedProfileTransferRevision: profiles.controlRevision,
                        rebaseOnConflict: false, mutate: () => ({ settings: nextSettings, value: success }),
                        commitPrepared: async sealed => {
                            context.assertCurrent();
                            if (sealed.accountMode !== accountMode) return { status: 'rejected', error: new Error('saved_secret_account_mode_changed') };
                            const preparedSettings = openAccountSettingsStoredContent({ content: sealed.content,
                                encryption, expectedMode: accountMode }).raw ?? {};
                            const first = prepared[0]!;
                            const input = SharedSavedSecretPromoteInputV1Schema.parse({ ...first.input,
                                additionalSavedSecretResources: prepared.slice(1).map(resource => resource.input),
                                expectedSettingsVersion: sealed.expectedSettingsVersion,
                                nextSettings: sameStrictJsonValue(preparedSettings, baseline.source.raw) ? null : sealed.content,
                                referenceCensus, profileMutations, ...(Object.keys(catalogMutations).length ? { catalogMutations } : {}),
                                ...(notificationChannelMutation ? { notificationChannelMutation } : {}),
                                ...(remoteHostMutation ? { remoteHostMutation } : {}),
                            });
                            const sentSettings = input.nextSettings === null ? baseline.source.raw : preparedSettings;
                            verifyOutcome = catalogCreationOutcomeVerifier({ scope: params.scope, originalContext: context, input,
                                success: { ...success, settingsVersion: baseline.source.version },
                                verifyIntent: async current => {
                                    const settingsVersion = await verifyFullCreationIntentInContext(current, input, sentSettings);
                                    return settingsVersion === null ? null : { ...success, settingsVersion };
                                },
                            });
                            const outcome = await runTeamAction({ scope: params.scope, actionId: 'secrets.shared.promote', input,
                                parse: value => SharedSavedSecretPromoteOutputV1Schema.parse(value),
                                onApprovalSucceeded: async receipt => {
                                    if (receipt.resourceId !== first.input.resourceId) {
                                        params.onApprovalFailed?.('outcome_unknown');
                                        return;
                                    }
                                    publishAcknowledgedSavedSecretReferenceCatalogsInContext(context, { catalogs: nextCatalogs, accountMode, receipt, mutation: input });
                                    await params.onApprovalSucceeded?.({ ...success, settingsVersion: receipt.settingsVersion });
                                },
                                ...(params.onApprovalFailed ? { onApprovalFailed: params.onApprovalFailed } : {}),
                            });
                            context.assertResultCurrent('write');
                            if (outcome.kind === 'succeeded') {
                                if (outcome.value.resourceId !== first.input.resourceId) return { status: 'outcomeUnknown' };
                                publishAcknowledgedSavedSecretReferenceCatalogsInContext(context, { catalogs: nextCatalogs, accountMode, receipt: outcome.value, mutation: input });
                                return { status: 'applied', settingsVersion: outcome.value.settingsVersion };
                            }
                            refused = outcome.failure;
                            if (outcome.failure.kind === 'conflict') return { status: 'conflict' };
                            if (outcome.failure.kind === 'outcome_unknown') return { status: 'outcomeUnknown' };
                            return { status: 'rejected', error: new HappyError('Saved Secret creation declined', outcome.failure.retryable, {
                                ...(outcome.failure.code ? { code: outcome.failure.code } : {}),
                                details: { ...readSafeFailureDetails(outcome.failure.details), kind: outcome.failure.kind },
                                ...(outcome.failure.httpStatus === undefined ? {} : { status: outcome.failure.httpStatus }),
                            }) };
                        },
                    } });
                if (refused && refused.kind !== 'outcome_unknown') return projectSavedSecretResourceOperationFailure(refused);
                if (mutation?.status === 'invalid') requireOneShotAccountSettingsMutationApplied(mutation);
                if (mutation?.status === 'applied') return { ...success, settingsVersion: mutation.settingsVersion };
                return mutation?.status === 'conflict' ? { ok: false, reason: 'changed' }
                    : { ok: false, reason: 'outcome_unknown', ...(verifyOutcome ? { verifyOutcome } : {}) };
            });
        }
        if (!params.resources.length || !params.catalogKeys.length
            || new Set(params.resources.map(resource => resource.id)).size !== params.resources.length) {
            return { ok: false, reason: 'unavailable' };
        }
        return await admitProfileAccount<SavedSecretCatalogResourceCreationResult>(context, async (_context, accountMode, material, _policy, readPredecessorHistory) => {
            const content = await resolveSavedSecretReferenceContentInContext(context, accountMode, { mode: accountMode, material, readPredecessorHistory });
            const captured = await captureSavedSecretReferenceCatalogsInContext(context, content, params.catalogKeys).finally(content.history.dispose);
            if (!captured || params.catalogKeys.some(key => typeof captured.revisions[key] !== 'number'
                || captured.catalogs[key] == null)) return { ok: false, reason: 'unavailable' };
            const resourceRefs = new Map(params.resources.map(resource => [resource.id,
                formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resource.id })]));
            const resourceFingerprints = new Map([...resourceRefs].map(([id, ref]) => [id,
                formatSavedSecretCatalogFingerprintV1({ ref, source: 'shared_resource', revision: 1 })!]));
            const candidate = await params.mutateCatalogs({ catalogs: captured.catalogs, catalogRevisions: captured.revisions,
                resourceRefs, resourceFingerprints, context, accountMode });
            context.assertCurrent();
            if ('ok' in candidate) return candidate;
            for (const resource of params.resources) {
                prepared.push(await prepareCreationDraftInContext(context, accountMode, resource));
            }
            const catalogMutations = await prepareSavedSecretReferenceCatalogMutationsInContext(context, {
                catalogs: candidate.catalogs, previousCatalogs: captured.catalogs, revisions: captured.revisions, accountMode,
                selectedSecrets: params.selectedSecrets,
                pendingResourceIds: params.resources.map(resource => resource.id),
            });
            const changedKeys = Object.keys(catalogMutations) as SavedSecretReferenceCatalogKey[];
            const declaredReferences = new Set(Object.values(catalogMutations).flatMap(mutation => mutation?.referencedSavedSecretIds ?? []));
            if (!changedKeys.length || changedKeys.some(key => !params.catalogKeys.includes(key))
                || [...resourceRefs.values()].some(ref => !declaredReferences.has(ref))) {
                return { ok: false, reason: 'unavailable' };
            }
            const first = prepared[0]!;
            const input = SharedSavedSecretPromoteInputV1Schema.parse({ ...first.input,
                additionalSavedSecretResources: prepared.slice(1).map(resource => resource.input),
                nextSettings: null, profileMutations: [], catalogMutations,
                referenceCensus: { scope: 'catalogs', accountMode,
                    catalogs: Object.fromEntries(changedKeys.map(key => [key, captured.revisions[key]])) },
            });
            const success = { ok: true as const, resourceRefs, resourceFingerprints };
            const outcome = await runTeamAction({ scope: params.scope, actionId: 'secrets.shared.promote', input,
                parse: value => SharedSavedSecretPromoteOutputV1Schema.parse(value),
                onApprovalSucceeded: async receipt => {
                    publishAcknowledgedSavedSecretReferenceCatalogsInContext(context, { catalogs: candidate.catalogs, accountMode, receipt, mutation: input });
                    await params.onApprovalSucceeded?.(success);
                },
                ...(params.onApprovalFailed ? { onApprovalFailed: params.onApprovalFailed } : {}),
            });
            context.assertResultCurrent('write');
            // An unknown outcome is not permission to replay or claim success by id.
            if (outcome.kind !== 'succeeded' && outcome.failure.kind === 'outcome_unknown') {
                return { ok: false, reason: 'outcome_unknown', verifyOutcome: catalogCreationOutcomeVerifier({
                    scope: params.scope, originalContext: context, input, success,
                }) };
            }
            if (outcome.kind === 'succeeded') {
                publishAcknowledgedSavedSecretReferenceCatalogsInContext(context, { catalogs: candidate.catalogs, accountMode, receipt: outcome.value, mutation: input });
                return success;
            }
            return projectSavedSecretResourceOperationFailure(outcome.failure);
        });
    } catch (error) {
        if (isTeamActionApprovalPendingError(error)) throw error;
        return projectSavedSecretResourceOperationError(error);
    } finally {
        for (const resource of prepared) resource.dispose();
    }
}

/** Creates a standalone resource using its captured Home's Account material. */
export async function createSavedSecretResource(params: Readonly<{
    scope: ServerAccountScope;
    name: string;
    kind: SavedSecret['kind'];
    value?: string;
    source?: SavedSecretResourceSourceV1 | ConnectedAccountSavedSecret['source'];
    accountGrants: readonly string[];
    teamGrants: readonly string[];
    groupGrants: readonly string[];
    /** The person's explicit consent for their Home to read and use this value (see the preparation owner). */
    hostedWorkerConsents?: readonly HostedWorkerSecretConsentV1[];
    cloudSessionCredential?: HomeCloudSessionCredentialCopy;
    termsAcceptance?: HostedTermsAcceptance;
    executeAdmittedMutation?: SavedSecretAdmittedMutationExecute;
    signal?: AbortSignal;
    onApprovalSucceeded?: (result: Extract<SavedSecretCreationResult, Readonly<{ ok: true }>>) => void | Promise<void>;
    onApprovalFailed?: (code: string, failure?: ActionExecuteFailure) => void;
}>): Promise<SavedSecretCreationResult> {
    try {
        return await withProfileAccount<SavedSecretCreationResult>(params.scope, params.signal, async (context, mode) => {
            const { encryption } = await context.resolveAccountEncryption();
            context.assertCurrent();
            if (mode === 'e2ee' && !encryption) return { ok: false as const, reason: 'unavailable' as const };
            const resourceId = randomUUID();
            const resourceRef = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
            const prepared = await prepareSavedSecretResourceCreateInContext(context, mode, {
                resourceId, displayName: params.name, kind: params.kind, value: params.value, source: params.source,
                accountGrants: params.accountGrants, teamGrants: params.teamGrants, groupGrants: params.groupGrants,
                cloudSessionCredential: params.cloudSessionCredential,
                ...(params.hostedWorkerConsents ? { hostedWorkerConsents: params.hostedWorkerConsents } : {}),
            });
            const resourceDataKey = prepared.resourceDataKey;
            const storedMode = prepared.input.encryptionMode;
            const publishReceipt = (revision: number) => applySavedSecretCatalogEntryAcknowledgement(params.scope,
                SavedSecretCatalogEntryV1Schema.parse({ ref: resourceRef, source: 'shared_resource', relationship: 'owner',
                    ownerAccountId: params.scope.accountId, name: prepared.input.displayName, kind: prepared.input.kind,
                    encryptionMode: prepared.input.encryptionMode, revision, materialStatus: 'ready',
                    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } }),
                context.accountLifetime.isCurrent());
            const finishCreated = async (revision: number): Promise<Extract<SavedSecretCreationResult, { ok: true }>> => {
                publishReceipt(revision);
                const preparation = resourceDataKey ? await repairSavedSecretResourceEnvelopesBestEffort({
                    scope: params.scope, resourceId, expectedRevision: revision, resourceDataKey, storedContent: prepared.input.storedContent,
                }) : {};
                return { ok: true, resourceRef, revision, ...preparation };
            };
            try {
                const finishApproved = async (value: { resourceId: string; revision: number }) => {
                    publishReceipt(value.revision);
                    const preparation = storedMode === 'e2ee' ? await repairApprovedSavedSecretResourceEnvelopesBestEffort({
                        scope: params.scope, resourceId, expectedRevision: value.revision,
                    }) : {};
                    await params.onApprovalSucceeded?.({ ok: true, resourceRef, revision: value.revision, ...preparation });
                };
                const outcome = await (params.executeAdmittedMutation ?? runTeamAction)({
                    scope: params.scope,
                    actionId: 'secrets.shared.create',
                    input: { ...prepared.input, ...(params.termsAcceptance ? { termsAcceptance: params.termsAcceptance } : {}) },
                    parse: (value) => SharedSavedSecretMutationOutputV1Schema.parse(value),
                    signal: params.signal,
                    onApprovalSucceeded: finishApproved,
                    ...(params.onApprovalFailed ? { onApprovalFailed: params.onApprovalFailed } : {}),
                });
                context.assertResultCurrent('write');
                if (outcome.kind !== 'succeeded') {
                    if (outcome.failure.kind === 'outcome_unknown') {
                        try {
                            const catalog = await readSavedSecretCatalogInContext(context, params.signal, { resourceId });
                            context.assertCurrent();
                            const created = catalog.ok
                                ? catalog.resources.find((resource): resource is HealthySavedSecretResourceMaterialV1 => (
                                    isHealthySavedSecretResourceMaterialV1(resource)
                                    && resource.resourceId === resourceId
                                    && resource.encryptionMode === storedMode
                                    && resource.entry.relationship === 'owner'
                                    && (resource.entry.owner?.accountId ?? resource.entry.ownerAccountId) === params.scope.accountId
                                    && resource.entry.materialStatus === 'ready'
                                    && resource.entry.capabilities.use
                                    && sameStrictJsonValue(resource.storedContent, prepared.input.storedContent)
                                    && sameStrictJsonValue(resource.entry.audience?.accounts.map(account => account.accountId).sort() ?? [], [...params.accountGrants].sort())
                                    && sameStrictJsonValue(resource.entry.audience?.teams.map(team => team.teamId).sort() ?? [], [...params.teamGrants].sort())
                                    && sameStrictJsonValue(resource.entry.audience?.groups.map(group => group.groupId).sort() ?? [], [...params.groupGrants].sort())
                                ))
                                : null;
                            if (created?.entry.revision !== null && created?.entry.revision !== undefined) {
                                return await finishCreated(created.entry.revision);
                            }
                        } catch {
                            // Failed reconciliation cannot prove that an already-dispatched create did not commit.
                            return { ok: false, reason: 'outcome_unknown' };
                        }
                    }
                    return projectSavedSecretResourceOperationFailure(outcome.failure);
                }
                return await finishCreated(outcome.value.revision);
            } finally {
                prepared.dispose();
            }
        });
    } catch (error) {
        // Approval-pending carries the exact result-bearing continuation and
        // must reach the mounted presenter unchanged. Ordinary preparation or
        // transport failures remain retryable from the preserved draft.
        if (isTeamActionApprovalPendingError(error)) throw error;
        if (error instanceof Error && 'code' in error && error.code === 'recipient_mode_unsupported') {
            return { ...projectSavedSecretResourceOperationFailure(homeDomainFailureFromActionFailure({ errorCode: error.code })),
                reason: 'recipient_mode_unsupported' };
        }
        return projectSavedSecretResourceOperationError(error);
    }
}

/**
 * Promotes one personal value into the shared resource owner. The canonical
 * Settings one-shot owner prepares the complete envelope, while the Home's
 * promotion route commits that envelope and resource creation atomically.
 */
type SavedSecretPersonalPromotionParams = Readonly<{
    scope: ServerAccountScope;
    expectedSettingsVersion: number;
    secret: SavedSecret;
    accountGrants: readonly string[];
    teamGrants: readonly string[];
    groupGrants: readonly string[];
    onApprovalSucceeded?: (result: Readonly<{ ok: true; resourceRef: string }>) => void | Promise<void>;
    onApprovalFailed?: (code: string) => void;
}>;
type SavedSecretInferencePromotionParams = Omit<SavedSecretPersonalPromotionParams, 'secret'> & Readonly<{
    credential: SavedSecretLegacyInferenceCredentialV1;
}>;
type SavedSecretChatPromotionParams = Omit<SavedSecretPersonalPromotionParams, 'secret'> & Readonly<{
    credential: SavedSecretLegacyChatCredentialV1 & Readonly<{
        source: Extract<SavedSecretLegacyChatCredentialV1['source'], { kind: 'personal-saved-secret' }>;
    }>;
}>;
type SavedSecretVoicePromotionParams = Omit<SavedSecretPersonalPromotionParams, 'secret'> & Readonly<{
    credential: SavedSecretLegacyVoiceCredentialV1 & Readonly<{
        source: Extract<SavedSecretLegacyVoiceCredentialV1['source'], { kind: 'personal-saved-secret' }>;
    }>;
}>;

export async function promotePersonalSavedSecretResource(params: SavedSecretPersonalPromotionParams): Promise<SavedSecretPromotionResult> {
    try {
        return await withProfileAccount(params.scope, undefined, async (context, mode) => {
            const result = await promoteSavedSecretSourceResourceInContext(context, mode, params);
            if (!result.ok) return result;
            // Cleanup failure cannot roll back the acknowledged destination.
            await normalizeTransferredSavedSecretHistoryInContext(context, params.scope, [{ savedSecretId: params.secret.id,
                resourceId: deriveSavedSecretImportResourceIdV1({ accountId: params.scope.accountId,
                    source: { kind: 'personal-saved-secret', secretId: params.secret.id } }), expectedRevision: 1 }], result.profileTransferRevision).catch(() => undefined);
            return { ok: true as const, resourceRef: result.resourceRef };
        });
    } catch (error) {
        if (isTeamActionApprovalPendingError(error)) throw error;
        const failure = readSavedSecretResourceOperationError(error);
        return failure ? projectSavedSecretResourceOperationFailure(failure) : { ok: false, reason: 'unavailable' };
    }
}

type SavedSecretImportExecution = Readonly<{
    actionContext?: ActionExecutorContext;
    executorOptions?: Parameters<typeof runTeamAction>[0]['executorOptions'];
}>;

/** The demand loader borrows this same sealed composite, without invalidating itself. */
async function promoteSavedSecretSourceResourceInContext(context: ProfileAccountContext, accountMode: 'plain' | 'e2ee',
    params: SavedSecretPersonalPromotionParams | SavedSecretInferencePromotionParams | SavedSecretChatPromotionParams | SavedSecretVoicePromotionParams,
    expectedProfileTransferRevision?: number | 'absent',
    approval?: SavedSecretPrivateCreationApprovalOptions,
    onMaterialEffect?: () => void,
    execution?: SavedSecretImportExecution,
): Promise<Exclude<SavedSecretPromotionResult, Readonly<{ ok: true }>> | Readonly<{
    ok: true; resourceRef: string; settingsVersion: number; profileTransferRevision: number | 'absent';
    previousSource: Awaited<ReturnType<typeof readProfileTransferSourceInContext>>;
    acknowledgedSource: Awaited<ReturnType<typeof readProfileTransferSourceInContext>>;
}>> {
    const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: params.scope.accountId,
        source: 'secret' in params ? { kind: 'personal-saved-secret', secretId: params.secret.id } : params.credential.source });
    const resourceRef = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    // Written by the commit callback below; held in a box so the compiler
    // cannot narrow it back to its initial null at the zeroizing `finally`.
    const promotionDataKey: { value: Uint8Array | null; storedContent?: SavedSecretResourceStoredContentV1 } = { value: null };
    const sentSettings: { raw: Readonly<Record<string, unknown>> | null } = { raw: null };

    try {
        const captured = await captureSavedSecretReferenceStateInContext(context, accountMode, {
            expectedSettingsVersion: params.expectedSettingsVersion, expectedProfileTransferRevision,
        });
        if (!captured.ok) return captured;
        const { profiles, baseline, catalogs, referenceCensus } = captured;
        const voiceCredential = 'credential' in params && 'candidate' in params.credential ? params.credential : undefined;
        const retainedVoiceSource = voiceCredential
            ? readSavedSecretTransferSourceV1(baseline.source.raw).secrets.find(secret => secret.id === voiceCredential.source.secretId)
            : undefined;
        const personalSourceId = 'secret' in params ? params.secret.id : retainedVoiceSource?.id;
        if ('credential' in params && params.credential.source.kind === 'personal-saved-secret'
            && ('candidate' in params.credential
                ? !readSavedSecretTransferSourceV1(baseline.source.raw).legacyVoiceCredentials?.some(credential =>
                    sameStrictJsonValue(credential, params.credential))
                : !sameStrictJsonValue(readSavedSecretTransferSourceV1(baseline.source.raw).legacyChatCredential, params.credential))) {
            return { ok: false, reason: 'changed' };
        }
        const { artifactsById } = catalogs;
        const before = await readSavedSecretCatalogInContext(context);
        if (!before.ok) return { ok: false, reason: 'unavailable' };
        if (before.resources.some(resource => isHealthySavedSecretResourceMaterialV1(resource) && resource.resourceId === resourceId)) {
            return { ok: false, reason: 'changed' };
        }
        context.assertCurrent();
        const value = 'secret' in params ? openSettingsSourceSecret(params.secret.encryptedValue, baseline.material)
            : 'value' in params.credential ? params.credential.value
                : openSettingsSourceSecret(params.credential.encryptedValue, baseline.material);
        if (value === null) return { ok: false, reason: 'unavailable' };
        let promotedRecords: readonly ProfileRecordV1[] = profiles.records.map(({ record }) => record);
        let promotedCatalogs: SavedSecretReferenceCatalogFacets = catalogs;
        const verifyAppliedSource = async (settingsVersion: number) => {
            const opened = await readSavedSecretReferenceInContext(context, resourceRef);
            const after = await readProfileTransferSourceInContext(context);
            context.assertCurrent();
            if (!opened.ok || opened.revision !== 1 || opened.value !== value
                || after.mode !== accountMode || after.source.version !== settingsVersion
                || sentSettings.raw === null || !sameStrictJsonValue(after.source.raw, sentSettings.raw)
                || ('secret' in params ? readSavedSecretTransferSourceV1(after.source.raw).secrets.some(secret => secret.id === params.secret.id)
                    || listSavedSecretPersonalImportSourceReferencesV1(after.source.raw, params.secret.id,
                        { ...catalogs, ...promotedCatalogs, profileRecords: promotedRecords }).length > 0
                    : params.credential.source.kind === 'legacy-inference-openai-key'
                        ? readSavedSecretTransferSourceV1(after.source.raw).inferenceCredential !== undefined
                        : 'candidate' in params.credential
                            ? readSavedSecretTransferSourceV1(after.source.raw).legacyVoiceCredentials?.some(credential =>
                                sameStrictJsonValue(credential.source, params.credential.source))
                            : !sameStrictJsonValue(readSavedSecretTransferSourceV1(after.source.raw).legacyChatCredential, params.credential))) {
                return null;
            }
            return after;
        };
        const { encryption: capturedEncryption } = await context.resolveAccountEncryption();
        const settingsSecretsKeys = await resolveSettingsSecretsKeySet({ credentials: context.credentials, scope: params.scope });
        context.assertCurrent();
        const mutation = await syncSettings({ credentials: context.credentials, encryption: capturedEncryption,
            settingsSecretsKey: settingsSecretsKeys?.writeKey ?? null, settingsSecretsReadKeys: settingsSecretsKeys?.readKeys ?? [],
            settingsScope: params.scope, requestContext: { scope: params.scope, endpointUrl: context.endpointUrl, request: context.request },
            pendingSettings: {}, clearPendingSettings: () => {}, oneShotServerSettingsMutation: {
            expectedSettingsVersion: params.expectedSettingsVersion,
            expectedProfileTransferRevision: profiles.controlRevision,
            rebaseOnConflict: false,
            mutate: (raw) => {
                context.assertCurrent();
                const promoted = 'secret' in params ? promotePersonalSavedSecretReference(raw, {
                    secretId: params.secret.id,
                    expectedUpdatedAt: params.secret.updatedAt,
                    sharedSecretRef: resourceRef,
                }, catalogs)
                    : params.credential.source.kind === 'legacy-inference-openai-key'
                        ? promoteLegacyInferenceSavedSecretReferenceV1(raw, { source: params.credential.source, sharedSecretRef: resourceRef })
                        : 'candidate' in params.credential
                            ? promoteLegacyVoiceSavedSecretReferenceV1(raw, { credential: params.credential, sharedSecretRef: resourceRef }, catalogs)
                        : { settings: raw };
                promotedRecords = ('profileRecords' in promoted ? promoted.profileRecords : undefined) ?? promotedRecords;
                promotedCatalogs = { ...catalogs, ...promoted };
                return { settings: { ...promoted.settings }, value: { resourceId, resourceRef } };
            },
            commitPrepared: async (prepared) => {
                context.assertCurrent();
                if (prepared.accountMode !== accountMode) {
                    return { status: 'rejected', error: new Error('saved_secret_account_mode_changed') };
                }
                const opaquePresetPromotion = personalSourceId === undefined ? null : context.serverIdentityId
                    ? await prepareManagedMachinePresetSavedSecretPromotionRewritesInContext({
                        scope: params.scope,
                        homeId: context.serverIdentityId,
                        account: context,
                        rewrites: [{ personalSecretId: personalSourceId, resourceId, resourceRevision: 1 }],
                        signal: approval?.signal ?? context.invocationSignal,
                    })
                    : { kind: 'unavailable' as const };
                if (opaquePresetPromotion?.kind === 'unavailable') {
                    return { status: 'rejected', error: new Error('saved_secret_opaque_preset_capture_unavailable') };
                }
                const profileMutations = await prepareProfileRecordMutationsInContext(context, {
                    records: profiles.records.flatMap((row, index) => promotedRecords[index] === row.record
                        ? [] : [{ record: promotedRecords[index]!, revision: row.revision }]),
                    expectedMode: accountMode,
                    catalog: profiles,
                    artifactsById,
                    savedSecretRevisions: [{ resourceId, expectedRevision: 1 }],
                });
                const catalogMutations = await prepareSavedSecretReferenceCatalogMutationsInContext(context, {
                    catalogs: promotedCatalogs, previousCatalogs: catalogs, revisions: referenceCensus.catalogs ?? {},
                    accountMode, sourceSettingsVersion: prepared.expectedSettingsVersion, pendingResourceIds: [resourceId],
                });
                const { encryption } = await context.resolveAccountEncryption();
                if (prepared.accountMode === 'e2ee' && !encryption) {
                    return { status: 'rejected', error: new Error('saved_secret_encryption_unavailable') };
                }
                sentSettings.raw = openAccountSettingsStoredContent({ content: prepared.content,
                    encryption, expectedMode: accountMode }).raw ?? {};
                const preparedResourceDataKey = prepared.accountMode === 'e2ee'
                    ? getRandomBytes(32)
                    : null;
                promotionDataKey.value = preparedResourceDataKey;
                const storedContent = prepared.accountMode === 'plain'
                    ? sealSavedSecretResourceStoredContentV1({
                        resourceId,
                        mode: 'plain',
                        content: {
                            v: 1,
                            name: 'secret' in params ? params.secret.name : retainedVoiceSource?.name ?? params.credential.displayName,
                            kind: 'secret' in params ? params.secret.kind : retainedVoiceSource?.kind ?? params.credential.kind,
                            value,
                        },
                    })
                    : preparedResourceDataKey
                        ? sealSavedSecretResourceStoredContentV1({
                            resourceId,
                            mode: 'e2ee',
                            resourceDataKey: preparedResourceDataKey,
                            content: {
                                v: 1,
                                name: 'secret' in params ? params.secret.name : retainedVoiceSource?.name ?? params.credential.displayName,
                                kind: 'secret' in params ? params.secret.kind : retainedVoiceSource?.kind ?? params.credential.kind,
                                value,
                            },
                            randomBytes: getRandomBytes,
                        })
                        : null;
                if (!storedContent) {
                    return { status: 'rejected', error: new Error('saved_secret_encryption_unavailable') };
                }
                promotionDataKey.storedContent = storedContent;
                const keyEnvelopes = prepared.accountMode === 'e2ee' && encryption && preparedResourceDataKey
                    ? [await sealOwnerSavedSecretResourceEnvelope(
                        context,
                        preparedResourceDataKey,
                        encryption,
                    )]
                    : [];
                // The Home removes the old copy in the same request, so nothing is sent before this Account has
                // opened its own new copy and found the original value in it.
                const reopenedKey = keyEnvelopes[0] && encryption
                    ? await encryption.decryptEncryptionKey(keyEnvelopes[0].encryptedDataKey, { serverId: params.scope.serverId,
                        accountId: params.scope.accountId, dataKeyPurpose: 'saved-secret', workClass: 'interactive' }) : null;
                try {
                    const reopened = prepared.accountMode === 'plain'
                        ? openSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', storedContent })
                        : reopenedKey ? openSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', storedContent,
                            resourceDataKey: reopenedKey }) : null;
                    if (reopened?.v !== 1 || reopened.value !== value) {
                        return { status: 'rejected', error: new Error('saved_secret_reopen_mismatch') };
                    }
                } finally { reopenedKey?.fill(0); }
                context.assertCurrent();
                const execute = (callbacks?: Required<SavedSecretApprovalHandlers<
                    ReturnType<typeof SharedSavedSecretPromoteOutputV1Schema.parse>
                >>) => runTeamAction({
                    ...execution,
                    scope: params.scope,
                    actionId: 'secrets.shared.promote',
                    input: {
                        resourceId,
                        displayName: 'secret' in params ? params.secret.name : retainedVoiceSource?.name ?? params.credential.displayName,
                        kind: 'secret' in params ? params.secret.kind : retainedVoiceSource?.kind ?? params.credential.kind,
                        encryptionMode: prepared.accountMode,
                        storedContent,
                        accountGrants: [...params.accountGrants],
                        teamGrants: [...params.teamGrants],
                        groupGrants: [...params.groupGrants],
                        ...(keyEnvelopes.length > 0 ? { keyEnvelopes } : {}),
                        expectedSettingsVersion: prepared.expectedSettingsVersion,
                        nextSettings: prepared.content,
                        referenceCensus: opaquePresetPromotion
                            ? { ...referenceCensus, opaquePresetReferences: opaquePresetPromotion.opaquePresetReferences }
                            : referenceCensus,
                        profileMutations,
                        ...(personalSourceId !== undefined ? { personalSecretPromotions: [{
                            personalSecretId: personalSourceId, resourceId,
                        },], opaquePresetRewrites: opaquePresetPromotion?.rewrites } : {}),
                        ...(Object.keys(catalogMutations).length ? { catalogMutations } : {}),
                    },
                    parse: (value) => SharedSavedSecretPromoteOutputV1Schema.parse(value),
                    ...(approval?.signal ? { signal: approval.signal } : {}),
                    onApprovalSucceeded: async (receipt) => {
                        context.assertCurrent();
                        approval?.signal?.throwIfAborted();
                        if (receipt.resourceId !== resourceId) {
                            (callbacks?.onApprovalFailed ?? params.onApprovalFailed)?.('saved_secret_promotion_unverified');
                            return;
                        }
                        await repairApprovedSavedSecretResourceEnvelopesBestEffort({
                            scope: params.scope,
                            resourceId,
                            expectedRevision: 1,
                        }).catch(() => undefined);
                        if (callbacks) callbacks.onApprovalSucceeded(receipt);
                        else if (receipt.resourceId === resourceId && await verifyAppliedSource(receipt.settingsVersion)) {
                            await params.onApprovalSucceeded?.({ ok: true, resourceRef });
                        } else params.onApprovalFailed?.('saved_secret_promotion_unverified');
                    },
                    ...(callbacks ? { onApprovalFailed: callbacks.onApprovalFailed }
                        : params.onApprovalFailed ? { onApprovalFailed: params.onApprovalFailed } : {}),
                });
                // A foreground importer suspends this exact sealed operation.
                // The joined receipt continues through the same post-commit
                // source/material proof below, never through another dispatch.
                const outcome = approval ? await awaitActionApprovalResult<
                    ReturnType<typeof SharedSavedSecretPromoteOutputV1Schema.parse>, Awaited<ReturnType<typeof execute>>
                >({
                    ...(approval.signal ? { signal: approval.signal } : {}),
                    execute: async callbacks => {
                        try { return await execute(callbacks); }
                        catch (error) {
                            if (!isTeamActionApprovalPendingError(error)) throw error;
                            approval.onApprovalPending(error.registration);
                            return { approvalPending: true };
                        }
                    },
                    succeeded: receipt => ({ kind: 'succeeded', value: receipt }),
                    failed: () => ({ kind: 'failed', failure: { kind: 'forbidden', retryable: false, code: null } }),
                    aborted: () => ({ kind: 'failed', failure: { kind: 'conflict', retryable: false, code: null } }),
                }) : await execute();
                // An invalid reply can follow a committed resource write too.
                if (outcome.kind === 'succeeded' || outcome.failure.kind === 'outcome_unknown'
                    || outcome.failure.kind === 'invalid') onMaterialEffect?.();
                context.assertResultCurrent('write');
                if (outcome.kind === 'succeeded') {
                    if (outcome.value.resourceId !== resourceId) return { status: 'outcomeUnknown' };
                    return { status: 'applied', settingsVersion: outcome.value.settingsVersion };
                }
                if (outcome.failure.kind === 'conflict') return { status: 'conflict' };
                if (outcome.failure.kind === 'outcome_unknown') return { status: 'outcomeUnknown' };
                return { status: 'rejected', error: new HappyError('Saved Secret promotion declined', outcome.failure.retryable,
                    { code: outcome.failure.code ?? undefined }) };
            },
        } });
        if (mutation?.status === 'invalid') requireOneShotAccountSettingsMutationApplied(mutation);
        if (mutation?.status === 'applied') {
            if (promotionDataKey.value && promotionDataKey.storedContent) {
                await repairSavedSecretResourceEnvelopesBestEffort({
                    scope: params.scope,
                    resourceId,
                    expectedRevision: 1,
                    resourceDataKey: promotionDataKey.value,
                    storedContent: promotionDataKey.storedContent,
                }).catch(() => undefined);
            }
            const after = await verifyAppliedSource(mutation.settingsVersion);
            if (!after) {
                return { ok: false, reason: 'outcome_unknown' };
            }
            return { ok: true, resourceRef, settingsVersion: mutation.settingsVersion, profileTransferRevision: profiles.controlRevision,
                previousSource: baseline, acknowledgedSource: after };
        }
        if (mutation?.status === 'conflict') return { ok: false, reason: 'changed' };

        // Resource presence does not prove the paired Settings/row source CAS.
        // Retain the draft and uncertainty; this path never replays a dispatch.
        return { ok: false, reason: 'outcome_unknown' };
    } catch (error) {
        if (isTeamActionApprovalPendingError(error)) throw error;
        return projectSavedSecretResourceOperationError(error);
    } finally {
        promotionDataKey.value?.fill(0);
    }
}

async function normalizeTransferredSavedSecretHistoryInContext(context: ProfileAccountContext, scope: ServerAccountScope,
    transfers: readonly AccountSettingsHistorySavedSecretTransferV1[],
    expectedProfileTransferRevision?: number | 'absent',
    savedSecretRecovery?: AccountSettingsHistorySavedSecretRecoveryV1,
) {
    context.assertCurrent();
    const { encryption } = await context.resolveAccountEncryption();
    return normalizeAccountSettingsHistoryAfterTransfer({ credentials: context.credentials, encryption,
        expectedProfileTransferRevision,
        ...(savedSecretRecovery ? { savedSecretRecovery } : {}),
        settingsScope: scope, destinationAuthority: { activeTransferredRoots: [], savedSecretTransfers: transfers },
        requestContext: { request: context.request, isCurrent: () => {
            try { context.assertCurrent(); return true; } catch { return false; }
        } } });
}

/** Null when this Account's own material cannot open the source: a content root opens only current Secrets. */
function openSettingsSourceSecret(input: SecretString, material: AccountScopedContentCryptoMaterial | null): string | null {
    return material ? decryptSecretValueForAccount(input, material) : decryptSecretValueWithKeys(input, []);
}

function retainedLegacyCredentialMatches(raw: Readonly<Record<string, unknown>>,
    credential: SavedSecretLegacyChatCredentialV1 | SavedSecretLegacyVoiceCredentialV1): boolean {
    const source = readSavedSecretTransferSourceV1(raw);
    return 'candidate' in credential
        ? source.legacyVoiceCredentials?.some(candidate => sameStrictJsonValue(candidate, credential)) === true
        : sameStrictJsonValue(source.legacyChatCredential, credential);
}

async function verifyRetainedLegacyCredentialReferenceInContext(context: ProfileAccountContext, scope: ServerAccountScope,
    baseline: Awaited<ReturnType<typeof readProfileTransferSourceInContext>>,
    credential: SavedSecretLegacyChatCredentialV1 | SavedSecretLegacyVoiceCredentialV1,
    resource: HealthySavedSecretResourceMaterialV1,
): Promise<Readonly<{ ok: true; reference: SavedSecretVerifiedImportReference }>
    | Readonly<{ ok: false; reason: 'changed' | 'source-unavailable' }>> {
    context.assertCurrent();
    if (resource.entry.relationship !== 'owner' || resource.entry.ownerAccountId !== scope.accountId
        || resource.entry.materialStatus !== 'ready' || !resource.entry.capabilities.use || resource.entry.revision === null) {
        return { ok: false, reason: 'source-unavailable' };
    }
    const originalValue = openSettingsSourceSecret(credential.encryptedValue, baseline.material);
    const opened = await readSavedSecretReferenceInContext(context, resource.entry.ref);
    const after = await readProfileTransferSourceInContext(context);
    context.assertCurrent();
    if (after.mode !== baseline.mode || after.source.version !== baseline.source.version
        || !retainedLegacyCredentialMatches(after.source.raw, credential)) {
        return { ok: false, reason: 'changed' };
    }
    if (originalValue === null || !opened.ok || opened.revision !== resource.entry.revision || opened.value !== originalValue) {
        return { ok: false, reason: 'source-unavailable' };
    }
    return { ok: true, reference: { source: credential.source, resourceRef: resource.entry.ref, revision: opened.revision } };
}

/** A selected existing Chat resource needs its own source/material proof, not unrelated imports. */
export async function verifyRetainedLegacySavedSecretReferenceInContext(context: ProfileAccountContext, scope: ServerAccountScope,
    credential: SavedSecretLegacyChatCredentialV1,
): Promise<Readonly<{ ok: true; reference: SavedSecretVerifiedImportReference }>
    | Readonly<{ ok: false; reason: 'changed' | 'source-unavailable' }>> {
    try {
        if (context.serverId !== scope.serverId || context.accountId !== scope.accountId) return { ok: false, reason: 'changed' };
        context.assertCurrent();
        if (credential.source.kind !== 'existing-resource-reference') return { ok: false, reason: 'source-unavailable' };
        const resourceRef = credential.source.resourceRef;
        const baseline = await readProfileTransferSourceInContext(context);
        if (!retainedLegacyCredentialMatches(baseline.source.raw, credential)) return { ok: false, reason: 'changed' };
        const material = await readSavedSecretCatalogInContext(context);
        context.assertCurrent();
        if (!material.ok) return { ok: false, reason: 'source-unavailable' };
        const matching = material.resources.filter((row): row is HealthySavedSecretResourceMaterialV1 =>
            isHealthySavedSecretResourceMaterialV1(row) && row.entry.ref === resourceRef);
        if (matching.length !== 1) return { ok: false, reason: 'source-unavailable' };
        return await verifyRetainedLegacyCredentialReferenceInContext(context, scope, baseline, credential, matching[0]!);
    } catch {
        return { ok: false, reason: context.accountLifetime.isCurrent() ? 'source-unavailable' : 'changed' };
    }
}

type SavedSecretLegacyImportParams = [context: ProfileAccountContext, mode: 'plain' | 'e2ee',
    scope: ServerAccountScope,
    approval?: SavedSecretPrivateCreationApprovalOptions,
    sourceExpectation?: Readonly<{ mode: 'plain' | 'e2ee'; raw: Readonly<Record<string, unknown>>; version: number }>,
    historyIntent?: 'maintenance' | 'current-read',
    /** An acknowledged or uncertain resource write requires the demand owner's material readback. */
    onMaterialEffect?: () => void,
    execution?: SavedSecretImportExecution];
const legacyImportQueues = new Map<string, Promise<unknown>>();

/**
 * Secrets, profiles, MCP servers and Providers can all find the same old secrets at once. Their imports take turns per
 * Account, so the first brings the secrets over and the others find them there. One that shows its own approval may
 * wait on a person, so it neither waits for the others nor holds them up.
 */
export async function importLegacySavedSecretsInContext(...params: SavedSecretLegacyImportParams): Promise<SavedSecretLegacyImportResult> {
    const [, , scope, approval, , , , execution] = params;
    const importNow = async (): Promise<SavedSecretLegacyImportResult> => {
        const unreadable: SavedSecretUnreadableImportV1[] = [];
        const result = await importLegacySavedSecretsOnce(unreadable, ...params);
        return result.status === 'complete' && unreadable.length > 0 ? { ...result, unreadable } : result;
    };
    if (approval || execution) return importNow();
    const key = serverAccountScopeKeySuffix(scope);
    const turn = (legacyImportQueues.get(key) ?? Promise.resolve()).catch(() => undefined).then(importNow);
    legacyImportQueues.set(key, turn);
    try { return await turn; }
    finally { if (legacyImportQueues.get(key) === turn) legacyImportQueues.delete(key); }
}

async function importLegacySavedSecretsOnce(unreadable: SavedSecretUnreadableImportV1[],
    ...[context, mode, scope, approval, sourceExpectation, historyIntent = 'maintenance', onMaterialEffect, execution]: SavedSecretLegacyImportParams
): Promise<SavedSecretLegacyImportResult> {
    const transfers: AccountSettingsHistorySavedSecretTransferV1[] = [];
    const verifiedReferences: SavedSecretVerifiedImportReference[] = [];
    const retainedReceiptProofs: Array<Readonly<{
        baseline: Awaited<ReturnType<typeof readProfileTransferSourceInContext>>;
        credential: SavedSecretLegacyChatCredentialV1 | SavedSecretLegacyVoiceCredentialV1;
        resource: HealthySavedSecretResourceMaterialV1;
    }>> = [];
    let retainedProofsNeedRevalidation = false;
    let sourceFrontier = sourceExpectation;
    const matchesSourceFrontier = (current: Awaited<ReturnType<typeof readProfileTransferSourceInContext>>) =>
        !sourceFrontier || current.mode === sourceFrontier.mode && current.source.version === sourceFrontier.version
            && sameStrictJsonValue(current.source.raw, sourceFrontier.raw);
    const promotedReferences: SavedSecretVerifiedImportReference[] = [];
    function advanceRetainedReceiptBaselines(previous: Awaited<ReturnType<typeof readProfileTransferSourceInContext>>,
        acknowledged: Awaited<ReturnType<typeof readProfileTransferSourceInContext>>) {
        if (!matchesSourceFrontier(previous)) return false;
        if (sourceFrontier) sourceFrontier = { mode: acknowledged.mode, raw: acknowledged.source.raw, version: acknowledged.source.version };
        if (retainedReceiptProofs.length === 0) return true;
        retainedProofsNeedRevalidation = true;
        for (const [index, proof] of retainedReceiptProofs.entries()) {
            if (proof.baseline.mode === previous.mode && proof.baseline.source.version === previous.source.version
                && sameStrictJsonValue(proof.baseline.source.raw, previous.source.raw)
                && retainedLegacyCredentialMatches(acknowledged.source.raw, proof.credential)) {
                // Only this invocation's exact sealed candidate was acknowledged.
                // The original envelope, resource and decryption material remain immutable.
                retainedReceiptProofs[index] = { ...proof, baseline: { ...acknowledged, material: proof.baseline.material } };
            }
        }
        return true;
    }
    async function verifyRetainedReceipts(): Promise<SavedSecretLegacyImportResult> {
        const finalReferences: SavedSecretVerifiedImportReference[] = [];
        if (retainedReceiptProofs.length > 0) {
            const currentCatalog = await readSavedSecretCatalogInContext(context);
            context.assertCurrent();
            if (!currentCatalog.ok) return { status: 'pending', reason: 'source-unavailable' };
            for (const proof of retainedReceiptProofs) {
                const currentResource = currentCatalog.resources.find((candidate): candidate is HealthySavedSecretResourceMaterialV1 =>
                    isHealthySavedSecretResourceMaterialV1(candidate) && candidate.entry.ref === proof.resource.entry.ref);
                if (!currentResource || currentResource.entry.revision !== proof.resource.entry.revision
                    || currentResource.encryptionMode !== proof.resource.encryptionMode) {
                    return { status: 'pending', reason: 'source-unavailable' };
                }
                const verified = await verifyRetainedLegacyCredentialReferenceInContext(context, scope, proof.baseline,
                    proof.credential, currentResource);
                if (!verified.ok) return { status: 'pending', reason: verified.reason };
                finalReferences.push(verified.reference);
            }
        }
        if (sourceFrontier) {
            for (const reference of promotedReferences) {
                const opened = await readSavedSecretReferenceInContext(context, reference.resourceRef);
                if (!opened.ok || opened.revision !== reference.revision) return { status: 'pending', reason: 'source-unavailable' };
            }
            if (!matchesSourceFrontier(await readProfileTransferSourceInContext(context))) return { status: 'pending', reason: 'changed' };
            return { status: 'complete', sourceSettingsVersion: sourceFrontier.version,
                ...([...promotedReferences, ...finalReferences].length ? { verifiedReferences: [...promotedReferences, ...finalReferences] } : {}) };
        }
        return { status: 'complete', ...(finalReferences.length > 0 ? { verifiedReferences: finalReferences } : {}) };
    }
    let pending: SavedSecretLegacyImportResult | null = null;
    let capturedControlRevision: number | 'absent' | undefined;
    let historyStarted = false;
    try {
        const initial = await readProfileTransferSourceInContext(context, sourceExpectation ? 'fresh-authority' : 'identity');
        if (initial.mode !== mode) return { status: 'pending', reason: 'source-unavailable' };
        if (!matchesSourceFrontier(initial)) return { status: 'pending', reason: 'changed' };
        const source = readSavedSecretTransferSourceV1(initial.source.raw);
        if (!source.complete) pending = { status: 'pending', reason: 'source-uncharacterized' };
        // A material refresh discovers current legacy candidates; it is not a
        // request to recover independently retained history. Explicit migration
        // callers keep that maintenance, including after the source was removed.
        if (historyIntent === 'current-read' && !hasLegacySavedSecretSourceV1(initial.source.raw)) {
            return pending ?? { status: 'complete' };
        }
        for (const secret of source.secrets) {
            if (source.legacyVoiceCredentials?.some(credential => credential.source.kind === 'personal-saved-secret'
                && credential.source.secretId === secret.id)) continue;
            context.assertCurrent();
            const before = await readProfileTransferSourceInContext(context);
            if (before.mode !== mode) return { status: 'pending', reason: 'source-unavailable' };
            if (!matchesSourceFrontier(before)) return { status: 'pending', reason: 'changed' };
            const current = readSavedSecretTransferSourceV1(before.source.raw).secrets.find(candidate => candidate.id === secret.id);
            if (!current) continue;
            // Without the Account's key nothing opens yet, which says nothing about this secret.
            if ((mode === 'plain' || before.material) && openSettingsSourceSecret(current.encryptedValue, before.material) === null) {
                unreadable.push({ secretId: current.id, name: current.name, updatedAt: current.updatedAt });
                continue;
            }
            const result = await promoteSavedSecretSourceResourceInContext(context, mode, { scope,
                expectedSettingsVersion: before.source.version, secret: current, accountGrants: [], teamGrants: [], groupGrants: [] }, capturedControlRevision, approval, onMaterialEffect, execution);
            if (!result.ok) {
                pending = { status: 'pending', reason: result.reason === 'changed' || result.reason === 'outcome_unknown'
                    ? result.reason : 'source-unavailable' };
                break;
            }
            capturedControlRevision ??= result.profileTransferRevision;
            if (!advanceRetainedReceiptBaselines(result.previousSource, result.acknowledgedSource)) return { status: 'pending', reason: 'changed' };
            promotedReferences.push({ source: { kind: 'personal-saved-secret', secretId: current.id }, resourceRef: result.resourceRef, revision: 1 });
            transfers.push({ savedSecretId: current.id, resourceId: deriveSavedSecretImportResourceIdV1({ accountId: scope.accountId,
                source: { kind: 'personal-saved-secret', secretId: current.id } }), expectedRevision: 1 });
        }
        if (source.inferenceCredential && (!pending || pending.reason === 'source-uncharacterized')) {
            const before = await readProfileTransferSourceInContext(context);
            if (before.mode !== mode) return { status: 'pending', reason: 'source-unavailable' };
            if (!matchesSourceFrontier(before)) return { status: 'pending', reason: 'changed' };
            const credential = readSavedSecretTransferSourceV1(before.source.raw).inferenceCredential;
            if (credential) {
                const result = await promoteSavedSecretSourceResourceInContext(context, mode, { scope,
                    expectedSettingsVersion: before.source.version, credential, accountGrants: [], teamGrants: [], groupGrants: [] }, capturedControlRevision, approval, onMaterialEffect, execution);
                if (!result.ok) pending = { status: 'pending', reason: result.reason === 'changed' || result.reason === 'outcome_unknown'
                    ? result.reason : 'source-unavailable' };
                else {
                    capturedControlRevision ??= result.profileTransferRevision;
                    if (!advanceRetainedReceiptBaselines(result.previousSource, result.acknowledgedSource)) return { status: 'pending', reason: 'changed' };
                    promotedReferences.push({ source: credential.source, resourceRef: result.resourceRef, revision: 1 });
                    transfers.push({ source: credential.source, resourceId: deriveSavedSecretImportResourceIdV1({ accountId: scope.accountId,
                        source: credential.source }), expectedRevision: 1 });
                }
            }
        }
        // Discover candidates from the captured source, not another fresh
        // authority read for each empty category. Every candidate still gets
        // the fresh source proof immediately before its promotion or receipt.
        for (const receipt of source.legacyVoiceCredentials ?? []) {
            const before = await readProfileTransferSourceInContext(context);
            if (before.mode !== mode) return { status: 'pending', reason: 'source-unavailable' };
            if (!matchesSourceFrontier(before)) return { status: 'pending', reason: 'changed' };
            const credential = readSavedSecretTransferSourceV1(before.source.raw).legacyVoiceCredentials?.find(candidate =>
                sameStrictJsonValue(candidate, receipt));
            if (!credential) return { status: 'pending', reason: 'changed' };
            if (credential.source.kind === 'existing-resource-reference') {
                const resourceRef = credential.source.resourceRef;
                const catalog = await readSavedSecretCatalogInContext(context);
                context.assertCurrent();
                if (!catalog.ok) return { status: 'pending', reason: 'source-unavailable' };
                const resource = catalog.resources.find((candidate): candidate is HealthySavedSecretResourceMaterialV1 =>
                    isHealthySavedSecretResourceMaterialV1(candidate) && candidate.entry.ref === resourceRef);
                if (!resource) return { status: 'pending', reason: 'source-unavailable' };
                const verified = await verifyRetainedLegacyCredentialReferenceInContext(context, scope, before, credential, resource);
                if (!verified.ok) return { status: 'pending', reason: verified.reason };
                verifiedReferences.push(verified.reference);
                retainedReceiptProofs.push({ baseline: before, credential, resource });
                continue;
            }
            const result = await promoteSavedSecretSourceResourceInContext(context, mode, { scope,
                expectedSettingsVersion: before.source.version, credential: { ...credential, source: credential.source },
                accountGrants: [], teamGrants: [], groupGrants: [] }, capturedControlRevision, approval, onMaterialEffect, execution);
            if (!result.ok) {
                pending = { status: 'pending', reason: result.reason === 'changed' || result.reason === 'outcome_unknown'
                    ? result.reason : 'source-unavailable' };
                break;
            }
            capturedControlRevision ??= result.profileTransferRevision;
            if (!advanceRetainedReceiptBaselines(result.previousSource, result.acknowledgedSource)) return { status: 'pending', reason: 'changed' };
            promotedReferences.push({ source: credential.source, resourceRef: result.resourceRef, revision: 1 });
            transfers.push({ savedSecretId: credential.source.secretId, resourceId: deriveSavedSecretImportResourceIdV1({
                accountId: scope.accountId, source: credential.source }), expectedRevision: 1 });
        }
        // With no effects to reconcile, the initial source is sufficient for
        // discovery. History normalization and retained-reference verification
        // below own their fresh authority before any write or disclosure.
        const beforeHistory = transfers.length > 0 || verifiedReferences.length > 0
            ? await readProfileTransferSourceInContext(context) : initial;
        if (beforeHistory.mode !== mode) return { status: 'pending', reason: 'source-unavailable' };
        if (!matchesSourceFrontier(beforeHistory)) return { status: 'pending', reason: 'changed' };
        const chatCredential = readSavedSecretTransferSourceV1(beforeHistory.source.raw).legacyChatCredential;
        if (chatCredential) {
            let chatBaseline = beforeHistory;
            const chatSource = chatCredential.source;
            const resourceId = chatSource.kind === 'personal-saved-secret'
                ? deriveSavedSecretImportResourceIdV1({ accountId: scope.accountId, source: chatSource })
                : (() => {
                    const reference = parseSavedSecretRefV1(chatSource.resourceRef);
                    return reference.kind === 'shared_resource' ? reference.resourceId : null;
                })();
            if (!resourceId) return { status: 'pending', reason: 'source-unavailable' };
            const resourceRef = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
            let catalog = await readSavedSecretCatalogInContext(context);
            context.assertCurrent();
            if (!catalog.ok) return { status: 'pending', reason: 'source-unavailable' };
            let resource = catalog.resources.find((candidate): candidate is HealthySavedSecretResourceMaterialV1 =>
                isHealthySavedSecretResourceMaterialV1(candidate) && candidate.entry.ref === resourceRef);
            if (!resource && chatSource.kind === 'personal-saved-secret') {
                const result = await promoteSavedSecretSourceResourceInContext(context, mode, {
                    scope, expectedSettingsVersion: chatBaseline.source.version,
                    credential: { ...chatCredential, source: chatSource }, accountGrants: [], teamGrants: [], groupGrants: [],
                }, capturedControlRevision, approval, onMaterialEffect, execution);
                if (!result.ok && isActionApprovalDeclinedErrorCode(result.failure?.code)) {
                    return { status: 'pending', reason: 'approval-declined' };
                }
                if (!result.ok) return { status: 'pending', reason: result.reason === 'changed' || result.reason === 'outcome_unknown'
                    ? result.reason : 'source-unavailable' };
                if (!advanceRetainedReceiptBaselines(result.previousSource, result.acknowledgedSource)) return { status: 'pending', reason: 'changed' };
                promotedReferences.push({ source: chatSource, resourceRef: result.resourceRef, revision: 1 });
                chatBaseline = result.acknowledgedSource;
                if (chatBaseline.mode !== mode || chatBaseline.source.version !== result.settingsVersion
                    || !sameStrictJsonValue(readSavedSecretTransferSourceV1(chatBaseline.source.raw).legacyChatCredential, chatCredential)) {
                    return { status: 'pending', reason: 'changed' };
                }
                catalog = await readSavedSecretCatalogInContext(context);
                if (!catalog.ok) return { status: 'pending', reason: 'source-unavailable' };
                resource = catalog.resources.find((candidate): candidate is HealthySavedSecretResourceMaterialV1 =>
                    isHealthySavedSecretResourceMaterialV1(candidate) && candidate.entry.ref === resourceRef);
            }
            if (!resource) return { status: 'pending', reason: 'source-unavailable' };
            const verified = await verifyRetainedLegacyCredentialReferenceInContext(context, scope, chatBaseline, chatCredential, resource);
            if (!verified.ok) return { status: 'pending', reason: verified.reason };
            verifiedReferences.push(verified.reference);
            retainedReceiptProofs.push({ baseline: chatBaseline, credential: chatCredential, resource });
            // This retained source still belongs to Provider import. A verified
            // existing resource is not permission to normalize or remove it.
            if (transfers.length === 0) return pending ?? (retainedProofsNeedRevalidation || sourceFrontier
                ? await verifyRetainedReceipts() : { status: 'complete', verifiedReferences });
        }
        if (transfers.length === 0 && verifiedReferences.length > 0) return pending ?? (retainedProofsNeedRevalidation || sourceFrontier
            ? await verifyRetainedReceipts() : { status: 'complete', verifiedReferences });
        // Only secrets that can't be opened were found, so nothing was moved and no history entry is owed.
        if (historyIntent === 'current-read' && transfers.length === 0 && unreadable.length > 0) return pending ?? { status: 'complete' };
        const catalog = await readSavedSecretCatalogInContext(context);
        if (!catalog.ok) return pending ?? { status: 'pending', reason: 'history-pending' };
        const { encryption } = await context.resolveAccountEncryption();
        const materialized = await materializeSavedSecretResources({ resources: catalog.resources,
            decryptDataKeyEnvelope: (encryptedDataKey, dataKeyPurpose) => encryption
                ? encryption.decryptEncryptionKey(encryptedDataKey, { ...scope, dataKeyPurpose, workClass: 'interactive' }) : Promise.resolve(null) });
        context.assertCurrent();
        const usable = new Set(materialized.entries.filter(entry => entry.materialStatus === 'ready' && entry.capabilities.use).map(entry => entry.ref));
        const resources = catalog.resources.flatMap(resource => isHealthySavedSecretResourceMaterialV1(resource)
            && resource.entry.revision !== null && usable.has(resource.entry.ref)
            ? [{ resourceId: resource.resourceId, ownerAccountId: resource.entry.ownerAccountId ?? '',
                revision: resource.entry.revision, materialStatus: resource.entry.materialStatus }] : []);
        historyStarted = true;
        const cleanup = await normalizeTransferredSavedSecretHistoryInContext(context, scope, transfers, capturedControlRevision,
            { accountId: scope.accountId, source: beforeHistory.source, resources });
        if (cleanup.status !== 'complete') pending ??= { status: 'pending', reason: 'history-pending' };
        if (pending) return pending;
        // History is an asynchronous boundary, not authority to keep using an
        // earlier resource/source observation. Only retained receipt flows need
        // this final read-only proof; ordinary source transfers stay unchanged.
        return await verifyRetainedReceipts();
    } catch (error) {
        if (isTeamActionApprovalPendingError(error)) throw error;
        // Previously acknowledged imports remain committed. Partial source or
        // history cleanup is independent of other valid resource material.
        return pending ?? { status: 'pending', reason: transfers.length || historyStarted ? 'history-pending' : 'source-unavailable' };
    }
}

/**
 * Rewrites an owned shared resource through the one update Action: its name,
 * its value, and — when the owner explicitly asks — the mode it is stored in.
 *
 * A conversion is the same write as a rotation: the content is opened in the
 * current mode and resealed in the requested one, so the resource keeps its id,
 * reference, recipients and revision line. Converting into E2EE seals a new
 * resource data key and carries the owner's own envelope, exactly as creation
 * does; the remaining recipients are then prepared by the existing census pass.
 * Converting into Plain discloses the value to the Home, which is why its
 * caller confirms the trust change before reaching this operation.
 */
export async function updateSavedSecretResource(params: Readonly<{
    scope: ServerAccountScope;
    resourceId: string;
    expectedRevision: number;
    nextName?: string;
    nextValue?: string;
    nextSource?: SavedSecretExternalSourceV1;
    withdrawHostedWorkerConsent?: HostedWorkerSecretConsentV1;
    cloudSessionCredential?: HomeCloudSessionCredentialCopy;
    termsAcceptance?: HostedTermsAcceptance;
    executeAdmittedMutation?: SavedSecretAdmittedMutationExecute;
    /** Explicit owner directive; absent follows the shared Account write-mode policy. */
    toMode?: 'plain' | 'e2ee';
    decryptDataKeyEnvelope?: (encryptedDataKey: string) => Promise<Uint8Array | null>;
}> & SavedSecretUpdateApprovalHandlers): Promise<SavedSecretResourceUpdateResult> {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    let context: ProfileAccountContext | undefined;
    try {
        context = await captureLazyActionAccountContext(params.scope.serverId);
        if (context.accountId !== params.scope.accountId) return { ok: false, reason: 'changed' };
        return await updateSavedSecretResourceInContext(context, { ...params,
            executeAdmittedMutation: params.executeAdmittedMutation ?? runTeamAction });
    } catch (error) {
        if (isTeamActionApprovalPendingError(error)) throw error;
        return projectSavedSecretResourceUpdateError(error);
    } finally {
        context?.dispose();
    }
}

/** Already-admitted credential settlement borrows its captured Account and the same update owner. */
type SavedSecretResourceUpdateDraft = Readonly<{
    resourceId: string; expectedRevision?: number; nextName?: string; nextValue?: string; nextSource?: SavedSecretExternalSourceV1;
    withdrawHostedWorkerConsent?: HostedWorkerSecretConsentV1;
    cloudSessionCredential?: HomeCloudSessionCredentialCopy;
    termsAcceptance?: HostedTermsAcceptance;
    toMode?: 'plain' | 'e2ee';
    decryptDataKeyEnvelope?: (encryptedDataKey: string) => Promise<Uint8Array | null>;
}>;

type PreparedSavedSecretResourceUpdate = Readonly<{
    ok: true;
    input: SharedSavedSecretUpdateInputV1;
    accountMode: 'plain' | 'e2ee';
    entry: HealthySavedSecretResourceMaterialV1['entry'];
    content: NonNullable<ReturnType<typeof prepareSavedSecretResourceUpdateContentV1>>['content'];
    nextMode: 'plain' | 'e2ee';
    /** A Plain to E2EE conversion's new data key; the caller zeroes it. */
    convertedResourceDataKey: Uint8Array | null;
    encryption: Awaited<ReturnType<ProfileAccountContext['resolveAccountEncryption']>>['encryption'] | null;
}>;

/**
 * The owner-only update content for one resource, sealed against its current
 * mode and revision but not sent. The Saved Secret update route and a Connected
 * Account credential write that edits its held key both carry this input.
 */
export async function prepareSavedSecretResourceUpdateInContext(context: ProfileAccountContext,
    params: SavedSecretResourceUpdateDraft): Promise<PreparedSavedSecretResourceUpdate | Exclude<SavedSecretResourceUpdateResult, Readonly<{ ok: true }>>> {
    const scope = { serverId: context.serverId, accountId: context.accountId };
    const decryptDataKeyEnvelope = params.decryptDataKeyEnvelope ?? (async (encryptedDataKey: string) => {
        const { encryption } = await context.resolveAccountEncryption();
        context.assertCurrent();
        return encryption ? encryption.decryptEncryptionKey(encryptedDataKey, { ...scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive' }) : null;
    });
    const accountMode = await context.resolveAccountMode();
    // A held Connected Account reference identifies the resource without pinning a revision.
    // Read that exact resource and use its revision for the owner-only update below.
    const catalog = await readSavedSecretCatalogInContext(context, context.invocationSignal, {
        resourceId: params.resourceId,
        ...(params.expectedRevision === undefined ? {} : { expectedRevision: params.expectedRevision, requireManage: true }),
    });
    context.assertCurrent();
    if (!catalog.ok) return projectSavedSecretResourceUpdateFailure(catalog.failure);
    const resource = catalog.resources.find((candidate): candidate is HealthySavedSecretResourceMaterialV1 => (
        isHealthySavedSecretResourceMaterialV1(candidate)
        && candidate.resourceId === params.resourceId
    ));
    if (!resource || resource.entry.relationship !== 'owner' || resource.entry.materialStatus !== 'ready') {
        return { ok: false, reason: 'unavailable' };
    }
    if (params.expectedRevision !== undefined && resource.entry.revision !== params.expectedRevision) return { ok: false, reason: 'changed' };
    if (!resource.storedContent) return { ok: false, reason: 'unavailable' };
    const expectedRevision = params.expectedRevision ?? resource.entry.revision!;

    let resourceDataKey: Uint8Array | null = null;
    let convertedResourceDataKey: Uint8Array | null = null;
    try {
        if (resource.encryptionMode === 'e2ee') {
            if (!resource.recipientEnvelope) return { ok: false, reason: 'unavailable' };
            resourceDataKey = await decryptDataKeyEnvelope(resource.recipientEnvelope.encryptedDataKey);
            if (!resourceDataKey) return { ok: false, reason: 'unavailable' };
        }
        const prepared = prepareSavedSecretResourceUpdateContentV1({ resourceId: resource.resourceId,
            resourceMode: resource.encryptionMode, accountMode, storedContent: resource.storedContent,
            resourceDataKey, nextName: params.nextName, nextValue: params.nextValue, nextSource: params.nextSource,
            withdrawHostedWorkerConsent: params.withdrawHostedWorkerConsent, toMode: params.toMode,
            cloudSessionCredential: params.cloudSessionCredential });
        if (!prepared) return { ok: false, reason: 'unavailable' };
        const { content, mode: nextMode } = prepared;
        const encryption = nextMode === 'e2ee' && resource.encryptionMode === 'plain'
            ? (await context.resolveAccountEncryption()).encryption : null;
        context.assertCurrent();
        if (nextMode === 'e2ee' && resource.encryptionMode === 'plain') {
            // A Plain resource holds no data key, so the conversion seals one
            // and the owner's envelope travels with it.
            if (accountMode !== 'e2ee' || !encryption) return { ok: false, reason: 'unavailable' };
            convertedResourceDataKey = getRandomBytes(32);
        }
        const sealingDataKey = convertedResourceDataKey ?? resourceDataKey;
        const storedContent = nextMode === 'plain'
            ? sealSavedSecretResourceStoredContentV1({ resourceId: resource.resourceId, mode: 'plain', content })
            : sealSavedSecretResourceStoredContentV1({
                resourceId: resource.resourceId,
                mode: 'e2ee',
                resourceDataKey: sealingDataKey!,
                content,
                randomBytes: getRandomBytes,
            });
        const keyEnvelopes = convertedResourceDataKey && encryption
            ? [await sealOwnerSavedSecretResourceEnvelope(
                context,
                convertedResourceDataKey,
                encryption,
            )]
            : [];
        const result: PreparedSavedSecretResourceUpdate = {
            ok: true,
            input: {
                resourceId: resource.resourceId,
                expectedRevision,
                displayName: content.name,
                kind: content.kind,
                storedContent,
                ...(params.termsAcceptance ? { termsAcceptance: params.termsAcceptance } : {}),
                // An explicit `toMode` is the owner's confirmed directive and always
                // travels ("Keep Home-managed" sends 'plain' for a resource already Plain).
                ...(prepared.toMode === undefined ? {} : { toMode: prepared.toMode }),
                ...(keyEnvelopes.length > 0 ? { keyEnvelopes } : {}),
            },
            accountMode, entry: resource.entry, content, nextMode, convertedResourceDataKey, encryption,
        };
        convertedResourceDataKey = null;
        return result;
    } finally {
        resourceDataKey?.fill(0);
        convertedResourceDataKey?.fill(0);
    }
}

/** Held Connected Account keys: each update commits with the credential write that carries it. */
export async function prepareSavedSecretResourceCredentialRotationsInContext(context: ProfileAccountContext,
    secrets: readonly Readonly<{ resourceId: string; value: string }>[]): Promise<
    Readonly<{ status: 'prepared'; updates: readonly SharedSavedSecretUpdateInputV1[] }> | Readonly<{ status: 'conflict' | 'unavailable' }>> {
    const updates: SharedSavedSecretUpdateInputV1[] = [];
    for (const secret of secrets) {
        const prepared = await prepareSavedSecretResourceUpdateInContext(context, { resourceId: secret.resourceId, nextValue: secret.value });
        if (!prepared.ok) return { status: prepared.reason === 'changed' ? 'conflict' : 'unavailable' };
        prepared.convertedResourceDataKey?.fill(0);
        updates.push(prepared.input);
    }
    return { status: 'prepared', updates };
}

export async function updateSavedSecretResourceInContext(context: ProfileAccountContext, params: SavedSecretResourceUpdateDraft & Readonly<{
    executeAdmittedMutation?: SavedSecretAdmittedMutationExecute;
}> & SavedSecretUpdateApprovalHandlers): Promise<SavedSecretResourceUpdateResult> {
    const scope = { serverId: context.serverId, accountId: context.accountId };
    const executeAdmittedMutation: SavedSecretAdmittedMutationExecute = params.executeAdmittedMutation ?? (async mutation => {
        const result = await requestHomeDomain({ scope,
            path: SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update'], method: 'POST', effect: 'write',
            input: mutation.input, schema: SharedSavedSecretMutationOutputV1Schema,
            signal: context.invocationSignal, requestAuthority: context,
        });
        return result.ok ? { kind: 'succeeded', value: mutation.parse(result.value) }
            : { kind: 'failed', failure: result.failure };
    });
    let convertedResourceDataKey: Uint8Array | null = null;
    try {
        const prepared = await prepareSavedSecretResourceUpdateInContext(context, params);
        if (!prepared.ok) return prepared;
        convertedResourceDataKey = prepared.convertedResourceDataKey;
        const { accountMode, content, nextMode, encryption, entry } = prepared;
        // An approved-later conversion re-derives its data key from the
        // committed resource, since this call's copy is zeroed on return.
        const publishReceipt = (value: SavedSecretMutationOutput) => applySavedSecretCatalogEntryAcknowledgement(scope,
            { ...entry, name: content.name, kind: content.kind, encryptionMode: nextMode, revision: value.revision },
            context!.accountLifetime.isCurrent());
        const onApprovalSucceeded = async (value: SavedSecretMutationOutput) => {
            publishReceipt(value);
            const preparation = encryption ? await repairApprovedSavedSecretResourceEnvelopesBestEffort({
                scope: scope,
                resourceId: prepared.input.resourceId,
                expectedRevision: value.revision,
            }) : {};
            await params.onApprovalSucceeded?.({ ...value, ...preparation });
        };
        const currentMode = (await fetchAccountEncryptionMode(context.credentials, { request: context.request })).mode;
        context.assertCurrent();
        if (currentMode !== accountMode) return { ok: false, reason: 'changed' };
        const outcome = await executeAdmittedMutation({
            scope: scope,
            actionId: 'secrets.shared.update',
            input: prepared.input,
            parse: (value) => SharedSavedSecretMutationOutputV1Schema.parse(value),
            onApprovalSucceeded,
            ...(params.onApprovalFailed ? { onApprovalFailed: (code, failure) => params.onApprovalFailed?.(
                code, projectSavedSecretResourceUpdateFailure(...readSavedSecretResourceApprovalFailure(code, failure)),
            ) } : {}),
        });
        context.assertResultCurrent('write');
        if (outcome.kind !== 'succeeded') {
            return projectSavedSecretResourceUpdateFailure(outcome.failure);
        }
        publishReceipt(outcome.value);
        const preparation = convertedResourceDataKey ? await repairSavedSecretResourceEnvelopesBestEffort({
            scope: scope,
            resourceId: prepared.input.resourceId,
            expectedRevision: outcome.value.revision,
            resourceDataKey: convertedResourceDataKey,
            storedContent: prepared.input.storedContent,
        }) : {};
        return { ok: true, ...preparation };
    } catch (error) {
        if (isTeamActionApprovalPendingError(error)) throw error;
        return projectSavedSecretResourceUpdateError(error);
    } finally {
        convertedResourceDataKey?.fill(0);
    }
}

export async function setSavedSecretResourceGrants(params: Readonly<{
    scope: ServerAccountScope;
    resourceId: string;
    expectedRevision: number;
}> & (
    | Readonly<{ automationScope: SavedSecretGrantAutomationScopeV1 }>
    | Readonly<{
        automationScope?: never;
        encryptionMode: 'plain' | 'e2ee';
        accountGrants: readonly string[];
        teamGrants: readonly string[];
        groupGrants: readonly string[];
    }>
) & SavedSecretApprovalHandlers<SavedSecretMutationOutput & SavedSecretRecipientPreparation>): Promise<SavedSecretResourceOperationResult> {
    let resourceDataKey: Uint8Array | null = null;
    let storedContent: SavedSecretResourceStoredContentV1 | null = null;
    try {
        if (!params.automationScope && params.encryptionMode === 'e2ee') {
            const opened = await withProfileAccount(params.scope, undefined, async (context) => {
                const catalog = await readSavedSecretCatalogInContext(context, undefined,
                    { resourceId: params.resourceId, expectedRevision: params.expectedRevision });
                context.assertCurrent();
                if (!catalog.ok) return projectSavedSecretResourceOperationFailure(catalog.failure);
                const resource = catalog.resources.find((candidate): candidate is HealthySavedSecretResourceMaterialV1 =>
                    isHealthySavedSecretResourceMaterialV1(candidate) && candidate.resourceId === params.resourceId);
                if (!resource) return { ok: false as const, reason: 'unavailable' as const };
                if (resource.entry.revision !== params.expectedRevision) return { ok: false as const, reason: 'changed' as const };
                if (!resource.recipientEnvelope) {
                    return { ok: false as const, reason: 'unavailable' as const,
                        failure: { code: 'credential_unavailable', context: { materialStatus: resource.entry.materialStatus } } };
                }
                const { encryption } = await context.resolveAccountEncryption();
                const dataKey = await encryption?.decryptEncryptionKey(resource.recipientEnvelope.encryptedDataKey, {
                    ...params.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive',
                    shouldContinue: context.accountLifetime.isCurrent,
                });
                if (!context.accountLifetime.isCurrent()) {
                    dataKey?.fill(0);
                    return { ok: false as const, reason: 'changed' as const };
                }
                return dataKey ? { ok: true as const, dataKey, storedContent: resource.storedContent }
                    : { ok: false as const, reason: 'unavailable' as const, failure: { code: 'credential_unavailable' } };
            }, 'identity');
            if (!opened.ok) return opened;
            resourceDataKey = opened.dataKey;
            storedContent = opened.storedContent;
        }

        const finishApproved = async (value: SavedSecretMutationOutput) => {
            const preparation = !params.automationScope && params.encryptionMode === 'e2ee'
                ? await repairApprovedSavedSecretResourceEnvelopesBestEffort({
                    scope: params.scope, resourceId: params.resourceId, expectedRevision: value.revision,
                }) : {};
            await params.onApprovalSucceeded?.({ ...value, ...preparation });
        };
        const outcome = await runTeamAction({
            scope: params.scope,
            actionId: 'secrets.shared.grants.set',
            input: {
                resourceId: params.resourceId,
                expectedRevision: params.expectedRevision,
                ...(params.automationScope
                    ? { accountGrants: [], teamGrants: [], groupGrants: [], automationScope: params.automationScope }
                    : { accountGrants: [...params.accountGrants], teamGrants: [...params.teamGrants], groupGrants: [...params.groupGrants] }),
            },
            parse: (value) => SharedSavedSecretMutationOutputV1Schema.parse(value),
            onApprovalSucceeded: finishApproved,
            ...(params.onApprovalFailed ? { onApprovalFailed: params.onApprovalFailed } : {}),
        });
        if (outcome.kind !== 'succeeded') {
            return projectSavedSecretResourceOperationFailure(outcome.failure);
        }
        const preparation = resourceDataKey ? await repairSavedSecretResourceEnvelopesBestEffort({
            scope: params.scope, resourceId: params.resourceId, expectedRevision: outcome.value.revision, resourceDataKey, storedContent,
        }) : {};
        return { ok: true, ...preparation };
    } catch (error) {
        if (isTeamActionApprovalPendingError(error)) throw error;
        return projectSavedSecretResourceOperationError(error);
    } finally {
        resourceDataKey?.fill(0);
    }
}
