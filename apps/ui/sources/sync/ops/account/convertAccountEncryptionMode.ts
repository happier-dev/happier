import { bindMachineAccessActionHttpRequestV1 } from '@happier-dev/protocol/actions';
import { MACHINE_ACCESS_GRANTS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machine/accessActionIdsV1';
import { readMachineOwnerShareRemainingV1, sealMachineOwnerShareStatementFromGrantsV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';
import { listAutomationDefinitions } from '@/sync/api/automations/apiAutomations';
import { AccountEncryptionMigrationItemReadError } from './accountEncryptionMigrationItemReadError';
import { getConnectedMetadataCatalog } from '@/sync/store/settings/connectedMetadataCatalogSnapshot';
import { resolveConnectedServiceProfileLabel, resolveQualifiedConnectedAccountLabel } from '@/sync/domains/connectedServices/connectedServiceProfilePreferences';
import { decryptArtifactListItems } from '@/sync/engine/artifacts/syncArtifacts';
import { projectAccountEncryptionIdentity } from '@happier-dev/sync-client';
import { resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { deriveLegacyAccountContentKey } from '@/sync/encryption/encryption';
import { resolveKeptSavedSecretOwnerKeys, resolveScopedAccountEncryption } from '@/sync/encryption/scopedAccountEncryption';
import { requestAccountPqEnrollmentAtHome } from '@/auth/flows/enrollCreatedAccountPq';
import { readOriginalRecoverySecretForModeConversion } from '@/auth/encryption/readOriginalRecoveryContentKey';
import { authChallengeProofV3, readReportedHomeAddress } from '@/auth/flows/challenge';
import { KeyChallengeV2IssueResponseSchema } from '@happier-dev/protocol/auth/keyChallenge';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1, verifyAccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { isInitialAccountPqBindingProof, type AccountPqCurrentBindingProof } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import type { AccountRecoveryRotationBindingV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { AccountRecipientKeyUnavailableError, projectVerifiedOtherResourceRecipientV1, summarizeResourceRecipientReadinessV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { AccountScopedContentRootRequiredError, admitAccountWritePolicy, type AccountScopedCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ConnectedServiceIdSchema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { z } from 'zod/mini';
import { Modal } from '@/modal';
import { t } from '@/text';
import { sync } from '@/sync/sync';
import { storage } from '@/sync/domains/state/storage';
import { getMachineDisplayName, readMachineName } from '@/utils/sessions/machineDisplayNames';
import { HappyError } from '@/utils/errors/errors';
import { readServerUnreachableFetchCode } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { derivePasswordAuthenticationKey } from '@/auth/password/preparePasswordCredential';
import { resolveHomePasswordUnlockAddress, withPasswordRecoveryEnvelope } from '@/auth/password/recoverPasswordEnvelopeSecret';
import { createEmailPasswordDraft, describeEmailPasswordFailure, resolveEmailPasswordProblemMessage, validateEmailPasswordDraft } from '@/components/account/auth/emailPassword/emailPasswordFormModel';
import { holdsAccountE2eeMaterial, isDataKeyAuthCredentials, isLegacyAuthCredentials, isTokenOnlyAuthCredentials, withAccountE2eeCustody } from '@/auth/storage/tokenStorage';
import { sealAccountEncryptionOffStatementV1 } from '@happier-dev/protocol/account/encryptionOffStatementV1';
import { fetchAccountEncryptionCurrentness } from '@/sync/api/account/apiAccountEncryptionMode';
import { accountEncryptionMigrationResponseError, accountEncryptionMigrationTooLargeError,
    migrateAccountEncryptionMode, readAccountEncryptionMigrationBlockers, readAccountEncryptionMigrationPluginDataInventory } from '@/sync/api/account/apiAccountEncryptionMigrate';
import { buildAccountEncryptionMigrateToPlainRequest } from '@/sync/ops/account/buildAccountEncryptionMigrateToPlainRequest';
import { getConnectedServiceCredentialSealed } from '@/sync/api/account/apiConnectedServicesV2';
import { buildAccountEncryptionMigrateToE2eeRequest, signAccountEncryptionMigrateToE2eeRequest } from '@/sync/ops/account/buildAccountEncryptionMigrateToE2eeRequest';
import { getConnectedServiceCredentialPlain } from '@/sync/api/account/apiConnectedServicesV3';
import { getQualifiedConnectedAccountConfigurationV4, getQualifiedConnectedAccountCredentialV4 } from '@/sync/api/account/apiQualifiedConnectedAccountsV4';
import { AccountEncryptionMigrateRequestSchema, AccountEncryptionMigrateSettingsHistoryInventoryPageSchema,
    AccountEncryptionMigrateUnsignedRequestSchema,
    createAccountEncryptionMigrateRequestBindingDigestV1, type AccountEncryptionMigrateRequest } from '@happier-dev/protocol/account/encryptionMigrate';
import { accountEncryptionSettingsHistoryUnavailable, type AccountEncryptionSettingsHistoryMigrationCandidate } from './buildAccountEncryptionSettingsHistoryDirective';
import { createEncryptionFromAuthCredentials, holdsReplacedAccountKeys } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { fetchLiveOwnedMachineRows } from '@/sync/engine/machines/syncMachines';
import { fetchAccountEncryptionMigrationKvInventory } from '@/sync/ops/account/fetchAccountEncryptionMigrationKvInventory';
import { createArtifactAccessApi, fetchArtifactBlob, fetchArtifactReadBatch, stageArtifactBlobAccountEncryptionConversion, cancelArtifactBlobAccountEncryptionConversion } from '@/sync/api/artifacts/apiArtifacts';
import { readStepSessionOwnerFactsForPlain } from '@/sync/api/session/claimWorkflowStepSession';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { cancelWorkflowRunFileConversion, createWorkflowRunFilmConversionTransport }
    from '@/sync/api/automations/workflowRunFileTransport';
import { readWorkflowRunFilmCapability } from '@/sync/api/automations/apiWorkflowRunStorage';
import { MACHINE_POOL_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/machines/pools/actionIdsV1';
import { createMachinePoolActionClient, MachinePoolActionError } from '@/sync/api/machines/machinePoolActions';
import { createMachinePresetCollectionClient } from '@/sync/ops/machines/machinePresetCollectionClient';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { buildAccountEncryptionPluginDataDirectives } from '@/sync/ops/account/buildAccountEncryptionPluginDataDirectives';
import { readTaskSharesOfInventory } from '@/sync/ops/account/buildAccountEncryptionTodosDirective';
import { AccountEncryptionMachineKeyUnavailableError, buildAccountEncryptionMigrationStorageDirectives, readArtifactMigrationRecipients } from '@/sync/ops/account/buildAccountEncryptionMigrationStorageDirectives';
import { fetchAccountEncryptionMigrationSessionInventory } from '@/sync/ops/account/fetchAccountEncryptionMigrationSessionInventory';
import { fetchAccountEncryptionMigrationArtifactInventory } from '@/sync/ops/account/fetchAccountEncryptionMigrationArtifactInventory';
import { fetchAccountEncryptionMigrationDiscussionInventory, readDiscussionSharesOfInventory } from '@/sync/ops/account/buildAccountEncryptionDiscussionsDirective';
import { fetchAccountEncryptionMigrationAutomationsInventory } from '@/sync/ops/account/fetchAccountEncryptionMigrationAutomationsInventory';
import { createAccountEncryptionMigrationAutomationConverter } from './buildAccountEncryptionMigrationAutomations';
import { reduceAccountEncryptionMigrationFinishedRunsAfterDeadline, selectAccountEncryptionMigrationFinishedRuns, withAccountEncryptionMigrationFinishedRuns } from './selectAccountEncryptionMigrationFinishedRuns';
import { readServerHttpRequestBodyUtf8ByteLengthV1, SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { fetchAccountEncryptionMigrationPrivateLabelInventory } from '@/sync/ops/account/fetchAccountEncryptionMigrationPrivateLabelInventory';
import { fetchAccountEncryptionMigrationManagedMachinePresetsInventory } from '@/sync/ops/account/fetchAccountEncryptionMigrationManagedMachinePresetsInventory';
import { fetchReviewCommentAccountEncryptionMigrationInventory } from '@/sync/domains/reviews/comments/accountEncryptionMigrationApi';
import { fetchSessionOrganizationAccountEncryptionMigrationInventory } from '@/sync/ops/account/fetchSessionOrganizationAccountEncryptionMigrationInventory';
import { accountEncryptionRestoreRequired, isAccountKeyRegistered, prepareAccountEncryptionMigrateToE2eeKey } from '@/sync/ops/account/prepareAccountEncryptionMigrateToE2eeKey';
import { openAccountEncryptionFirstKeyExternalAuthUrl, prepareAccountEncryptionFirstKeyExternalAuth, requestAccountEncryptionFirstKeyPasswordProof, retryPendingAccountEncryptionFirstKeyExternalAuth, resumeAccountEncryptionFirstKeyExternalAuth, startAccountEncryptionFirstKeyExternalAuth, shouldRetainAccountEncryptionMigrationArtifactUploads } from '@/sync/ops/account/accountEncryptionFirstKeyExternalAuth';
import { fetchAccountEncryptionSessionDraftMigrationCandidates } from './fetchAccountEncryptionSessionDraftMigrationCandidates';
import { fetchAccountEncryptionWorkspaceExecutionConfigMigrationCandidates } from '@/sync/ops/account/fetchAccountEncryptionWorkspaceExecutionConfigMigrationCandidates';
import { fetchAccountEncryptionProjectTrustMigrationCandidates } from '@/sync/ops/account/fetchAccountEncryptionProjectTrustMigrationCandidates';
import { runAccountEncryptionModeMigration } from '@/sync/ops/account/runAccountEncryptionModeMigration';
import { fetchAccountEncryptionSessionFollowRulesMigrationCandidates } from '@/sync/ops/account/fetchAccountEncryptionSessionFollowRulesMigrationCandidates';
import { fetchAccountEncryptionAuthoringMemoryMigrationCandidates } from '@/sync/ops/account/fetchAccountEncryptionAuthoringMemoryMigrationCandidates';
import { fetchAccountEncryptionProjectRowsMigrationCandidates } from '@/sync/ops/account/fetchAccountEncryptionProjectRowsMigrationCandidates';
import { readProfileCatalog } from '@/sync/api/account/apiProfileCatalog';
import { readPromptLibraryCatalogProjection } from '@/sync/api/account/apiPromptLibraryCatalog';
import { readProviderCatalog } from '@/sync/api/account/apiProviderCatalog';
import { fetchAccountEncryptionProviderConnectionsMigrationCandidate } from '@/sync/ops/account/fetchAccountEncryptionProviderConnectionsMigrationCandidate';
import { fetchAccountEncryptionAcpCatalogMigrationCandidate } from '@/sync/ops/account/fetchAccountEncryptionAcpCatalogMigrationCandidate';
import { fetchAccountEncryptionMcpServerCatalogMigrationCandidate } from '@/sync/ops/account/fetchAccountEncryptionMcpServerCatalogMigrationCandidate';
import { fetchAccountEncryptionConnectedAccountCatalogMigrationCandidates } from '@/sync/ops/account/fetchAccountEncryptionConnectedAccountCatalogMigrationCandidates';
import { fetchAccountEncryptionEntityCatalogMigrationCandidates } from '@/sync/ops/account/fetchAccountEncryptionEntityCatalogMigrationCandidates';
import { prepareAccountEncryptionModePasswordCredential } from '@/sync/api/auth/accountSecurity';
import { decodeBase64 } from '@/encryption/base64';
import { buildItemSharesKvKeyV1, emptyItemSharesV1, isEmptyItemShareAudienceV1, itemShareAudienceOfV1, setItemShareAudiencesV1, type ItemShareAudienceV1, type ItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { kvMutate } from '@/sync/api/account/apiKv';
import { encodeAccountStoredJsonContent } from '@/sync/encryption/accountStoredJsonContent';
import type { ServerFetch } from '@/sync/http/client';
import { presentAccountRecoveryKeyEntry } from '@/components/settings/account/presentAccountRecoveryKeyEntry';
import { captureAccountSettingsRequest } from '@/sync/api/account/accountSettingsRequest';
import { readHttpConditionalTransportScope } from '@/sync/api/httpConditionalCache';
import { persistAccountE2eeMaterialCustody } from './accountE2eeMaterialCustody';
import { readAccountSettingsBaseline } from '@/sync/engine/settings/accountSettingsBaseline';
import { settingsParse } from '@/sync/domains/settings/settings';
import { resolveHomeKeyChallengeExpectedAudience } from '@/auth/flows/resolveHomeAuthenticationTarget';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { Profile } from '@/sync/domains/profiles/profile';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import type { AuthContextType } from '@/auth/context/AuthContext';
import { fetchAccountSecurity } from '@/sync/api/auth/accountSecurity';
import { readSavedSecretCatalog } from '@/sync/api/account/apiSavedSecretCatalog';
import { isOwnedSavedSecretInSourceMode } from '@/sync/ops/account/buildAccountEncryptionSavedSecretResourcesDirective';
import { qualifiedConnectedAccountLegacyProjectionKeys } from '@/sync/ops/account/resealQualifiedConnectedAccountMigrationCredentials';
import { materializeSavedSecretResources } from '@/sync/engine/settings/materializeSavedSecretResources';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BrokerSignerChangeDeliveryV1Schema } from '@happier-dev/protocol/broker/brokerJobV1';
import { inspectUiDeploymentBrokerCustody } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { bindSwitchBroker, prepareModeSwitchBrokerSignerChange, type ChooseContinuedBrokerPermissions } from '@/sync/ops/account/brokerSignerChange';
import { homeDomainFailureCode } from '@/sync/api/home/homeDomainActions';
import type { HomeDomainFailure } from '@/sync/api/home/homeServerActionTransport';
import { readSavedSecretResourceRecipientReadiness } from '@/sync/ops/settings/savedSecretResourceOperations';
import { readDiscussionAttachmentStoredContent, stageDiscussionAttachmentAccountEncryptionConversion,
    cancelDiscussionAttachmentAccountEncryptionConversion } from '@/sync/api/discussions/discussionAttachmentTransport';

class AccountEncryptionScopeChangedError extends Error {
    constructor() {
        super('Account encryption scope changed');
        this.name = 'AccountEncryptionScopeChangedError';
    }
}

export class AccountEncryptionModeChangedError extends Error {
    constructor(readonly mode: 'plain' | 'e2ee') {
        super('Account encryption mode changed while preparing the migration');
        this.name = 'AccountEncryptionModeChangedError';
    }
}

async function createPlainAccountKvRow(key: string, value: string, credentials: AuthCredentials, request: ServerFetch) {
    const created = await kvMutate(credentials, [{ key, value, version: -1 }], { request, retry: 'none' });
    const row = created.success ? created.results.find(result => result.key === key) : undefined;
    if (!row) throw new Error('Account migration could not create the record of shared items');
    return { key, value, version: row.version };
}

/** The owner’s current Team preset delegations, read with the same custody as the App’s preset list. */
async function readMachinePresetShares(params: Readonly<{
    scope: ServerAccountScope;
    homeId: string;
    request: ServerFetch;
    readOwnedMachines: () => Promise<readonly Readonly<{ id: string }>[]>;
    signal?: AbortSignal;
}>): Promise<ItemSharesV1 | undefined> {
    const { scope, homeId, request, readOwnedMachines, signal } = params;
    const listed = await createMachinePresetCollectionClient(scope, homeId).list({ signal });
    if (listed.kind === 'failed') {
        if (listed.code === 'unsupported_action') return undefined;
        throw new Error(listed.code);
    }
    // A Plain Account can't open the Team presets it made while encrypted. Members may still create from them.
    const delegated = listed.value.filter(preset => preset.owner.kind === 'team' && preset.teamAcquireDelegated === true && preset.archivedAt === undefined);
    const ownedMachineIds = delegated.some(preset => !preset.controllerPoolId && preset.controller)
        ? new Set((await readOwnedMachines()).map(machine => machine.id))
        : undefined;
    const pools = delegated.some(preset => preset.controllerPoolId)
        ? (await createMachinePoolActionClient({ request }).execute(MACHINE_POOL_LIST_ACTION_ID_V1, {}, { serverId: scope.serverId, signal })
            .catch(error => {
                if (error instanceof MachinePoolActionError && error.status === 404) return { pools: [] };
                throw error;
            })).pools
        : [];
    const ownedPoolIds = new Set(pools.filter(pool => pool.access?.canManage).map(view => view.pool.id));
    const items = delegated.flatMap(preset => {
        const owned = preset.controllerPoolId ? ownedPoolIds.has(preset.controllerPoolId)
            : preset.controller && ownedMachineIds?.has(preset.controller.machineId);
        return owned ? [{ id: preset.id, audience: itemShareAudienceOfV1([preset.owner]) }] : [];
    });
    return items.length ? setItemShareAudiencesV1(emptyItemSharesV1('machine_preset'), items) : undefined;
}

const AccountEncryptionModeSchema = z.enum(['plain', 'e2ee']);
/** The `settings.invoke` value of a completed conversion. */
export const AccountEncryptionModeConversionResultSchema = z.object({
    mode: AccountEncryptionModeSchema,
    sharedReadersAwaitingEncryption: z.optional(z.literal(true)),
    /** What became of the entries and permissions in the private service. Left out when it holds nothing. */
    brokerSignerChange: z.optional(z.union([BrokerSignerChangeDeliveryV1Schema, z.strictObject({ status: z.literal('formerKeyElsewhere') })])),
});
/** The `settings.invoke` value of an unavailable conversion; `mode` is set when the Account mode moved underneath it. */
export const AccountEncryptionModeConversionFailureSchema = z.object({
    message: z.optional(z.string()),
    mode: z.optional(AccountEncryptionModeSchema),
    status: z.optional(z.number()),
    requestId: z.optional(z.string()),
    details: z.optional(z.unknown()),
});

function readRetainedRecipient(request: ServerFetch, signal?: AbortSignal) {
    return requestAccountPqEnrollmentAtHome(
        async (path, init, consume) => consume(await request(path, init, { retry: 'none' })),
        { operation: 'prepare_pq_enrollment' }, signal,
    );
}

/**
 * Turning encryption on needs the Account's key. A sign-in that holds none, on an Account that has one, can't keep it on the
 * device either: only restoring the Account brings it. That is said before the person is asked anything about the switch.
 */
export function refuseEncryptionWithoutAccountKey({ credentials, currentness }: Readonly<{
    credentials: AuthCredentials;
    currentness: Pick<Awaited<ReturnType<typeof fetchAccountEncryptionCurrentness>>, 'mode' | 'signingKeyFingerprint' | 'contentKeyFingerprint'>;
}>): void {
    const { mode, signingKeyFingerprint, contentKeyFingerprint } = currentness;
    if (mode !== 'plain') return;
    const registered = isAccountKeyRegistered(signingKeyFingerprint);
    const hasAccountKey = holdsAccountE2eeMaterial(credentials)
        && (!isDataKeyAuthCredentials(credentials) || Boolean(credentials.encryption.contentRoot));
    if (registered ? hasAccountKey : contentKeyFingerprint === null) return;
    throw accountEncryptionRestoreRequired();
}

function collectEncryptionAudience(
    ownerAccountId: string,
    records: readonly ItemSharesV1[],
    recipientLists: readonly (readonly { recipientAccountId: string }[] | undefined)[],
): ItemShareAudienceV1 | undefined {
    const accounts = new Set<string>();
    const teams = new Set<string>();
    const groups = new Set<string>();
    for (const record of records) {
        for (const { audience, shown } of [...record.items, ...record.folders ?? []]) {
            for (const id of [...audience.accountIds, ...shown ?? []]) accounts.add(id);
            for (const id of audience.teamIds) teams.add(id);
            for (const id of audience.groupIds) groups.add(id);
        }
    }
    for (const recipients of recipientLists) {
        for (const { recipientAccountId } of recipients ?? []) accounts.add(recipientAccountId);
    }
    accounts.delete(ownerAccountId);
    const audience = { accountIds: [...accounts].sort(), teamIds: [...teams].sort(), groupIds: [...groups].sort() };
    return isEmptyItemShareAudienceV1(audience) ? undefined : audience;
}

function savedSecretMigrationReadError(failure: HomeDomainFailure<string>): HappyError {
    const code = homeDomainFailureCode(failure);
    return new HappyError(
        code === 'resource_changed' ? t('settingsAccount.encryptionInventoryChanged') : t('settingsAccount.encryptionUpdateFailed'),
        failure.retryable, {
            code, status: failure.httpStatus, requestId: failure.requestId, details: failure.details,
            failureCause: failure.failureCause, effectAttempted: failure.effectAttempted,
        },
    );
}

type AccountEncryptionHistoryReview = Readonly<{
    retained: number;
    reason: 'initial' | 'transaction_deadline';
    audience?: ItemShareAudienceV1;
}>;

export type ConfirmAccountEncryptionModeConversion = (review: AccountEncryptionHistoryReview & Readonly<{
    toMode: 'plain' | 'e2ee';
    optOutUnavailable: boolean;
    signal?: AbortSignal;
}>) => Promise<boolean>;

/** One whole-Account conversion owner shared by Settings and Agent Actions. */
export async function convertAccountEncryptionMode(params: Readonly<{
    credentials: AuthCredentials;
    profile: Pick<Profile, 'connectedServicesV2' | 'connectedAccountsV4' | 'linkedProviders'>;
    settingsScope: AccountSettingsScope;
    accountEncryptionMode: 'plain' | 'e2ee';
    toMode: 'plain' | 'e2ee';
    admitSettings: () => Promise<void>;
    confirmFinishedRunHistory?: (review: AccountEncryptionHistoryReview) => Promise<boolean>;
    /** Left out: every standing permission is paused until the person allows it again. */
    chooseBrokerPermissions?: ChooseContinuedBrokerPermissions;
    persistCredentials: AuthContextType['loginWithCredentials'];
    signal?: AbortSignal;
}>): Promise<Readonly<z.infer<typeof AccountEncryptionModeConversionResultSchema>> | 'interaction_opened' | null> {
    const { credentials, profile, settingsScope, accountEncryptionMode } = params;
    const nextMode = params.toMode;
    let temporaryRecoverySecret: Uint8Array | undefined;
    let temporaryOriginalProofSecret: Uint8Array | undefined;
    let targetMaterial: AccountScopedCryptoMaterial | undefined;
    let capturedRequest: Awaited<ReturnType<typeof captureAccountSettingsRequest>> = null;
    const stagedArtifactUploads: string[] = [];
    const stagedDiscussionUploads: string[] = [];
    const stagedRunFileUploads: string[] = [];
    let retainStagedArtifactUploads = false;
    let firstKeyArtifactCustody: Parameters<typeof shouldRetainAccountEncryptionMigrationArtifactUploads>[0]['firstKey'];
    let cancelStagedArtifactUploads: (() => Promise<void>) | null = null;
    try {
        capturedRequest = await captureAccountSettingsRequest({
            credentials,
            settingsScope,
            signal: params.signal,
        });
        if (!capturedRequest) return null;
        const homeScope = capturedRequest.scope;
        const accountId = homeScope.accountId;
        const requireCurrentScope = (): void => {
            if (!capturedRequest?.isCurrent()) {
                throw new AccountEncryptionScopeChangedError();
            }
        };
        const homeRequest = capturedRequest.request;
        const fetchQualifiedConnectedAccountCredential = (ref: Parameters<typeof getQualifiedConnectedAccountCredentialV4>[1]) =>
            getQualifiedConnectedAccountCredentialV4(credentials, ref, { request: homeRequest, forEncryptionMigration: true });
        const readConversionCurrentness = () => fetchAccountEncryptionCurrentness(credentials, { request: homeRequest }).catch((error: unknown) => {
            const code = readServerUnreachableFetchCode(error);
            if (code) throw new HappyError(code, true, { code, kind: 'network', cause: error });
            throw error;
        });
        const migrationScope = capturedRequest;
        const target = capturedRequest.target;
        // Terminal cleanup remains bound to the old Home/Account even after its active scope retires.
        const cleanupRequest = createServerFetchAtEndpoint({ endpointUrl: target.serverUrl,
            serverId: target.serverId, credentials,
            ...(target.runtimeOrigin ? { runtimeOrigin: target.runtimeOrigin } : {}),
            ...(target.homeCarrier ? { homeCarrier: target.homeCarrier } : {}),
            ...(target.certificateEndpoint ? { certificateEndpoint: target.certificateEndpoint } : {}),
        });
        const cancelStagedRunFiles = () => stagedRunFileUploads.map(uploadId => cancelWorkflowRunFileConversion(cleanupRequest, uploadId));
        cancelStagedArtifactUploads = async () => {
            await Promise.allSettled([
                ...cancelStagedRunFiles(),
                ...stagedArtifactUploads.map(uploadId => cancelArtifactBlobAccountEncryptionConversion(credentials, uploadId, { request: cleanupRequest })),
                ...stagedDiscussionUploads.map(uploadId => cancelDiscussionAttachmentAccountEncryptionConversion({ request: cleanupRequest, uploadId })),
            ]);
        };
        if (!capturedRequest.isCurrent()) return null;
        if (
            nextMode === 'e2ee'
            && isTokenOnlyAuthCredentials(
                credentials,
            )
        ) {
            const replayed =
                await retryPendingAccountEncryptionFirstKeyExternalAuth({
                    currentCredentials: credentials,
                    persistCredentials: params.persistCredentials,
                    target,
                    scopeGuard: capturedRequest,
                });
            // Saving the first key retires the captured sign-in. Its receipt still belongs to this Home.
            if (replayed) return replayed;
        }
        const currentness = await readConversionCurrentness();
        if (!capturedRequest.isCurrent()) return null;
        requireCurrentScope();
        if (
            currentness.mode
            !== accountEncryptionMode
        ) {
            requireCurrentScope();
            throw new AccountEncryptionModeChangedError(currentness.mode);
        }
        if (currentness.mode === nextMode) {
            await params.admitSettings();
            requireCurrentScope();
            return { mode: currentness.mode };
        }
        const sourceIdentity = projectAccountEncryptionIdentity(currentness);
        if (currentness.mode === 'e2ee' && isTokenOnlyAuthCredentials(credentials)) throw new AccountScopedContentRootRequiredError();
        const sourceEncryption = await resolveScopedAccountEncryption({
            serverId: target.serverId, serverUrl: target.serverUrl, credentials, observedIdentity: sourceIdentity,
        });
        const sourceStorage = await resolveAccountScopedStorageContext(credentials, {
            encryption: sourceEncryption, request: homeRequest, serverId: target.serverId, usage: 'identity',
            readIdentity: async () => sourceIdentity,
        });
        requireCurrentScope();
        if (sourceStorage.mode === 'e2ee' && !sourceStorage.material.contentRoot) throw new AccountScopedContentRootRequiredError();
        await params.admitSettings();
        requireCurrentScope();

        const blockers = await readAccountEncryptionMigrationBlockers(homeRequest, params.signal).catch(() => null);
        requireCurrentScope();
        params.signal?.throwIfAborted();
        if (blockers) {
            const messages: string[] = [];
            if (blockers.pets) messages.push(t('settingsAccount.encryptionPetBlocks'));
            if (blockers.pluginWebhooks) messages.push(t('settingsAccount.encryptionPluginWebhooksPending'));
            if (blockers.linkedArtifactIds.length > 0) {
                const rows = await fetchArtifactReadBatch(credentials, blockers.linkedArtifactIds,
                    { request: homeRequest, projection: 'headers', signal: params.signal }).catch(() => []);
                const opened = await decryptArtifactListItems({
                    artifacts: rows.flatMap(row => row.ok ? [row.artifact] : []),
                    credentials, encryption: sourceEncryption, accountMode: currentness.mode, artifactDataKeys: new Map(),
                    includeProvenance: false,
                });
                requireCurrentScope();
                params.signal?.throwIfAborted();
                const names = opened.flatMap(row => row.isDecrypted && row.title?.trim() ? [row.title.trim()] : []);
                if (names.length) messages.push(t('settingsAccount.encryptionNamedLinksBlock', { names: names.join(', ') }));
                messages.push(t('settingsAccount.encryptionConversionLinksRetained'));
            }
            if (messages.length) {
                throw new HappyError(messages.join('\n\n'), false, {
                    code: blockers.pluginWebhooks ? 'plugin_webhooks_pending' : blockers.pets ? 'pets_not_empty' : 'artifacts_not_empty',
                });
            }
        }

        const readSavedSecretResources = async () => {
            const catalog = await readSavedSecretCatalog(homeScope, params.signal);
            requireCurrentScope();
            if (!catalog.ok && catalog.failure.kind !== 'unsupported') throw savedSecretMigrationReadError(catalog.failure);
            return catalog.ok ? catalog.resources : undefined;
        };
        let savedSecretResourcesRead: ReturnType<typeof readSavedSecretResources> | undefined;
        const home = getServerProfileById(target.serverId);
        const custody = inspectUiDeploymentBrokerCustody({
            homeId: home?.serverIdentityId,
            endpointUrl: capturedRequest.endpointUrl,
            configuredHomeUrls: [home?.canonicalServerUrl, home?.serverUrl],
        });
        if (currentness.mode === 'e2ee' && nextMode === 'plain') {
            if ('cloud' in custody && custody.cloud) {
                const refuseReadableCredentials = () => {
                    throw new HappyError(t('settingsAccount.encryptionCloudItemsBlock'), false, { code: 'broker_operation_unavailable' });
                };
                const legacyProjections = qualifiedConnectedAccountLegacyProjectionKeys(profile.connectedAccountsV4);
                if (profile.connectedAccountsV4.some(account => account.secretLocation !== 'broker')
                    || profile.connectedServicesV2.some(({ serviceId, profiles }) => profiles.some(({ profileId }) =>
                        !legacyProjections.has(JSON.stringify([serviceId, profileId]))))) {
                    refuseReadableCredentials();
                }

                // Reuse the migration's existing catalog read before asking for confirmation.
                const resources = await (savedSecretResourcesRead = readSavedSecretResources());
                const owned = resources
                    ?.filter(row => isOwnedSavedSecretInSourceMode(row, 'e2ee'))
                    .filter(row => row.storedContent && row.recipientEnvelope && row.entry.revision !== null) ?? [];
                if (owned.some(({ entry }) => entry.storage?.kind === 'value')) refuseReadableCredentials();

                // Older rows omit the descriptor. A Connected Account reference can also carry a copied credential.
                const needsOpen = owned.filter(({ entry }) => !entry.storage || entry.storage.kind === 'connectedAccount');
                if (needsOpen.length > 0 && sourceEncryption) {
                    const { contents } = await materializeSavedSecretResources({
                        resources: needsOpen,
                        isCurrent: capturedRequest.isCurrent,
                        readOwnerKeys: includeHistory => sourceEncryption.readSavedSecretOwnerKeys(params.signal, includeHistory),
                        decryptDataKeyEnvelope: (encryptedDataKey, dataKeyPurpose) => sourceEncryption.decryptEncryptionKey(encryptedDataKey, {
                            ...homeScope, dataKeyPurpose, workClass: 'interactive', signal: params.signal,
                        }),
                    });
                    requireCurrentScope();
                    if ([...contents.values()].some(content => content.v === 1 || (content.v === 3 && content.cloudSessionCredential))) {
                        refuseReadableCredentials();
                    }
                }
            }
        }

        if (nextMode === 'e2ee') refuseEncryptionWithoutAccountKey({ credentials, currentness });
        const homeAudience = resolveHomeKeyChallengeExpectedAudience({ kind: 'saved_profile', profileRef: target.serverId });
        const expectedAudience = nextMode === 'e2ee' ? homeAudience : null;
        const readArtifactRecipients = createArtifactAccessApi(credentials, { request: homeRequest }).readRecipients;
        const artifactCensuses = new Map<string, Awaited<ReturnType<typeof readArtifactRecipients>>>();
        const readArtifactCensusForMigration = async (artifactId: string) => {
            const cached = artifactCensuses.get(artifactId);
            if (cached) return cached;
            const census = await readArtifactRecipients(artifactId);
            requireCurrentScope();
            artifactCensuses.set(artifactId, census);
            return census;
        };
        let ownedMachines: ReturnType<typeof fetchLiveOwnedMachineRows> | undefined;
        const readOwnedMachines = () => ownedMachines ??= fetchLiveOwnedMachineRows({
            credentials, daemonStateScope: 'full', request: homeRequest, fresh: true, accountId,
        });
        const readSharingInventory = async () => {
            let artifactShares: ItemSharesV1 | undefined;
            const [todoRows, artifactRows, discussionsInventory, pluginDataInventory, machinePresetShares, savedSecretResources] = await Promise.all([
                fetchAccountEncryptionMigrationKvInventory({ namespace: 'todo', credentials, request: homeRequest, scope: migrationScope }),
                fetchAccountEncryptionMigrationArtifactInventory({ credentials, request: homeRequest, scope: migrationScope,
                    encryptionMode: currentness.mode, onShares: shares => { artifactShares = shares; } }),
                fetchAccountEncryptionMigrationDiscussionInventory({ request: homeRequest, token: credentials.token, scope: migrationScope }),
                readAccountEncryptionMigrationPluginDataInventory(homeRequest, params.signal),
                nextMode === 'e2ee' && expectedAudience ? readMachinePresetShares({
                    scope: homeScope, homeId: expectedAudience.serverIdentityId, request: homeRequest, readOwnedMachines, signal: params.signal,
                }) : undefined,
                savedSecretResourcesRead ?? readSavedSecretResources(),
            ]);
            requireCurrentScope();
            const sharedSecrets = nextMode === 'e2ee' ? savedSecretResources?.flatMap(row => {
                if (!isOwnedSavedSecretInSourceMode(row, currentness.mode) || !row.entry.audience) return [];
                const { accounts, teams, groups } = row.entry.audience;
                const audience = itemShareAudienceOfV1([...accounts, ...teams, ...groups]);
                return isEmptyItemShareAudienceV1(audience) ? [] : [{ row, audience }];
            }) ?? [] : [];
            const secretShares = [];
            const savedSecretRecipientCensuses = new Map<string, Extract<Awaited<ReturnType<typeof readSavedSecretResourceRecipientReadiness>>, { ok: true }>['recipients']>();
            for (const { row, audience } of sharedSecrets) {
                const census = await readSavedSecretResourceRecipientReadiness({ scope: homeScope, resourceId: row.resourceId, signal: params.signal });
                requireCurrentScope();
                if (!census.ok) {
                    if ('failure' in census) throw savedSecretMigrationReadError(census.failure);
                    if (census.code !== 'resource_changed') {
                        throw new HappyError(t('settingsAccount.encryptionUpdateFailed'), false, { code: census.code });
                    }
                }
                if (!census.ok || census.revision !== row.entry.revision) {
                    throw accountEncryptionMigrationResponseError(400, { error: 'invalid-params', reason: 'migration_inventory_changed' });
                }
                const recipients = census.recipients.filter(recipient => recipient.account.accountId !== accountId);
                savedSecretRecipientCensuses.set(row.resourceId, recipients);
                secretShares.push({ id: row.resourceId, audience });
            }
            const savedSecretShares = secretShares.length ? setItemShareAudiencesV1(emptyItemSharesV1('saved_secret'), secretShares) : undefined;
            const shareRecords = nextMode === 'e2ee'
                ? [artifactShares, readTaskSharesOfInventory(accountId, todoRows), readDiscussionSharesOfInventory(discussionsInventory),
                    machinePresetShares, savedSecretShares].filter(record => record !== undefined)
                : [];
            return { todoRows, artifactRows, artifactShares, discussionsInventory, pluginDataInventory, machinePresetShares,
                savedSecretResources, savedSecretShares, savedSecretRecipientCensuses, shareRecords };
        };
        const confirmRunHistory = params.confirmFinishedRunHistory;
        const includeRunFilms = await readWorkflowRunFilmCapability(homeRequest, params.signal);
        requireCurrentScope();
        const stageWorkflowRunFilm = includeRunFilms ? createWorkflowRunFilmConversionTransport({
            request: homeRequest, signal: params.signal, assertCurrent: requireCurrentScope,
            onStaged: uploadId => stagedRunFileUploads.push(uploadId),
        }) : undefined;
        const fetchAutomationsInventory = (beforeRunId?: string) => fetchAccountEncryptionMigrationAutomationsInventory({
            request: homeRequest, signal: params.signal, toMode: nextMode, beforeRunId,
            ...(includeRunFilms ? { includeRunFilms: true } : {}),
        });
        const reviewedInventory = await fetchAutomationsInventory();
        const finishedInventory = reviewedInventory.finishedRuns;
        const reviewRunHistory = async (review: AccountEncryptionHistoryReview): Promise<boolean> => {
            if (!confirmRunHistory && (review.retained > 0 || review.audience)) {
                throw new HappyError(t('settingsAccount.encryptionConfirmInApp'), false, { code: 'confirmation_required' });
            }
            const accepted = confirmRunHistory ? await confirmRunHistory(review) : true;
            requireCurrentScope();
            params.signal?.throwIfAborted();
            return accepted;
        };
        requireCurrentScope();
        const reviewPreparedRequest = Boolean(finishedInventory?.total);
        const sharingInventory = nextMode === 'e2ee' && !reviewPreparedRequest ? await readSharingInventory() : undefined;
        let reviewedAudience: ItemShareAudienceV1 | undefined;
        if (sharingInventory) {
            const artifactRecipientLists = [];
            for (const row of sharingInventory.artifactRows) {
                artifactRecipientLists.push(await readArtifactMigrationRecipients(row, migrationScope, currentness.mode, readArtifactCensusForMigration));
                requireCurrentScope();
            }
            reviewedAudience = collectEncryptionAudience(accountId, sharingInventory.shareRecords, [
                ...artifactRecipientLists,
                ...sharingInventory.todoRows.map(row => row.resource?.recipients),
                ...sharingInventory.discussionsInventory.items.map(row => 'recipients' in row ? row.recipients.recipients : undefined),
                ...sharingInventory.pluginDataInventory.collections.map(row => row.resource?.recipients),
                ...Array.from(sharingInventory.savedSecretRecipientCensuses.values(), recipients =>
                    recipients.map(({ account }) => ({ recipientAccountId: account.accountId }))),
            ]);
        }
        if (!reviewPreparedRequest && !await reviewRunHistory({
            retained: 0, reason: 'initial', ...(reviewedAudience ? { audience: reviewedAudience } : {}),
        })) {
            return null;
        }

        const { labelsByKey } = getConnectedMetadataCatalog(homeScope);
        const connectedServiceProfiles = profile.connectedServicesV2.flatMap((svc) =>
            svc.profiles.map((p) => ({
                serviceId: ConnectedServiceIdSchema.parse(svc.serviceId),
                profileId: p.profileId,
                displayName: resolveConnectedServiceProfileLabel({ labelsByKey, serviceId: svc.serviceId, profileId: p.profileId }) ?? undefined,
            })),
        );
        const qualifiedConnectedAccounts = profile.connectedAccountsV4.map(account => ({
            ...account,
            displayName: resolveQualifiedConnectedAccountLabel({
                labelsByKey, service: account.ref.service, accountId: account.ref.accountId,
            }) ?? account.displayName,
        }));
        const accountSecurity = await fetchAccountSecurity(homeRequest, params.signal);
        requireCurrentScope();
        let retainedRecipientPreparation: ReturnType<typeof readRetainedRecipient> | undefined;
        const prepareRetainedRecipient = () => retainedRecipientPreparation ??= readRetainedRecipient(homeRequest, params.signal);
        const { signingKeyFingerprint: expectedSigningKeyFingerprint, contentKeyFingerprint: expectedContentKeyFingerprint } = currentness;
        const keyParams = { credentials, expectedSigningKeyFingerprint, expectedContentKeyFingerprint };
        requireCurrentScope();
        if (nextMode === 'e2ee' && !expectedAudience) throw new AccountRecipientKeyUnavailableError('update_required');
        let rotatedRecipient: AccountRecoveryRotationBindingV1 | undefined;
        let recoveryLocator: Uint8Array | undefined;
        const enterRecoveryKey = async () => {
            const entered = await presentAccountRecoveryKeyEntry(t('settingsAccount.encryptionRecoveryKeyRequired'));
            temporaryRecoverySecret = entered?.secret;
            recoveryLocator = entered?.locator;
            requireCurrentScope();
            return entered;
        };
        let completedLegacyCredentials: AuthCredentials | undefined;
        let preparedE2eeKey: Awaited<ReturnType<typeof prepareAccountEncryptionMigrateToE2eeKey>> | null = null;
        if (expectedAudience) {
            if (isLegacyAuthCredentials(credentials) && credentials.recoveryLocator && holdsReplacedAccountKeys(credentials)) {
                recoveryLocator = decodeBase64(credentials.recoveryLocator, 'base64url');
                temporaryRecoverySecret = decodeBase64(credentials.secret, 'base64url');
            } else {
                try {
                    preparedE2eeKey = await prepareAccountEncryptionMigrateToE2eeKey(keyParams);
                    temporaryRecoverySecret = preparedE2eeKey.seed;
                } catch (error) {
                    if (!(error instanceof HappyError) || error.code !== 'restore_required'
                        || !isAccountKeyRegistered(expectedSigningKeyFingerprint)) throw error;
                    requireCurrentScope();
                    await prepareRetainedRecipient();
                    requireCurrentScope();
                    const entered = await enterRecoveryKey();
                    if (!entered) return null;
                    if (!entered.locator) {
                        preparedE2eeKey = await prepareAccountEncryptionMigrateToE2eeKey({ ...keyParams, recoverySecret: entered.secret });
                        entered.secret.fill(0);
                        temporaryRecoverySecret = preparedE2eeKey.seed;
                    }
                }
            }
            if (recoveryLocator && temporaryRecoverySecret) {
                const response = await prepareRetainedRecipient();
                requireCurrentScope();
                if (response?.status !== 'enrolled' || isInitialAccountPqBindingProof(response.enrollment)) {
                    throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
                }
                const originalSecret = await readOriginalRecoverySecretForModeConversion({
                    request: homeRequest, homeId: expectedAudience.serverIdentityId, accountId,
                    locator: recoveryLocator, secret: temporaryRecoverySecret, assertCurrent: requireCurrentScope,
                }, response.enrollment);
                try {
                    let conversionCredentials = credentials;
                    const legacy = isLegacyAuthCredentials(credentials) ? credentials : undefined;
                    if (!legacy?.legacyContentKey) {
                        const originalContentKey = await deriveLegacyAccountContentKey(originalSecret);
                        try {
                            const legacyContentKey = encodeBase64(originalContentKey, 'base64url');
                            if (legacy) {
                                conversionCredentials = completedLegacyCredentials = { ...legacy, legacyContentKey };
                            } else {
                                // A linked device keeps its sign-in. The entered key only prepares the conversion.
                                conversionCredentials = { token: credentials.token,
                                    secret: encodeBase64(temporaryRecoverySecret, 'base64url'),
                                    recoveryLocator: encodeBase64(recoveryLocator, 'base64url'),
                                    legacyContentKey,
                                };
                            }
                        } finally { originalContentKey.fill(0); }
                    }
                    preparedE2eeKey = await prepareAccountEncryptionMigrateToE2eeKey({
                        ...keyParams, credentials: conversionCredentials, recoverySecret: originalSecret,
                    });
                    temporaryOriginalProofSecret = preparedE2eeKey.seed;
                    rotatedRecipient = response.enrollment;
                } finally {
                    originalSecret.fill(0);
                }
            }
        }
        requireCurrentScope();
        const requireRecoveryKeyProof = async ({ secret, locator }: Readonly<{ secret: Uint8Array; locator?: Uint8Array }>) => {
            // Tagged keys provide their proof through the password mutation challenge.
            if (!locator) (await prepareAccountEncryptionMigrateToE2eeKey({ ...keyParams, recoverySecret: secret })).seed.fill(0);
        };
        let transitionPassword = accountSecurity.password.status === 'enrolled' && (nextMode === 'e2ee' || accountSecurity.nativeEmail)
            ? await Modal.prompt(
                t('settingsAccount.nativePassword.currentPassword'),
                t('settingsAccount.nativePassword.currentPasswordForEncryptionChange'),
                { inputType: 'secure-text' },
            )
            : null;
        requireCurrentScope();
        if (nextMode === 'plain' && accountSecurity.password.status === 'enrolled') {
            const email = accountSecurity.nativeEmail;
            if (email && transitionPassword === null) return null;
            if (email && transitionPassword !== null) {
                const runtimeOrigin = readHttpConditionalTransportScope(homeRequest)?.runtimeOrigin;
                if (!runtimeOrigin) throw new Error('Account Settings request has no Home transport');
                const unlockAddress = resolveHomePasswordUnlockAddress({ ...target, runtimeOrigin });
                try {
                    await withPasswordRecoveryEnvelope({
                        email, password: transitionPassword, request: homeRequest, signal: migrationScope.signal,
                        readAddress: () => unlockAddress,
                    }, async ({ accountId: unlockedAccountId, secret, locator }) => {
                        if (unlockedAccountId !== accountId) throw accountEncryptionRestoreRequired();
                        await requireRecoveryKeyProof({ secret, locator });
                        requireCurrentScope();
                        temporaryRecoverySecret = secret.slice();
                        recoveryLocator = locator;
                    });
                } catch (error) {
                    requireCurrentScope();
                    if (error instanceof HappyError && error.status === 403 && error.code === 'method_not_available') {
                        transitionPassword = null;
                    } else if ((error instanceof HappyError && error.code === 'authentication_failed')
                        || (error instanceof Error && error.message === 'password_authentication_failed')) {
                        throw new HappyError(resolveEmailPasswordProblemMessage(describeEmailPasswordFailure(error)), false, {
                            code: 'authentication_failed', kind: 'auth', cause: error,
                            status: error instanceof HappyError ? error.status : undefined,
                        });
                    } else {
                        throw error;
                    }
                }
            }
            if (transitionPassword === null) {
                // This Home cannot unlock by password. A confirmed replacement still needs the Account key.
                const unavailable = t('settingsAccount.nativePassword.unavailable');
                const password = await Modal.prompt(t('settingsAccount.nativePassword.newPassword'), unavailable, { inputType: 'secure-text' });
                requireCurrentScope();
                if (password === null) return null;
                const confirmPassword = await Modal.prompt(t('settingsAccount.nativePassword.confirmPassword'), unavailable, { inputType: 'secure-text' });
                requireCurrentScope();
                if (confirmPassword === null) return null;
                const validation = validateEmailPasswordDraft({ purpose: 'change', draft: { ...createEmailPasswordDraft(), password, confirmPassword } });
                if (!validation.ok) {
                    throw new HappyError(resolveEmailPasswordProblemMessage(validation.problem), false, { code: 'password_not_accepted' });
                }
                transitionPassword = validation.password;
            }
        }
        if (accountSecurity.password.status === 'enrolled' && transitionPassword === null) return null;
        let nativeAuthKey: string | undefined;
        if (nextMode === 'e2ee' && transitionPassword !== null) {
            const kdf = accountSecurity.password.status === 'enrolled' ? accountSecurity.password.kdf : undefined;
            if (!kdf) throw new HappyError('Account password credential is unavailable', false, { code: 'credential_inconsistent' });
            nativeAuthKey = await derivePasswordAuthenticationKey(transitionPassword, kdf, params.signal);
            requireCurrentScope();
        }
        const transitionCredentialRevision = accountSecurity.password.status === 'enrolled'
            ? accountSecurity.password.revision
            : null;
        const transitionChallengeAudience = accountSecurity.password.status === 'enrolled'
            ? resolveHomeKeyChallengeExpectedAudience({
                kind: 'saved_profile',
                profileRef: target.serverId,
            })
            : null;
        if (accountSecurity.password.status === 'enrolled' && transitionCredentialRevision === null) {
            throw new Error('Account password credential revision is unavailable');
        }
        if (accountSecurity.password.status === 'enrolled' && !transitionChallengeAudience) {
            throw new Error('Account password challenge audience is unavailable');
        }
        if (accountSecurity.password.status === 'enrolled' && !temporaryRecoverySecret) {
            if (isLegacyAuthCredentials(credentials)) {
                try {
                    temporaryRecoverySecret = decodeBase64(credentials.secret, 'base64url');
                    recoveryLocator = credentials.recoveryLocator ? decodeBase64(credentials.recoveryLocator, 'base64url') : undefined;
                } catch {
                    throw accountEncryptionRestoreRequired();
                }
            } else {
                if (!isAccountKeyRegistered(currentness.signingKeyFingerprint)) {
                    throw accountEncryptionRestoreRequired();
                }
                const entered = await enterRecoveryKey();
                if (!entered) return null;
                await requireRecoveryKeyProof(entered);
            }
            if (temporaryRecoverySecret?.length !== 32) throw accountEncryptionRestoreRequired();
            requireCurrentScope();
        }
        const transitionSecret = temporaryRecoverySecret ?? null;
        const targetE2eePasswordCredential = transitionPassword !== null && transitionSecret && nextMode === 'e2ee'
            ? await prepareAccountEncryptionModePasswordCredential(homeRequest, {
                fromMode: 'plain', toMode: 'e2ee', password: transitionPassword,
                accountId,
                expectedCredentialRevision: transitionCredentialRevision!,
                normalizedNativeEmail: accountSecurity.nativeEmail,
                secret: transitionSecret,
                ...(recoveryLocator ? { recoveryLocator } : {}),
                expectedAudience: transitionChallengeAudience!,
                scope: capturedRequest,
            })
                : null;
        requireCurrentScope();
        const targetEncryption =
            nextMode === 'e2ee'
                ? await createEncryptionFromAuthCredentials(
                    preparedE2eeKey!
                        .credentials,
                )
                : null;
        requireCurrentScope();
        let recipientProof: Parameters<typeof buildAccountEncryptionMigrateToE2eeRequest>[0]['recipientProof'];
        if (preparedE2eeKey) {
            targetMaterial = resolveAccountScopedCryptoMaterialFromCredentials(preparedE2eeKey.credentials, true);
        }
        if (preparedE2eeKey?.requiresExternalAuthProof && expectedAudience) {
            const enrollment = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
                homeId: expectedAudience.serverIdentityId, accountId,
                recoverySecret: preparedE2eeKey.seed, randomBytes: getRandomBytes,
            });
            requireCurrentScope();
            recipientProof = { targetAccountRecipient: enrollment };
        } else if (preparedE2eeKey && expectedAudience) {
            const continuationSecret = transitionSecret ?? preparedE2eeKey.seed;
            const signContinuation: NonNullable<NonNullable<
                Parameters<typeof buildAccountEncryptionMigrateToE2eeRequest>[0]['recipientProof']
            >['signContinuation']> = async operation => {
                requireCurrentScope();
                const response = await homeRequest('/v1/auth/challenge', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ expectedAccountId: accountId, continuation: operation }),
                    signal: params.signal,
                }, { includeAuth: false, retry: 'none' });
                // A Home that is only busy says nothing about its version.
                if (response.status >= 500 || response.status === 429) {
                    throw new HappyError(t('errors.serverError'), true, { status: response.status, kind: 'server' });
                }
                if (!response.ok) throw new AccountRecipientKeyUnavailableError('update_required');
                const challenge = KeyChallengeV2IssueResponseSchema.parse(await response.json());
                requireCurrentScope();
                const { signature } = await authChallengeProofV3(continuationSecret, {
                    proofSuite: 'ml-dsa-65', credentialKind: 'account', purpose: operation.kind,
                    locator: recoveryLocator,
                    challenge, expectedAudience, expectedAccountId: accountId,
                    acceptAlternateOrigin: true,
                    readReportedAddress: () => readReportedHomeAddress(homeRequest),
                    continuation: { operation, credentialKind: 'account' },
                });
                requireCurrentScope();
                return { proofSuite: 'ml-dsa-65', challengeId: challenge.challengeId,
                    signature: encodeBase64(signature, 'base64') };
            };
            const response = await prepareRetainedRecipient();
            requireCurrentScope();
            if (response?.status === 'ready') {
                // A keyed Plain Account has no recipient yet: this conversion enrolls it, exactly as for a keyless one.
                // A Machine that predates enrollment has to update first; the Home refuses to admit it unnamed.
                if (response.predecessorInstallations.length !== 0) throw new AccountRecipientKeyUnavailableError('update_required');
                const enrollment = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
                    homeId: expectedAudience.serverIdentityId, accountId,
                    recoverySecret: preparedE2eeKey.seed, randomBytes: getRandomBytes,
                });
                requireCurrentScope();
                if (response.mlDsa65Pk && response.mlDsa65Pk !== enrollment.binding.mlDsa65Pk) {
                    throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
                }
                // The Home already admits this Account by its signing key, so that key signs the conversion.
                recipientProof = { targetAccountRecipient: enrollment, ...(response.mlDsa65Pk ? { signContinuation } : {}) };
            } else if (response?.status !== 'enrolled') throw new AccountRecipientKeyUnavailableError('update_required');
            else {
                let admitted: AccountPqCurrentBindingProof;
                if (rotatedRecipient) {
                    admitted = rotatedRecipient;
                } else {
                    // Key preparation compared this locator to the Account currentness fingerprint.
                    const ed25519Pk = encodeBase64(decodeBase64(preparedE2eeKey.keyProof.publicKey), 'base64url');
                    const initial = await verifyAccountPqEnrollmentV1(response.enrollment, { homeId: expectedAudience.serverIdentityId, accountId, ed25519Pk });
                    if (!initial) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
                    if (!targetMaterial?.contentRoot) throw new AccountRecipientKeyUnavailableError('update_required');
                    const recipientPublicKey = encodeBase64(await deriveAccountXWingDraft11PublicKey(targetMaterial.contentRoot), 'base64url');
                    requireCurrentScope();
                    if (recipientPublicKey !== initial.binding.xWingDraft11Pk) {
                        throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
                    }
                    admitted = initial;
                }
                recipientProof = { targetAccountRecipient: admitted, signContinuation };
            }
        }
        const sessionModes = new Map<string, Readonly<{ sessionId: string; encryptionMode: 'plain' | 'e2ee' }>>();
        const [
            { todoRows, artifactRows, artifactShares, discussionsInventory, pluginDataInventory, machinePresetShares,
                savedSecretResources, savedSecretShares, savedSecretRecipientCensuses, shareRecords },
            machineRows,
            storedWorkspaceRows,
            sessionRows,
            reviewCommentsInventory,
            sessionOrganizationInventory,
            automationsInventory,
            privateLabelsInventory,
            managedMachinePresetsInventory,
        ] = await Promise.all([
            sharingInventory ?? readSharingInventory(),
            readOwnedMachines(),
            fetchAccountEncryptionMigrationKvInventory({ namespace: 'workspace', credentials, request: homeRequest, scope: capturedRequest }),
            fetchAccountEncryptionMigrationSessionInventory({
                token: credentials.token,
                request: homeRequest,
                scope: capturedRequest,
                onSession: session => sessionModes.set(session.sessionId, session),
            }),
            fetchReviewCommentAccountEncryptionMigrationInventory({ request: homeRequest }),
            fetchSessionOrganizationAccountEncryptionMigrationInventory({ request: homeRequest, includeFollowRules: true }),
            reviewedInventory,
            fetchAccountEncryptionMigrationPrivateLabelInventory({ request: homeRequest, scope: capturedRequest }),
            fetchAccountEncryptionMigrationManagedMachinePresetsInventory({ request: homeRequest, scope: capturedRequest }),
        ]);
        requireCurrentScope();
        // The conversion replaces rows that exist, so an Account that never had this record gets an empty one first.
        const workspaceRows = [...storedWorkspaceRows];
        for (const record of shareRecords) {
            const key = record && buildItemSharesKvKeyV1(record.itemKind);
            if (!key || workspaceRows.some(row => row.key === key)) continue;
            const value = await encodeAccountStoredJsonContent({ mode: 'plain', value: emptyItemSharesV1(record.itemKind), encryption: null });
            workspaceRows.push(await createPlainAccountKvRow(key, value, credentials, homeRequest));
            requireCurrentScope();
        }
        const automations = automationsInventory.templates.map(row => ({
            id: row.automationId, templateVersion: row.expectedTemplateVersion,
            templateCiphertext: row.templateCiphertext,
        }));
        const targetWritePolicy = admitAccountWritePolicy({
            mode: nextMode, accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null,
        });
        let sharedReadersAwaitingEncryption = [...savedSecretRecipientCensuses.values()]
            .some(recipients => recipients.some(recipient => !recipient.signedXWingRecipient));
        const reportSharedRecipients: NonNullable<Parameters<typeof buildAccountEncryptionMigrationStorageDirectives>[0]['reportSharedRecipients']> =
            recipients => {
                sharedReadersAwaitingEncryption ||= Object.values(
                    summarizeResourceRecipientReadinessV1('e2ee', recipients).unavailableCounts,
                ).some(count => count > 0);
            };
        const targetRecipient = recipientProof ? {
            targetAccountRecipient: projectVerifiedOtherResourceRecipientV1(recipientProof.targetAccountRecipient.binding),
            targetRecipientHomeId: recipientProof.targetAccountRecipient.binding.homeId,
        } : { targetRecipientHomeId: homeAudience?.serverIdentityId };
        const pluginDataDirectives = await buildAccountEncryptionPluginDataDirectives({
            ...pluginDataInventory,
            source: sourceStorage,
            target: nextMode === 'plain'
                ? { mode: 'plain', material: null, writePolicy: targetWritePolicy }
                : { mode: 'e2ee', material: targetMaterial!, writePolicy: targetWritePolicy },
            accountId, assertCurrent: requireCurrentScope, randomBytes: getRandomBytes, ...targetRecipient, reportSharedRecipients,
            ...(sourceEncryption ? { openResourceKeys: envelopes => sourceEncryption.decryptEncryptionKeys(envelopes, {
                serverId: target.serverId, accountId, dataKeyPurpose: 'collection', workClass: 'interactive', signal: params.signal,
            }) } : {}),
        });
        let preparedShares: readonly ItemSharesV1[] = [];
        const storageDirectives =
            await buildAccountEncryptionMigrationStorageDirectives({
                sourceAccountCurrentness: currentness,
                sourceStorage,
                fromMode:
                    currentness.mode,
                toMode: nextMode,
                sourceEncryption:
                    nextMode === 'plain'
                        ? sourceEncryption
                        : null,
                targetEncryption,
                readKeptSavedSecretOwnerKeys: async () => resolveKeptSavedSecretOwnerKeys(target.serverId, credentials, params.signal),
                targetWritePolicy,
                ...targetRecipient,
                machines: machineRows,
                createMachineOwnerShareStatement: async row => {
                    const { path, method } = bindMachineAccessActionHttpRequestV1(MACHINE_ACCESS_GRANTS_LIST_ACTION_ID_V1, {
                        serverId: target.serverId, machineId: row.id,
                    });
                    const response = await homeRequest(path, { method, signal: params.signal });
                    const payload: unknown = await response.json().catch(() => null);
                    requireCurrentScope();
                    if (!response.ok) throw accountEncryptionMigrationResponseError(response.status, payload, response.headers.get('x-request-id') ?? undefined);
                    const grants = readMachineOwnerShareRemainingV1(payload, row.id, accountId);
                    if (!grants) throw accountEncryptionMigrationResponseError(400, { error: 'invalid-params', reason: 'migration_inventory_changed' });
                    if (grants.use.length === 0 && grants.manage.length === 0) return undefined;
                    // A computer that never registered an installation can't be named in the record. Its shares
                    // wait for the owner to share it again, and the switch goes on.
                    if (!row.installationId) return undefined;
                    const { targetRecipientHomeId: homeId } = targetRecipient;
                    const contentRoot = targetMaterial?.contentRoot;
                    if (!homeId || !contentRoot) throw new AccountEncryptionMachineKeyUnavailableError(row.id);
                    // The Plain machine's current grants seed its first sealed owner statement.
                    return sealMachineOwnerShareStatementFromGrantsV1(grants, {
                        identity: { homeId, accountId, machineId: row.id, installationId: row.installationId },
                        contentRoot, randomBytes: getRandomBytes,
                    });
                },
                todos: todoRows,
                workspace: workspaceRows,
                artifacts: artifactRows,
                artifactShares,
                reportPreparedShares: shares => { preparedShares = shares; },
                machinePresetShares,
                savedSecretShares,
                discussionsInventory,
                reportSharedRecipients,
                readDiscussionAttachment: (discussionId, messageId, blobId) => readDiscussionAttachmentStoredContent({
                    request: homeRequest, discussionId, messageId, blobId,
                }, params.signal),
                stageDiscussionAttachment: async (discussionId, messageId, blobId, content) => {
                    requireCurrentScope();
                    const staged = await stageDiscussionAttachmentAccountEncryptionConversion({
                        request: homeRequest, discussionId, messageId, blobId, content,
                    }, params.signal);
                    stagedDiscussionUploads.push(staged.uploadId);
                    requireCurrentScope();
                    return staged;
                },
                readArtifactRecipients: readArtifactCensusForMigration,
                ...(sourceEncryption ? { openStepSessionOwnerMetadata: row => readStepSessionOwnerFactsForPlain({
                    scope: homeScope, credentials, encryption: sourceEncryption, request: homeRequest,
                    check: requireCurrentScope, signal: params.signal, sessionId: row.id, row,
                }) } : {}),
                readArtifactBlob: (artifactId, blobId) => fetchArtifactBlob(credentials, artifactId, blobId, currentness.mode, { request: homeRequest }),
                savedSecretResources,
                savedSecretRecipientCensuses,
                stageArtifactBlob: async (artifactId, blobId, content) => {
                    requireCurrentScope();
                    const staged = await stageArtifactBlobAccountEncryptionConversion(credentials, artifactId, blobId, content, { request: homeRequest });
                    stagedArtifactUploads.push(staged.uploadId);
                    requireCurrentScope();
                    return staged;
                },
                sessions: sessionRows,
                reviewCommentsInventory,
                sessionOrganizationInventory,
                automationsInventory,
                readAutomationTitle: async automationId => {
                    const page = await listAutomationDefinitions(credentials, { automationIds: [automationId] }, {
                        serverId: target.serverId,
                        request: (path, init, options) => homeRequest(path, init, { ...options, retry: 'none', recoveryRead: false }),
                        invocationSignal: params.signal,
                        assertCurrent: requireCurrentScope,
                    }).catch(() => undefined);
                    params.signal?.throwIfAborted();
                    requireCurrentScope();
                    return page?.automations.find(automation => automation.id === automationId)?.name;
                },
                stageWorkflowRunFilm,
                plainBrokerReviewAuthority: {
                    homeId: homeAudience?.serverIdentityId, accountId, credentials,
                    isCurrent: capturedRequest.isCurrent, signal: params.signal,
                },
                privateLabels: privateLabelsInventory,
                managedMachinePresetsInventory,
                resolveSession: async sessionId => sessionModes.get(sessionId) ?? null,
                sessionSourceCredentials:
                    credentials,
                sessionTargetCredentials:
                    preparedE2eeKey
                        ?.credentials
                    ?? null,
                scope: capturedRequest,
            });
        const preparedAudience = nextMode === 'e2ee' ? collectEncryptionAudience(accountId, preparedShares, [
            ...(storageDirectives.artifacts.action === 'migrate' ? storageDirectives.artifacts.items.map(row => row.recipientKeyEnvelopes) : []),
            ...(storageDirectives.todos.action === 'migrate' ? storageDirectives.todos.items.map(row => row.recipientKeyEnvelopes) : []),
            ...(storageDirectives.discussions?.items ?? []).map(row => row.recipientKeyEnvelopes),
            ...pluginDataDirectives.collections.map(row => row.recipientKeyEnvelopes),
            ...(storageDirectives.savedSecretResources?.items ?? []).map(row => row.recipientKeyEnvelopes),
        ]) : undefined;
        if (!reviewPreparedRequest && preparedAudience && (['accountIds', 'teamIds', 'groupIds'] as const).some(key => {
            const reviewed = new Set(reviewedAudience?.[key]);
            return preparedAudience[key].some(id => !reviewed.has(id));
        })) {
            throw accountEncryptionMigrationResponseError(400, { error: 'invalid-params', reason: 'migration_inventory_changed' });
        }
        const [authoringMemory, sessionFollowRules, projectRows, workspaceExecutionConfig, sessionDrafts] = await Promise.all([
            fetchAccountEncryptionAuthoringMemoryMigrationCandidates({ storage: sourceStorage, request: homeRequest }),
            fetchAccountEncryptionSessionFollowRulesMigrationCandidates({
                inventory: sessionOrganizationInventory.followRules,
                storage: sourceStorage, request: homeRequest, assertCurrent: requireCurrentScope,
            }),
            fetchAccountEncryptionProjectRowsMigrationCandidates({ storage: sourceStorage, request: homeRequest }),
            fetchAccountEncryptionWorkspaceExecutionConfigMigrationCandidates({ storage: sourceStorage, request: homeRequest }),
            fetchAccountEncryptionSessionDraftMigrationCandidates({ storage: sourceStorage, request: homeRequest, assertCurrent: requireCurrentScope }),
        ]);
        const profileRows = await readProfileCatalog(capturedRequest.scope);
        const promptLibraryProjection = await readPromptLibraryCatalogProjection(capturedRequest.scope);
        requireCurrentScope();
        if (promptLibraryProjection.catalog.status !== 'ready') {
            throw new Error('Prompt library migration census is unavailable');
        }
        const promptLibrary = promptLibraryProjection.catalog.rows;
        const acpCatalog = await fetchAccountEncryptionAcpCatalogMigrationCandidate({
            storage: sourceStorage, request: homeRequest, assertCurrent: requireCurrentScope,
        });
        const mcpServerCatalog = await fetchAccountEncryptionMcpServerCatalogMigrationCandidate({
            storage: sourceStorage, request: homeRequest, assertCurrent: requireCurrentScope,
        });
        const providerCatalog = await readProviderCatalog(capturedRequest.scope, undefined, requireCurrentScope);
        requireCurrentScope();
        if (providerCatalog.status !== 'ready') {
            throw new Error('Provider catalog migration census is unavailable');
        }
        const providerConnections = await fetchAccountEncryptionProviderConnectionsMigrationCandidate({
            storage: sourceStorage, request: homeRequest,
        });
        requireCurrentScope();
        const connectedCatalogs = await fetchAccountEncryptionConnectedAccountCatalogMigrationCandidates({
            storage: sourceStorage, request: homeRequest, assertCurrent: requireCurrentScope,
        });
        requireCurrentScope();
        const projectTrust = await fetchAccountEncryptionProjectTrustMigrationCandidates({ storage: sourceStorage, request: homeRequest });
        requireCurrentScope();
        const entityCatalogs = await fetchAccountEncryptionEntityCatalogMigrationCandidates({
            storage: sourceStorage, capturedRequest,
        });
        requireCurrentScope();
        // Catalog admission can atomically transfer retained roots and
        // advance Settings; capture its conversion revision only afterward.
        const settingsBaseline = await readAccountSettingsBaseline({
            credentials, encryption: sourceEncryption, accountMode: currentness.mode,
            request: homeRequest,
        });
        requireCurrentScope();
        const rawSettings = settingsBaseline.raw;
        const settings = settingsParse(rawSettings ?? {});
        const expectedSettingsVersion = settingsBaseline.version;
        const settingsHistory: AccountEncryptionSettingsHistoryMigrationCandidate[] = [];
        let beforeVersion: number | null = null;
        do {
            requireCurrentScope();
            const query = beforeVersion === null ? '' : `?beforeVersion=${beforeVersion}`;
            const response = await homeRequest(`/v1/account/encryption/migrate/settings-history/inventory${query}`,
                { method: 'GET' }, { includeAuth: true, retry: 'none' });
            requireCurrentScope();
            const data: unknown = await response.json().catch(() => null);
            requireCurrentScope();
            if (!response.ok) throw accountEncryptionMigrationResponseError(response.status, data, response.headers.get('x-request-id') ?? undefined);
            const page = AccountEncryptionMigrateSettingsHistoryInventoryPageSchema.safeParse(data);
            if (!page.success) throw accountEncryptionSettingsHistoryUnavailable();
            for (const row of page.data.items) {
                if (settingsHistory.length > 0 && row.version >= settingsHistory[settingsHistory.length - 1]!.version) {
                    throw accountEncryptionSettingsHistoryUnavailable();
                }
                settingsHistory.push(row);
            }
            if (page.data.nextBeforeVersion !== null && (page.data.items.at(-1)?.version !== page.data.nextBeforeVersion
                || (beforeVersion !== null && page.data.nextBeforeVersion >= beforeVersion))) {
                throw accountEncryptionSettingsHistoryUnavailable();
            }
            beforeVersion = page.data.nextBeforeVersion;
        } while (beforeVersion !== null);
        // Catalog admission can initialize rows and advance the Account cursor.
        // Capture that cursor after the census, before signing; source key
        // fingerprints stay bound to the material used to open the inventory.
        const { version: expectedAccountVersion } = await readConversionCurrentness();
        requireCurrentScope();
        const priorAutomations = storageDirectives.automations;
        const migrationStorageDirectives = {
            ...storageDirectives, ...pluginDataDirectives,
            ...(finishedInventory ? { automations: {
                action: 'migrate' as const,
                templates: priorAutomations?.action === 'migrate' ? priorAutomations.templates : [],
                runs: priorAutomations?.action === 'migrate' ? priorAutomations.runs : [],
                retainedFinishedRuns: { afterRunId: null, count: finishedInventory.total },
            } } : {}),
        };
        let request: AccountEncryptionMigrateRequest = sourceStorage.mode === 'e2ee'
            ? await buildAccountEncryptionMigrateToPlainRequest({
                sourceStorage,
                expectedAccountVersion,
                expectedSigningKeyFingerprint:
                    currentness
                        .signingKeyFingerprint,
                expectedContentKeyFingerprint:
                    currentness
                        .contentKeyFingerprint,
                storageDirectives: migrationStorageDirectives,
                expectedSettingsVersion,
                settings,
                rawSettings,
                settingsHistory,
                connectedServiceProfiles,
                qualifiedConnectedAccounts,
                automations,
                sessionDrafts,
                authoringMemory,
                sessionFollowRules,
                projectRows,
                workspaceExecutionConfig,
                profileRows,
                promptLibrary,
                acpCatalog,
                mcpServerCatalog,
                providerConnections,
                ...entityCatalogs,
                ...connectedCatalogs,
                projectTrust,
                fetchConnectedServiceCredentialSealed: async ({ serviceId, profileId }) =>
                    await getConnectedServiceCredentialSealed(credentials, { serviceId, profileId }, { request: homeRequest }),
                fetchQualifiedConnectedAccountCredential,
                fetchQualifiedConnectedAccountConfiguration: async (ref) =>
                    await getQualifiedConnectedAccountConfigurationV4(credentials, ref, { request: homeRequest }),
                decryptAutomationTemplateRaw: async (payloadCiphertext: string) =>
                    await sourceEncryption!.decryptAutomationTemplateRaw(payloadCiphertext),
                resolveSession: async sessionId => sessionModes.get(sessionId) ?? null,
            })
            : await buildAccountEncryptionMigrateToE2eeRequest({
                targetWritePolicy,
                targetMaterial: targetMaterial!,
                accountId,
                expectedAccountVersion,
                expectedSigningKeyFingerprint:
                    currentness
                        .signingKeyFingerprint,
                expectedContentKeyFingerprint:
                    currentness
                        .contentKeyFingerprint,
                storageDirectives: migrationStorageDirectives,
                recipientProof,
                expectedSettingsVersion,
                settings,
                rawSettings,
                settingsHistory,
                connectedServiceProfiles,
                qualifiedConnectedAccounts,
                automations,
                sessionDrafts,
                authoringMemory,
                sessionFollowRules,
                projectRows,
                workspaceExecutionConfig,
                profileRows,
                promptLibrary,
                acpCatalog,
                mcpServerCatalog,
                providerConnections,
                ...entityCatalogs,
                ...connectedCatalogs,
                projectTrust,
                keyProof:
                    preparedE2eeKey!
                        .keyProof,
                ...(targetE2eePasswordCredential
                    ? { passwordCredential: targetE2eePasswordCredential }
                    : {}),
                fetchConnectedServiceCredentialPlain: async ({ serviceId, profileId }) =>
                    await getConnectedServiceCredentialPlain(credentials, { serviceId, profileId }, { request: homeRequest }),
                fetchQualifiedConnectedAccountCredential,
                fetchQualifiedConnectedAccountConfiguration: async (ref) =>
                    await getQualifiedConnectedAccountConfigurationV4(credentials, ref, { request: homeRequest }),
            });
        requireCurrentScope();
        // The person's own computers and other devices go on by this statement; the Home can't make one.
        const encryptionOffHomeId = nextMode === 'plain' ? homeAudience?.serverIdentityId : undefined;
        const encryptionOffAtMs = encryptionOffHomeId && sourceStorage.mode === 'e2ee' && holdsAccountE2eeMaterial(credentials)
            ? Math.max(Date.now(), (credentials.encryptionOffAtMs ?? -1) + 1) : undefined;
        if (encryptionOffHomeId && encryptionOffAtMs !== undefined && sourceStorage.mode === 'e2ee') {
            request = AccountEncryptionMigrateRequestSchema.parse({ ...request, encryptionOffStatement: sealAccountEncryptionOffStatementV1({
                accountId, homeId: encryptionOffHomeId, offAtMs: encryptionOffAtMs, material: sourceStorage.material,
                writePolicy: sourceStorage.writePolicy, randomBytes: getRandomBytes,
            }) });
        }
        // The former key hands over what the private service holds. Without an answer from it, nothing is switched.
        const switchBroker = bindSwitchBroker(custody, { request: homeRequest, token: credentials.token, signal: params.signal });
        const brokerSignerChange = switchBroker ? await prepareModeSwitchBrokerSignerChange(switchBroker, {
            homeId: switchBroker.pin.homeId, accountId, credentials, isCurrent: capturedRequest.isCurrent, signal: params.signal,
            encryptionMode: currentness.mode,
        }, preparedE2eeKey?.credentials, params.chooseBrokerPermissions).catch((error: unknown) => {
            params.signal?.throwIfAborted();
            const code = parseActionExecuteFailure(error)?.errorCode ?? readServerUnreachableFetchCode(error);
            throw code ? new HappyError(t(code === 'broker_signer_change_undelivered' ? 'standingPermissions.switchWaiting'
                : code === 'broker_operation_unavailable' || readServerUnreachableFetchCode(error) ? 'standingPermissions.switchUnreachable'
                    : 'settingsAccount.encryptionUpdateFailed'),
            true, { code, cause: error }) : error;
        }) : undefined;
        requireCurrentScope();
        if (brokerSignerChange === null) return null;
        if (brokerSignerChange && brokerSignerChange !== 'formerKeyElsewhere') {
            request = AccountEncryptionMigrateRequestSchema.parse({ ...request, brokerSignerChange });
        }
        const linkedProviderIds = (profile.linkedProviders ?? []).map(provider => provider.id);
        let preparedAuthorization: Awaited<ReturnType<typeof prepareAccountEncryptionFirstKeyExternalAuth>> | undefined;
        const addPreparedProof = (candidate: AccountEncryptionMigrateRequest) =>
            preparedAuthorization && preparedAuthorization.kind !== 'oauth'
                ? { ...candidate, externalAuthProof: preparedAuthorization.externalAuthProof } : candidate;
        const bindRequest = async (candidate: AccountEncryptionMigrateRequest, resign = false) => {
            if (resign && candidate.toMode === 'e2ee' && preparedE2eeKey && candidate.keyProof) {
                const { v, publicKey, contentPublicKey, contentPublicKeySig } = candidate.keyProof;
                candidate = await signAccountEncryptionMigrateToE2eeRequest({
                    unsignedRequest: AccountEncryptionMigrateUnsignedRequestSchema.parse({
                        ...candidate, keyProof: { v, publicKey, contentPublicKey, contentPublicKeySig },
                    }),
                    accountId, keyProof: preparedE2eeKey.keyProof, recipientProof,
                });
                requireCurrentScope();
            }
            if (transitionPassword !== null && transitionSecret && nextMode === 'plain') {
                const passwordCredential = await prepareAccountEncryptionModePasswordCredential(homeRequest, {
                    fromMode: 'e2ee', toMode: 'plain', password: transitionPassword,
                    accountId,
                    expectedCredentialRevision: transitionCredentialRevision!,
                    normalizedNativeEmail: accountSecurity.nativeEmail,
                    secret: transitionSecret,
                    ...(recoveryLocator ? { recoveryLocator } : {}),
                    expectedAudience: transitionChallengeAudience!,
                    baseRequest: candidate,
                    scope: capturedRequest!,
                });
                requireCurrentScope();
                candidate = AccountEncryptionMigrateRequestSchema.parse({ ...candidate, passwordCredential });
            }
            // A retained-key Plain Account with a password proves the
            // current password for this exact request (L02-R22); the
            // keyless first-key journey below obtains the same proof.
            if (preparedE2eeKey?.requiresExternalAuthProof && reviewPreparedRequest) {
                preparedAuthorization = await prepareAccountEncryptionFirstKeyExternalAuth({
                    accountId, currentCredentials: credentials, proposedCredentials: preparedE2eeKey.credentials,
                    request: candidate, linkedProviderIds, nativeAuthKey, target, signal: params.signal,
                });
                requireCurrentScope();
            } else if (nativeAuthKey !== undefined && !preparedE2eeKey?.requiresExternalAuthProof) {
                const requestDigest = createAccountEncryptionMigrateRequestBindingDigestV1({
                    request: candidate, accountId, sourceMode: 'plain',
                });
                const externalAuthProof = await requestAccountEncryptionFirstKeyPasswordProof({
                    request: homeRequest,
                    token: credentials.token,
                    authKey: nativeAuthKey,
                    requestDigest,
                });
                requireCurrentScope();
                candidate = AccountEncryptionMigrateRequestSchema.parse({ ...candidate, externalAuthProof });
            }
            return candidate;
        };
        const baseRequest = request;
        request = await bindRequest(baseRequest, request.brokerSignerChange !== undefined);
        const fitsRequest = (candidate: AccountEncryptionMigrateRequest) =>
            readServerHttpRequestBodyUtf8ByteLengthV1(addPreparedProof(candidate)) <= SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1;
        let selectedFinishedRuns: Awaited<ReturnType<typeof selectAccountEncryptionMigrationFinishedRuns>> = [];
        const bindFinishedRuns = async () => {
            if (!finishedInventory) return;
            request = await bindRequest(
                withAccountEncryptionMigrationFinishedRuns(baseRequest, finishedInventory.total, selectedFinishedRuns),
                true,
            );
        };
        if (finishedInventory?.total) {
            const { total: totalFinishedRuns } = finishedInventory;
            const converter = createAccountEncryptionMigrationAutomationConverter({
                accountId, fromMode: currentness.mode, toMode: nextMode, sourceStorage, sourceCredentials: credentials,
                targetCredentials: preparedE2eeKey?.credentials ?? null, sourceContentKeyFingerprint: currentness.contentKeyFingerprint,
                targetWritePolicy, ...targetRecipient, stageFilm: stageWorkflowRunFilm, resolveSession: async sessionId => sessionModes.get(sessionId) ?? null,
            });
            async function* convertedFinishedRuns() {
                let page = finishedInventory;
                while (page) {
                    const { items, nextBeforeRunId, total } = page;
                    if (total !== totalFinishedRuns) throw new Error('Automation history inventory changed');
                    for (const row of items) {
                        requireCurrentScope();
                        params.signal?.throwIfAborted();
                        yield await converter.convertRun(row);
                    }
                    if (nextBeforeRunId === undefined) return;
                    const nextPage = await fetchAutomationsInventory(nextBeforeRunId);
                    if (!nextPage.finishedRuns) throw new Error('Automation history inventory is incomplete');
                    page = nextPage.finishedRuns;
                }
            }
            try {
                selectedFinishedRuns = await selectAccountEncryptionMigrationFinishedRuns({
                    request: addPreparedProof(request), total: totalFinishedRuns, finishedRuns: convertedFinishedRuns(),
                });
            } finally {
                converter.dispose();
            }
            if (selectedFinishedRuns.length > 0) await bindFinishedRuns();
            // The final proof binds the selected rows. If its actual bytes expand, trim the oldest rows.
            let requestFits = fitsRequest(request);
            while (!requestFits && selectedFinishedRuns.length > 0) {
                selectedFinishedRuns.pop();
                await bindFinishedRuns();
                requestFits = fitsRequest(request);
            }
            if (!requestFits) throw accountEncryptionMigrationTooLargeError();
        }
        if (reviewPreparedRequest) {
            if (!await reviewRunHistory({
                retained: (finishedInventory?.total ?? 0) - selectedFinishedRuns.length,
                reason: 'initial',
                ...(preparedAudience ? { audience: preparedAudience } : {}),
            })) {
                await cancelStagedArtifactUploads();
                return null;
            }
        }

        const captured = capturedRequest;
        const targetCustody = nextMode === 'plain' ? 'historical' : 'active';
        const committedOffAtMs = nextMode === 'plain' ? encryptionOffAtMs : undefined;
        // This device's own committed transition reclassifies its material:
        // retained keys keep reading encrypted history on a plain Account, and
        // a retained-key re-enable makes them active again. A failed write
        // leaves the downgrade lock, whose in-place action reclassifies.
        const persistCustody = async () => {
            await persistAccountE2eeMaterialCustody({
                credentials: completedLegacyCredentials ?? credentials,
                expectedCredentials: credentials,
                custody: targetCustody,
                ...(committedOffAtMs !== undefined ? { encryptionOffAtMs: committedOffAtMs } : {}),
                captured,
                persistCredentials: params.persistCredentials,
            });
        };
        const brokerWithdrawalScope = {
            accountId, serverId: target.serverId, endpointUrl: target.serverUrl, token: credentials.token,
        };
        const brokerWithdrawal = nextMode === 'e2ee' && preparedE2eeKey
            ? { ...brokerWithdrawalScope, targetCredentials: preparedE2eeKey.credentials }
            : sourceStorage.mode === 'e2ee'
                ? { ...brokerWithdrawalScope, source: { storage: sourceStorage, templates: automationsInventory.templates } }
                : undefined;
        const execute = async () =>
            nextMode === 'e2ee'
            && preparedE2eeKey!
                .requiresExternalAuthProof
                ? await (async () => {
                    firstKeyArtifactCustody = { accountId, request, target };
                    const externalAuth =
                        await startAccountEncryptionFirstKeyExternalAuth({
                            accountId, currentCredentials: credentials,
                            proposedCredentials: preparedE2eeKey!.credentials, request, linkedProviderIds,
                            returnTo: '/settings/account/security',
                            selectedFinishedRunCount: selectedFinishedRuns.length,
                            ...(sharedReadersAwaitingEncryption ? { sharedReadersAwaitingEncryption: true } : {}),
                            target, nativeAuthKey, preparedAuthorization, signal: params.signal,
                        });
                    if (
                        externalAuth.kind
                        === 'oauth'
                    ) {
                        requireCurrentScope();
                        await openAccountEncryptionFirstKeyExternalAuthUrl(
                            externalAuth.url,
                        );
                            return 'interaction_opened' as const;
                    }
                    const resumed =
                        await resumeAccountEncryptionFirstKeyExternalAuth({
                            provider: externalAuth.externalAuthProof.provider,
                            pending: externalAuth.externalAuthProof.pending,
                            currentCredentials: credentials,
                            persistCredentials: params.persistCredentials,
                            target,
                            scopeGuard: captured,
                        });
                    return resumed.migration;
                })()
                : await runAccountEncryptionModeMigration({
                    request,
                    migrate: async (migrationRequest) =>
                        await migrateAccountEncryptionMode(
                            credentials,
                            migrationRequest,
                            { ...(finishedInventory ? { retry: 'none' as const } : {}),
                                request: (path, init, options) => homeRequest(path, init, {
                                ...options, onIssued: () => { retainStagedArtifactUploads = true; },
                            }), target },
                        ),
                    settleCommitted: persistCustody,
                    brokerWithdrawal,
                    isCurrent: captured.isCurrent,
                    activateTargetMode: () => {
                        if (!capturedRequest?.isCurrent()) return;
                        const source = nextMode === 'e2ee' ? preparedE2eeKey!.credentials : credentials;
                        // Reads under the old custody would refuse the mode that was just committed.
                        const active = holdsAccountE2eeMaterial(source)
                            ? withAccountE2eeCustody(source, targetCustody, committedOffAtMs) : source;
                        sync.reconfigureAuthoringMemoryForAccountMode(active, nextMode);
                        sync.reconfigureSessionDraftRepositoryForAccountMode(active, nextMode);
                    },
                });

        let result: Awaited<ReturnType<typeof execute>>;
        for (;;) {
            try {
                result = await execute();
                break;
            } catch (error) {
                const retry = reduceAccountEncryptionMigrationFinishedRunsAfterDeadline(error, request, selectedFinishedRuns.length);
                if (!retry) throw error;
                retainStagedArtifactUploads = false;
                if (!await reviewRunHistory({ retained: retry.retained, reason: 'transaction_deadline' })) {
                    await cancelStagedArtifactUploads();
                    return null;
                }
                selectedFinishedRuns.length = retry.selectedCount;
                request = await bindRequest({ ...baseRequest, automations: retry.request.automations }, true);
            }
        }
        if (result === 'interaction_opened') return result;
        if (!result) return null;
        // Kept history may be trimmed to fit the signed request. Activated uploads are already gone.
        await Promise.allSettled(cancelStagedRunFiles());
        const signerOutcome = brokerSignerChange === 'formerKeyElsewhere' ? { status: brokerSignerChange } : result.brokerSignerChange;
        return { mode: result.mode, ...(sharedReadersAwaitingEncryption ? { sharedReadersAwaitingEncryption: true } : {}),
            ...(signerOutcome ? { brokerSignerChange: signerOutcome } : {}) };

    } catch (error) {
        retainStagedArtifactUploads = await shouldRetainAccountEncryptionMigrationArtifactUploads({
            error, migrationIssued: retainStagedArtifactUploads, firstKey: firstKeyArtifactCustody,
        });
        if (!retainStagedArtifactUploads) await cancelStagedArtifactUploads?.();
        if (error instanceof AccountScopedContentRootRequiredError) {
            throw new HappyError(t('settingsAccount.secretKeyMissing'), false, { code: error.code, cause: error });
        }
        if (error instanceof AccountEncryptionMachineKeyUnavailableError && capturedRequest?.isCurrent()) {
            const machines = storage.getState().machineListByServerId[capturedRequest.scope.serverId];
            const machine = machines?.find(row => row.id === error.machineId);
            const name = machine && readMachineName(machine) ? getMachineDisplayName(machine, machines ?? undefined) : error.machineId;
            throw new HappyError(t('settingsAccount.encryptionMachineKeyUnavailable', { name }), false, {
                code: error.code,
                cause: error,
            });
        }
        if (error instanceof AccountEncryptionMigrationItemReadError) {
            const { kind, title } = error.item;
            if (kind === 'privateTrigger') {
                throw new HappyError(t('settingsAccount.encryptionMigrationPrivateTrigger', { name: title ?? '' }), false, { cause: error });
            }
            const names = {
                automation: { singular: 'settingsAccount.encryptionMigrationItemKinds.automation', plural: 'settingsAccount.encryptionMigrationItemKinds.automationPlural' },
                artifact: { singular: 'settingsAccount.encryptionMigrationItemKinds.artifact', plural: 'artifacts.title' },
                prompt: { singular: 'artifacts.teamReferences.kinds.prompt', plural: 'promptLibrary.prompts' },
                workflow: { singular: 'artifacts.teamReferences.kinds.workflow', plural: 'settingsAccount.encryptionMigrationItemKinds.workflowPlural' },
                document: { singular: 'settingsAccount.encryptionMigrationItemKinds.document', plural: 'settingsAccount.encryptionMigrationItemKinds.documentPlural' },
                savedSecret: { singular: 'artifacts.teamReferences.kinds.savedSecret', plural: 'settingsAccount.encryptionMigrationItemKinds.savedSecretPlural' },
                connectedAccount: { singular: 'settingsAccount.encryptionMigrationItemKinds.connectedAccount', plural: 'settings.connectedAccounts' },
                discussion: { singular: 'session.participants.talk.discussion', plural: 'session.collaboration.discussion.title' },
                reviewComment: { plural: 'files.reviewComments.durable.headerTitle' },
                workflowRun: { plural: 'settingsNotifications.activitySurfaces.visibility.workflow' },
                task: { plural: 'sessionWork.show.tasks' },
                sessionFolder: { plural: 'settingsFeatures.expSessionsFolders' },
                sessionTag: { plural: 'settingsSession.sessionList.tagsTitle' },
                machinePreset: { plural: 'machinePresets.title' },
                machinePool: { plural: 'machinePools.title' },
                apiToken: { plural: 'settingsApiTokens.title' },
            } as const;
            const name = names[kind];
            const message = title && 'singular' in name
                ? t('settingsAccount.encryptionMigrationUnreadableItemWithTitle', { kind: t(name.singular), title })
                : t('settingsAccount.encryptionMigrationUnreadableItems', { kinds: t(name.plural) });
            throw new HappyError(message, false, { cause: error });
        }
        throw error;
    } finally {
        temporaryRecoverySecret?.fill(0);
        temporaryOriginalProofSecret?.fill(0);
        targetMaterial?.contentRoot?.fill(0);
        if (targetMaterial?.type === 'legacy') targetMaterial.secret.fill(0);
        if (targetMaterial?.type === 'dataKey') targetMaterial.machineKey.fill(0);
        capturedRequest?.dispose();
    }
}
