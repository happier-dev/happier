import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { EMAIL_CHANNEL_PLUGIN_ID, IMAP_SMTP_CONNECTED_ACCOUNT_ID } from '@happier-dev/channels-protocol/v1';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1, deriveSavedSecretOwnerKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    AccountPqEnrollmentMutationRequestV1Schema,
    AccountPqEnrollmentMutationResponseV1Schema,
    enrollAccountFromRecoverySecretV1,
    verifyAccountPqEnrollmentV1,
    type AccountPqEnrollmentV1,
} from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, AccountRecipientEnvelopeUnavailableReasonSchema } from '@happier-dev/protocol/account/encryptionMode';
import {
    PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
    PrivateLabelRecipientCensusRequestV1Schema,
    PrivateLabelRecipientCensusResponseV1Schema,
} from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { REQUEST_ORIGIN_HEADER, readRequestOrigin } from '@happier-dev/protocol/telemetryRequestOrigin';
import { readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import tweetnacl from 'tweetnacl';
import React from 'react';
import { act } from 'react-test-renderer';
import { buildApprovalRequestArtifactHeaderV1} from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { decodePlainArtifactStoredContent} from '@happier-dev/protocol/storage/artifactStoredContent';
import { makeOwnedSavedSecretIdV1, openSavedSecretResourceStoredContentV1, recognizesOwnedSavedSecretIdV1,
    sealSavedSecretResourceStoredContentV1, type SavedSecretResourceStoredContentV1, type SavedSecretResourceContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { formatSharedSavedSecretRefV1, parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { tryWriteServerEnabledBitInPlace} from '@happier-dev/protocol/features/serverEnabledBit';
import {
    StoredApprovalRequestSchema,
    ApprovalRequestV2Schema,
} from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1, ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { SharedSavedSecretCreateInputV1Schema, SharedSavedSecretPromoteInputV1Schema, SharedSavedSecretListOutputV1Schema,
    SharedSavedSecretUpdateInputV1Schema, SharedSavedSecretGrantsSetInputV1Schema, SharedSavedSecretDeleteInputV1Schema,
    SavedSecretResourceEnvelopeRepairInputV1Schema, SavedSecretResourceMaterialSelectionV1Schema, SHARED_SAVED_SECRET_ACTION_PATHS_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { AUTHORING_MEMORY_ROUTE_V1, AuthoringMemoryListResponseV1Schema } from '@happier-dev/protocol/account/authoringMemory';
import { SavedSecretResourceMaterialsResponseV1Schema, type SavedSecretResourceMaterialV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { PROFILE_ROWS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1, ProfileRecordV1Schema, sealProfileRecordContentV1, type ProfileRowV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, deriveAccountMachineKeyFromRecoverySecret, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encryptSecretStringV1, deriveSettingsSecretsKeyV1 } from '@happier-dev/protocol/crypto/settingsSecretStringsV1';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture, createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE,
    createPlainAccountEncryptionCurrentnessFixture, createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { invalidateAccountEncryptionModeCacheForChanges } from '@/sync/api/account/apiAccountEncryptionMode';
import { createOwnerRecipientCensusBoundary } from '@/dev/testkit/harness/ownerRecipientCensusBoundary';
import { decideApprovalAsInbox } from '@/dev/testkit/harness/approvalInbox';
import { createAccountTokenForTests, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { sealOwnerSavedSecretResourceEnvelope } from '@/sync/encryption/savedSecretOwnerEnvelope';
import { storage } from '@/sync/domains/state/storage';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { sealLegacySessionDataKeyEnvelopeFixtureV1 as encryptDataKeyForRecipientV0 } from '@happier-dev/protocol/testing/legacySessionDataKeyEnvelopeFixture';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { resetTeamActionClientForTests, runTeamAction, TeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import {
    copyUsedSavedSecretResourcesToTeam,
    createSavedSecretResource,
    createSavedSecretResourcesWithConnectedAccountCredentialInContext,
    updateSavedSecretResource,
    updateSavedSecretResourceInContext,
    deleteSavedSecretResource,
    setSavedSecretResourceGrants,
    repairCustodiedSavedSecretResourceEnvelopesBestEffort,
    captureSavedSecretReferenceStateInContext,
    projectSavedSecretResourceUpdateFailure,
} from './savedSecretResourceOperations';
import { withProfileAccount } from '@/sync/api/account/apiProfileCatalog';
import { BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { prepareInstalledBrokerEntry } from '@/sync/ops/actions/actionAccountAutomationArming';
import { plainInstalledBrokerSignerKey } from '@/sync/ops/actions/plainInstalledBrokerSigner';
import { scheduleCreatedAccountPqEnrollment } from '@/auth/flows/scheduleCreatedAccountPqEnrollment';
import { removeDeviceLocalStorageString } from '@/auth/storage/deviceLocalStorage';
import * as appConfig from '@/sync/runtime/appConfig';
import { createUiPersonalSavedSecretActionExecute } from './personalSavedSecretActionHost';
import { createHomeDomainActionExecutorForScope } from '@/sync/api/home/homeDomainActions';
import { sealPromptLibraryContentV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { RegistrySourcesRecordV1Schema } from '@happier-dev/protocol/registries';
import { prepareConnectedAccountCatalogMutationInContext, readConnectedAccountCatalogInContext } from '@/sync/api/account/apiConnectedAccountCatalog';
import { ConnectedAccountCatalogRowMutationV1Schema, type ConnectedAccountCatalogRecordV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { renderHook, renderScreen, standardCleanup, createDeferred, waitForTestEvent, flushHookEffects } from '@/dev/testkit';
import { useSavedSecretCatalog } from '@/components/secrets/useSavedSecretCatalog';
import { QualifiedAccountDetail } from '@/components/settings/connectedServices/account/QualifiedAccountDetail';
import { AccountSettingsV2UpdateRequestSchema, AccountSettingsV2HistoryListResponseSchema,
    AccountSettingsV2HistoryDetailResponseSchema, AccountSettingsV2HistoryMutationRequestSchema,
    AccountSettingsV2HistoryMutationResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { readSavedSecretTransferSourceV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { observeSavedSecretCatalog, refreshSavedSecretCatalog } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { applySavedSecretCatalogPage, getSavedSecretCatalogSnapshot, resolveSavedSecretReference } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { getMcpServerCatalogSnapshot } from '@/sync/store/settings/mcpServerCatalogSnapshot';
import { readMcpServerCatalog, writeMcpServerCatalog } from '@/sync/api/account/apiMcpServerCatalog';
import { readSavedSecretReferenceInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { REMOTE_HOST_ROWS_ROUTE_V1, RemoteHostCatalogRecordV1Schema, RemoteHostCatalogRowMutationV1Schema,
    openRemoteHostCatalogContentV1, sealRemoteHostCatalogContentV1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import type { KvItem } from '@/sync/api/account/apiKv';
import { buildItemSharesKvKeyV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { openItemShareRecord } from '@/sync/ops/teams/shareRecordTransport';
import { resetSavedSecretCatalogEngineForTests } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { McpServerCatalogV1Schema, sealMcpServerCatalogContentV1, McpServerCatalogRowMutationV1Schema,
    remapMcpServerCatalogSavedSecretReferencesV1, MCP_SERVER_CATALOG_ROWS_ROUTE_V1, listMcpServerCatalogSavedSecretRefsV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import type { SavedSecretCatalogRevisionsV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { SavedSecretCreateEditor } from '@/components/secrets/SavedSecretCreateEditor';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { settingsParse } from '@/sync/domains/settings/settings';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { VoiceProviderContributionSchema } from '@happier-dev/protocol/plugins/contributions/voice';
import { applySavedSecretCatalogVoiceCredentialSourceMutationV1, type SavedSecretReferenceCatalogsV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { createAccountVoiceCredentialReplacementMutation, mutateScopedAccountVoiceCredentialSource } from '@/voice/credentials/accountVoiceCredential';
import { normalizeVoiceSettingsServerDelta } from '@/sync/domains/settings/voiceSettingsPersistence';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { clearActiveUnsavedChangesGuard } from '@/utils/navigation/runGuardedNavigation';
import { captureActiveServerAccountScopeCurrentness, getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { NOTIFICATION_CHANNELS_ROUTE_V1, NotificationChannelCatalogRecordV1Schema,
    NotificationChannelCatalogMutationV1Schema, openNotificationChannelCatalogContentV1,
    sealNotificationChannelCatalogContentV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { openAccountSettingsStoredContent } from '@/sync/domains/settings/accountSettingsNormalization';
import { scopedPluginAccountSecretSettingsAdapter, eraseCurrentAccountPluginSecretBindings, executePluginSettingsAdministrationStorageAction, resolveScopedPluginSettingsServerIdentity } from '@/sync/domains/plugins/settings/scopedPluginSettingsRuntime';
import { projectAccountDeclaredPluginSettingsGroups } from '@/sync/domains/plugins/settings/accountDeclaredPluginSettings';
import { executeAccountPluginDataEraseAction } from '@/sync/domains/plugins/settings/accountPluginDataEraseAction';
import { PLUGIN_ACCOUNT_DATA_ERASE_HTTP_PATH_V1, PluginAccountDataEraseActionInputV1Schema } from '@happier-dev/protocol/plugins/data/accountEraseV1';
import { PluginSettingsContributionV2Schema } from '@happier-dev/protocol/plugins/contributions/settings';
import { resolveAccountSettingsPluginSecretBinding } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { QualifiedConnectedAccountCredentialMutationV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';

function PrivateSavedSecretCreateHarness(props: Readonly<{ scope: ServerAccountScope; onCreated: (ref: string) => void }>) {
    const catalog = useSavedSecretCatalog({ scope: props.scope });
    const approval = useActionApprovalContinuation({
        scopeKey: `${props.scope.serverId}:${props.scope.accountId}`,
        serverId: props.scope.serverId,
        onExecuted: () => { void catalog.reload(); },
    });
    return React.createElement(SavedSecretCreateEditor, {
        scope: props.scope,
        sharedAvailable: false,
        onCreatePersonal: catalog.personalMutations.create,
        approvalPending: approval.approvalPending,
        approvalId: approval.approvalId,
        requestApproval: approval.requestApproval,
        onOpenApproval: () => {},
        onCancel: () => {},
        onCreated: props.onCreated,
    });
}

vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Unexpected streaming Markdown in account detail'); },
}));
// Expo's native UUID adapter is absent in the host runner; use the real OS randomness boundary.
vi.mock('expo-crypto', async importOriginal => ({ ...await importOriginal<typeof import('expo-crypto')>(),
    randomUUID: (await import('node:crypto')).randomUUID }));
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installApprovalCommonModuleMocks({
    reactNavigation: async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock(),
});
let vaultSocket: Parameters<typeof configureConnectedServerSocketBoundary>[0] | undefined;
let vaultRpc: ((event: string, raw: unknown) => Promise<unknown>) | undefined;
function configureVaultRpc(socket: Parameters<typeof configureConnectedServerSocketBoundary>[0]) {
    if (!vaultRpc) return;
    configureConnectedServerSocketBoundary(socket);
    vi.spyOn(socket, 'timeout').mockReturnValue(socket);
    vi.spyOn(socket, 'emitWithAck').mockImplementation(vaultRpc);
}
installDisconnectedServerSocketBoundary(socket => { vaultSocket = socket; configureVaultRpc(socket); });
beforeAll(async () => {
    await loadSyncSingletonForTests();
    // Load the real review before measuring how the editor responds to approval.
    await import('@/components/approvals/ActionConfirmationReview');
});
beforeEach(() => { vaultRpc = undefined; resetSavedSecretCatalogEngineForTests(); resetSavedSecretCatalogSnapshotsForTests(); resetServerFeaturesClientForTests(); });
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
afterEach(async () => { await standardCleanup(); clearActiveUnsavedChangesGuard(); await connection?.dispose(); connection = null; resetTeamActionClientForTests(); });
let accountFixtureSequence = 0;

/** Only HTTP, credentials and Socket transport are substituted; Account/Action/Settings/crypto owners stay real. */
// Since 87d625db617 the person's own UI press on an Ask row confirms in place (docs/actions.md);
// the approval Artifact path belongs to another caller, here an Account automation agent.
const agentCaller = { surface: 'agent', authority: 'account_automation' } as const;
const agentMutation: typeof runTeamAction = mutation => runTeamAction({ ...mutation, actionContext: { ...agentCaller } });

/** A recovered Account whose device holds the current recovery secret and no predecessor key. */
function createRotatedAccountFixture(accountId: string) {
    const predecessorSecret = new Uint8Array(32).fill(54);
    const secret = new Uint8Array(32).fill(55);
    const locator = tweetnacl.sign.keyPair.fromSeed(predecessorSecret).publicKey;
    const contentRoot = deriveAccountContentRootV2(secret);
    return {
        predecessorSecret,
        secret,
        material: { type: 'contentRoot' as const, contentRoot },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 2 }),
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }),
            secret: encodeBase64(secret, 'base64url'), recoveryLocator: encodeBase64(locator, 'base64url') },
    };
}

async function openPluginSecretPlainHome(accountId: string, guardRevision: number) {
    const { createLightSqliteHarness } = await import('../../../../../server/sources/testkit/lightSqliteHarness');
    const { db } = await import('../../../../../server/sources/storage/db');
    const { inTx } = await import('../../../../../server/sources/storage/inTx');
    const { createSavedSecretResourceInTx, deleteSavedSecretResourceInTx } =
        await import('../../../../../server/sources/app/account/savedSecrets/savedSecretResourceService');
    const { decodeSavedSecretResourceEnvelopes } =
        await import('../../../../../server/sources/app/api/routes/account/registerSavedSecretResourceRoutes');
    const { mutateMcpServerCatalogRowInTx, readMcpServerCatalogRowInTx } =
        await import('../../../../../server/sources/app/account/mcp/serverRows');
    const { PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY } = await import('../../../../../server/sources/app/kv/accountScopedKv');
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'plugin-mcp-secret-', initAuth: false, initEncrypt: true });
    const setSettings = (settingsVersion: number, raw: Record<string, unknown>) => db.account.update({
        where: { id: accountId }, data: { settingsVersion, settings: JSON.stringify({ t: 'plain', v: raw }) },
    });
    try {
        await db.account.create({ data: { id: accountId, encryptionMode: 'plain' } });
        await db.userKVStore.create({ data: { accountId, key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, version: guardRevision, value: null } });
        return {
            close: () => harness.close(),
            async create(input: ReturnType<typeof SharedSavedSecretCreateInputV1Schema.parse>) {
                const keyEnvelopes = decodeSavedSecretResourceEnvelopes(input.keyEnvelopes);
                if (!keyEnvelopes) throw new Error('Invalid saved Secret recipient envelopes in the request');
                const result = await inTx(tx => createSavedSecretResourceInTx(tx, { ...input, accountId, keyEnvelopes }));
                expect(result).toEqual({ ok: true, value: { resourceId: input.resourceId, revision: 1 } });
            },
            async writeMcp(mutation: ReturnType<typeof McpServerCatalogRowMutationV1Schema.parse>, version: number, raw: Record<string, unknown>) {
                await setSettings(version, raw);
                expect(await inTx(tx => mutateMcpServerCatalogRowInTx(tx, { accountId, mutation }))).toMatchObject({ status: 'updated' });
                return inTx(tx => readMcpServerCatalogRowInTx(tx, { accountId }));
            },
            async remove(input: ReturnType<typeof SharedSavedSecretDeleteInputV1Schema.parse>, version: number, raw: Record<string, unknown>) {
                await setSettings(version, raw);
                return inTx(tx => deleteSavedSecretResourceInTx(tx, { ...input, accountId }));
            },
            async readReferenceGuard() {
                const guard = await db.userKVStore.findFirstOrThrow({ where: { accountId, key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY } });
                return guard.version;
            },
        };
    } catch (error) {
        await harness.close();
        throw error;
    }
}

function createFreshSavedSecretHome(setup: 'enroll' | 'refuse' | 'overlap' = 'enroll') {
    const resumeEnrollment = createDeferred<void>();
    const resumeReplacement = setup === 'overlap' ? createDeferred<void>() : undefined;
    const rosterReads: ('pending' | 'enrolled')[] = [];
    let prepareRequests = 0;
    let enrollment: AccountPqEnrollmentV1 | undefined;
    onTestFinished(() => {
        resumeEnrollment.resolve();
        resumeReplacement?.resolve();
    });
    return {
        rosterReads,
        get prepareRequests() { return prepareRequests; },
        releaseEnrollment: () => resumeEnrollment.resolve(),
        releaseReplacement: () => resumeReplacement?.resolve(),
        async mutateEnrollment(init: RequestInit, homeId: string, accountId: string, recoverySecret: Uint8Array) {
            const request = AccountPqEnrollmentMutationRequestV1Schema.parse(JSON.parse(String(init.body)));
            const identity = { homeId, accountId, ed25519Pk: encodeBase64(tweetnacl.sign.keyPair.fromSeed(recoverySecret).publicKey, 'base64url') };
            const facts = { ...identity, predecessorInstallations: [] };
            if (request.operation === 'prepare_pq_enrollment') {
                prepareRequests += 1;
                const original = prepareRequests === 1;
                await (!original && resumeReplacement ? resumeReplacement : resumeEnrollment).promise;
                if (setup === 'refuse' || (setup === 'overlap' && original)) {
                    return Response.json({ error: 'account_pq_enrollment_conflict' }, { status: 409 });
                }
                return Response.json(AccountPqEnrollmentMutationResponseV1Schema.parse({ status: 'ready', ...facts }));
            }
            if (request.operation !== 'enroll_pq') throw new Error(`Unexpected enrollment: ${request.operation}`);
            const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = request;
            const candidate: AccountPqEnrollmentV1 = {
                binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature,
            };
            if (!await verifyAccountPqEnrollmentV1(candidate, identity)) {
                return Response.json({ error: 'account_pq_enrollment_conflict' }, { status: 409 });
            }
            enrollment = candidate;
            return Response.json(AccountPqEnrollmentMutationResponseV1Schema.parse({ status: 'enrolled', enrollment }));
        },
        recipientFields(recoverySecret: Uint8Array) {
            if (!enrollment) return {
                readiness: { status: 'unavailable' as const, reason: 'encryption_setup_required' as const },
            };
            const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(recoverySecret)).publicKey;
            return {
                readiness: { status: 'available' as const, contentPublicKey: encodeBase64(contentPublicKey, 'base64'),
                    contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(contentPublicKey) },
                signedXWingRecipient: enrollment,
                recipientEd25519Pk: enrollment.binding.ed25519Pk,
            };
        },
        readRoster(init: RequestInit, accountId: string, recoverySecret: Uint8Array) {
            const request = PrivateLabelRecipientCensusRequestV1Schema.parse(JSON.parse(String(init.body)));
            expect(request.owner).toEqual({ kind: 'account', accountId });
            rosterReads.push(enrollment ? 'enrolled' : 'pending');
            return Response.json(PrivateLabelRecipientCensusResponseV1Schema.parse({
                contentEncryptionMode: 'e2ee',
                recipients: [{
                    account: { kind: 'account', accountId, firstName: null, lastName: null, username: null, avatarUrl: null },
                    envelopeStatus: 'missing',
                    ...this.recipientFields(recoverySecret),
                }],
            }));
        },
    };
}

async function openAccount(mode: 'plain' | 'e2ee' = 'plain', options: { rotated?: Awaited<ReturnType<typeof createRotatedAccountFixture>>; ask?: boolean; askAgentUpdate?: boolean; teams?: boolean; home?: string;
    raw?: Record<string, unknown>; captureSourceTrace?: boolean; historySnapshot?: Record<string, unknown>; encryptedVaultMachine?: boolean; callerSessionId?: string;
    observeRequest?: (path: string, init?: RequestInit) => void; freshHome?: ReturnType<typeof createFreshSavedSecretHome>; accountId?: string } = {}) {
    // Each fixture replaces its HTTP database with version 7. Do not rewind
    // one physical Home under evidence retained by the real history owner.
    const home = options.home ?? `_fixture_${++accountFixtureSequence}`;
    const accountId = options.accountId ?? 'secret-owner';
    const homeId = `srv_secret_operations_${mode}${home}`;
    const rotatedHistory = options.rotated ? await createRotatedRecoveryAccountFixture({
        homeId, accountId, previousSecret: options.rotated.predecessorSecret, currentSecret: options.rotated.secret,
    }) : undefined;
    const recoverySecret = options.rotated?.secret ?? new Uint8Array(32).fill(24);
    const credentials = options.rotated ? options.rotated.credentials : mode === 'plain'
        ? { token: createAccountTokenForTests(accountId, { currentAccount: true }) }
        : { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(new Uint8Array(32).fill(24), 'base64url') };
    let persistedMode = mode;
    // Server fixture material remains available when the client deliberately has token-only credentials.
    let serverCredentials = { token: credentials.token, secret: encodeBase64(new Uint8Array(32).fill(24), 'base64url') };
    const actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1, defaultsMigration: ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1, ...(options.ask || options.askAgentUpdate ? { actions: {
        'secrets.create': { approvalRequiredSurfaces: ['ui', 'agent'] },
        'secrets.update': { approvalRequiredSurfaces: ['ui', 'agent'] },
        'secrets.delete': { approvalRequiredSurfaces: ['ui', 'agent'] },
        'secrets.link': { approvalRequiredSurfaces: ['ui', 'agent'] },
        'secrets.export': { approvalRequiredSurfaces: ['ui', 'agent'] },
        'secrets.shared.create': { approvalRequiredSurfaces: ['ui', 'agent'] },
        'secrets.shared.promote': { approvalRequiredSurfaces: ['ui', 'agent'] },
        'secrets.shared.update': { approvalRequiredSurfaces: options.askAgentUpdate ? ['agent'] : ['ui', 'agent'] },
        'secrets.shared.delete': { approvalRequiredSurfaces: ['ui', 'agent'] },
        'secrets.shared.grants.set': { approvalRequiredSurfaces: ['ui', 'agent'] },
    } } : { approvalWaivedSurfaces: {
        'secrets.delete': ['ui'],
        'secrets.shared.create': ['ui'], 'secrets.shared.promote': ['ui'], 'secrets.shared.update': ['ui'],
        'secrets.shared.delete': ['ui'], 'secrets.shared.grants.set': ['ui'],
        'secrets.shared.repair': ['ui', 'agent'],
    } }) });
    let raw: Record<string, unknown> = { ...options.raw, actionsSettingsV1 };
    let settingsVersion = options.freshHome ? 0 : 7;
    let referenceGuardRevision = 3;
    let profileReadStatus = 200;
    const resources = new Map<string, SavedSecretResourceMaterialV1>();
    const rows: ProfileRowV1[] = [];
    const catalogRows = new Map<string, unknown>();
    const writes: { path: string; body: unknown }[] = [];
    const settingsWriteStacks: string[] = [];
    const sourceReads: { version: number;
        chatSource: NonNullable<ReturnType<typeof readSavedSecretTransferSourceV1>['legacyChatCredential']>['source'] | undefined;
        voiceSources: readonly NonNullable<ReturnType<typeof readSavedSecretTransferSourceV1>['legacyVoiceCredentials']>[number]['source'][];
        voicePresent: boolean }[] = [];
    const kvRows = new Map<string, KvItem>();
    const kv = createAccountKvHttpFixture({ rows: kvRows });
    const censusReads: string[] = [];
    const owedCensusReads: string[] = [];
    const catalogReadPaths: string[] = [];
    const materialReadPaths: string[] = [];
    const metadataReadPaths: string[] = [];
    const historyReadPaths: string[] = [];
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: mode });
    let materialReadStatus = 200;
    let materialReadError = 'temporarily_unavailable';
    let beforeMaterialRead: (() => void | Promise<void>) | undefined;
    let beforeMetadataRead: (() => void | Promise<void>) | undefined;
    let metadataReadStatus = 200;
    let observeTrustRead: ((path: string) => void) | undefined;
    let encryptionReadResponse: ((path: string, search: string) => Response | undefined) | undefined;
    let beforeCatalogRead: ((path: string) => void | Promise<void>) | undefined;
    let beforeProfileRead: (() => void) | undefined;
    let beforeHistoryRead: (() => void | Promise<void>) | undefined;
    let historyContent = options.historySnapshot ? AccountSettingsV2HistoryDetailResponseSchema.parse({ version: 4,
        createdAt: '2026-01-01T00:00:00.000Z', content: { t: 'plain', v: options.historySnapshot } }).content : null;
    const mutationPaths = new Set<string>([...Object.values(SHARED_SAVED_SECRET_ACTION_PATHS_V1),
        '/v1/account/saved-secrets/resources/envelopes/repair', PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, PLUGIN_ACCOUNT_DATA_ERASE_HTTP_PATH_V1]);
    const features = createRootLayoutFeaturesResponse();
    expect(tryWriteServerEnabledBitInPlace(features, 'teams', options.teams ?? true)).toBe(true);
    expect(tryWriteServerEnabledBitInPlace(features, 'teams.credentialResources', true)).toBe(true);
    let effect: ((path: string, body: unknown) => Promise<Response> | Response) | undefined;
    let credentialRequest: ((url: URL, method: string) => Response) | undefined;
    const ownerRecipientCensus = createOwnerRecipientCensusBoundary({ homeId, accountId, recoverySecret });
    const sourceContent = () => {
        if (settingsVersion === 0) return null;
        if (persistedMode === 'plain') return { t: 'plain', v: raw };
        if (options.rotated) return { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: options.rotated.writePolicy,
            kind: 'account_settings', material: options.rotated.material, payload: raw, randomBytes: tweetnacl.randomBytes }) };
        const material = resolveAccountScopedCryptoMaterialFromCredentials(serverCredentials);
        if (!material) throw new Error('Expected genuine E2EE Settings material');
        return { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings', material, payload: raw, randomBytes: tweetnacl.randomBytes }) };
    };
    connection = await restoreServerAccountForTest({ serverUrl: `https://saved-secret-operations-${mode}${home}.test`,
        serverIdentityId: homeId, accountId, credentials,
        request: createSessionReadBatchFetchBoundary(async (rawUrl, init) => {
            const url = new URL(String(rawUrl));
            const path = url.pathname;
            options.observeRequest?.(path, init);
            const kvResponse = await kv.handleFetch(rawUrl, init);
            if (kvResponse) return kvResponse;
            // 19c58f5caedc: Session callers acquire their real source through the read-batch boundary.
            if (options.callerSessionId && path === `/v2/sessions/${options.callerSessionId}`) {
                return Response.json(createPlainSessionByIdResponseFixture(createSessionFixture({ id: options.callerSessionId })));
            }
            if (path === '/v4/connect/qualified/credential' && credentialRequest) {
                return credentialRequest(url, init?.method ?? 'GET');
            }
            if (path === '/v1/machines/read-batch') {
                const machine = createMachineFixture({ id: 'vault-machine', activeAt: Date.now() });
                const row = createPlainMachineRowFixture({ id: machine.id, accountId, machine });
                if (options.encryptedVaultMachine) {
                    const encryption = getSyncSingleton().encryption;
                    if (!encryption) throw new Error('Expected Account encryption');
                    await encryption.initializeMachines(new Map([[machine.id, null]]));
                    const cipher = encryption.getMachineEncryption(machine.id);
                    if (!cipher) throw new Error('Expected encrypted Machine');
                    const metadata = await cipher.encryptMetadata(machine.metadata!);
                    const daemonState = machine.daemonState ? await cipher.encryptDaemonState(machine.daemonState) : null;
                    return createMachineReadBatchResponseFixture(init?.body, id => id === machine.id ? {
                        ...row, dataEncryptionKey: null, metadata, daemonState,
                        access: { ...row.access!, resourceMode: 'e2ee' },
                    } : null);
                }
                return createMachineReadBatchResponseFixture(init?.body, id => id === machine.id ? row : null);
            }
            if (rotatedHistory && path === ACCOUNT_RECOVERY_HISTORY_PATH_V1 && init?.method === 'POST') {
                return Response.json(rotatedHistory.historyResponse);
            }
            if (path === '/v1/account/encryption' || path === '/v1/account/encryption/currentness') {
                observeTrustRead?.(path);
                const response = encryptionReadResponse?.(path, url.search);
                if (response) return response;
            }
            if (path === '/health') return Response.json({});
            if (path === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ id: accountId }));
            if (path === AUTHORING_MEMORY_ROUTE_V1) return Response.json(AuthoringMemoryListResponseV1Schema.parse({ rows: [] }));
            if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list` && init?.method === 'POST') {
                return Response.json({ status: 'listed', rows: [], coverage: 'complete' });
            }
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
            // 2b368c6a4a16 moved Action check selection onto its indexed Account projection.
            if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return Response.json(ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }));
            if (path === '/v1/account/encryption') {
                if (options.freshHome && init?.method === 'PATCH') {
                    return options.freshHome.mutateEnrollment(init, homeId, accountId, recoverySecret);
                }
                return Response.json({ mode: persistedMode, updatedAt: 1 });
            }
            if (path === '/v1/machines/presets/list' && init?.method === 'POST') {
                return Response.json({ kind: 'listed', presets: [] });
            }
            if (path === '/v1/machines/managed/actions/list' && init?.method === 'POST') {
                return Response.json({ machines: [] });
            }
            if (path === '/v1/account/encryption/currentness') {
                if (persistedMode === 'plain') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion }));
                if (rotatedHistory) return Response.json({ ...rotatedHistory.currentness, settingsVersion,
                    recipientEnvelopeReadiness: { status: 'available' }, accountScopedWriteV2At: 2 });
                const material = resolveAccountScopedCryptoMaterialFromCredentials(serverCredentials);
                if (!material) throw new Error('Expected genuine E2EE credential material');
                const fingerprint = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint;
                const { readiness, ...proof } = options.freshHome?.recipientFields(recoverySecret) ?? { readiness: undefined };
                return Response.json({ mode: persistedMode, version: 1, settingsVersion, signingKeyFingerprint: null,
                    contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(fingerprint),
                    updatedAt: 1, recipientEnvelopeReadiness: readiness?.status === 'unavailable' ? readiness : { status: 'available' }, ...proof });
            }
            if (path === '/v2/account/settings' && init?.method === 'POST') {
                const input = AccountSettingsV2UpdateRequestSchema.parse(JSON.parse(String(init.body)));
                writes.push({ path, body: input });
                if (options.captureSourceTrace) settingsWriteStacks.push(new Error('Account Settings HTTP write').stack ?? '');
                if (input.expectedVersion !== settingsVersion) return Response.json({ success: false,
                    error: 'version-mismatch', currentVersion: settingsVersion, currentContent: sourceContent() });
                const opened = input.content === null ? { raw: {} } : openAccountSettingsStoredContent({ content: input.content,
                    encryption: getSyncSingleton().encryption, expectedMode: persistedMode });
                if (opened.raw === null) throw new Error('Fixture Settings mutation must open in the persisted Account mode');
                raw = opened.raw;
                settingsVersion += 1;
                return Response.json({ success: true, version: settingsVersion });
            }
            if (path === '/v2/account/settings') {
                if (options.captureSourceTrace) sourceReads.push({ version: settingsVersion,
                    chatSource: readSavedSecretTransferSourceV1(raw).legacyChatCredential?.source,
                    voiceSources: (readSavedSecretTransferSourceV1(raw).legacyVoiceCredentials ?? []).map(credential => credential.source),
                    voicePresent: raw.voice !== undefined });
                return Response.json({ content: sourceContent(), version: settingsVersion });
            }
            if (path === PROFILE_ROWS_ROUTE_V1) beforeProfileRead?.();
            if (path === PROFILE_ROWS_ROUTE_V1 && profileReadStatus !== 200) return Response.json({ error: 'temporarily_unavailable' }, { status: profileReadStatus });
            if (path === PROFILE_ROWS_ROUTE_V1) return Response.json({ status: 'listed', rows, nextCursor: null,
                complete: true, referenceGuardRevision, transferControl: { status: 'absent' }, diagnostics: [] });
            if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: referenceGuardRevision });
            if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json({ status: 'absent' });
            if (path === REMOTE_HOST_ROWS_ROUTE_V1) return Response.json(catalogRows.get(path) ?? { status: 'absent' });
            if (['/v1/account/entity-rows/mcp', '/v1/account/entity-rows/acp',
                '/v1/account/entity-rows/provider-connections', '/v1/account/entity-rows/connected-accounts/configurations',
                '/v1/account/entity-rows/connected-accounts/purposes', '/v1/account/entity-rows/prompt-library/registry-sources', NOTIFICATION_CHANNELS_ROUTE_V1].includes(path)) {
                if (init?.method === 'POST' && effect) {
                    const body: unknown = JSON.parse(String(init.body));
                    writes.push({ path, body });
                    return effect(path, body);
                }
                catalogReadPaths.push(path);
                await beforeCatalogRead?.(path);
                return Response.json(catalogRows.get(path) ?? { status: 'absent' });
            }
            const artifactResponse = artifacts.handle(new URL(String(rawUrl)).pathname + new URL(String(rawUrl)).search, init);
            if (artifactResponse) return await artifactResponse;
            // Profile revision admission consumes the value-free catalog, independently of material acquisition.
            if (path === '/v1/account/saved-secrets/resources' && (init?.method ?? 'GET') === 'GET') {
                metadataReadPaths.push(path);
                await beforeMetadataRead?.();
                if (metadataReadStatus !== 200) return Response.json({ error: 'temporarily_unavailable' }, { status: metadataReadStatus });
                return Response.json(SharedSavedSecretListOutputV1Schema.parse({
                    resources: [...resources.values()].map(resource => resource.entry),
                }));
            }
            if (path === '/v1/account/saved-secrets/resources/materials') {
                const url = new URL(String(rawUrl));
                materialReadPaths.push(url.pathname + url.search);
                const query = Object.fromEntries(url.searchParams);
                const resourceIds = url.searchParams.getAll('resourceIds');
                const selection = SavedSecretResourceMaterialSelectionV1Schema.safeParse({
                    ...query, ...(resourceIds.length ? { resourceIds } : {}),
                });
                if (!selection.success) return Response.json({ error: 'invalid_resource' }, { status: 400 });
                const { resourceId } = selection.data;
                const response = materialReadStatus === 200
                    ? Response.json({ resources: [...resources.values()].filter(row => !resourceId || 'resourceId' in row && row.resourceId === resourceId) })
                    : Response.json({ error: materialReadError }, { status: materialReadStatus });
                // HTTP can deliver a snapshot captured before a concurrent write commits.
                await beforeMaterialRead?.();
                return response;
            }
            if (path === '/v1/account/saved-secrets/resources/envelope-census' && effect) {
                censusReads.push(String(rawUrl));
                return effect(path, undefined);
            }
            if (path === '/v1/account/saved-secrets/resources/envelope-census/owed' && effect) {
                owedCensusReads.push(String(rawUrl));
                return effect(path, undefined);
            }
            if (path === '/v2/account/settings/history') {
                historyReadPaths.push(path);
                await beforeHistoryRead?.();
                return Response.json(AccountSettingsV2HistoryListResponseSchema.parse({ snapshots: historyContent ? [{ version: 4,
                    createdAt: '2026-01-01T00:00:00.000Z', contentKind: historyContent.t,
                    byteLength: JSON.stringify(historyContent).length }] : [] }));
            }
            if (path === '/v2/account/settings/history/4') {
                historyReadPaths.push(path);
                return Response.json(AccountSettingsV2HistoryDetailResponseSchema.parse({
                version: 4, createdAt: '2026-01-01T00:00:00.000Z', content: historyContent,
                }));
            }
            if (path === '/v2/account/settings/history/4/mutate' && init?.method === 'POST') {
                const mutation = AccountSettingsV2HistoryMutationRequestSchema.parse(JSON.parse(String(init.body)));
                writes.push({ path, body: mutation });
                if (mutation.expectedSettingsVersion !== settingsVersion
                    || JSON.stringify(mutation.expectedContent) !== JSON.stringify(historyContent))
                    return Response.json(AccountSettingsV2HistoryMutationResponseSchema.parse({ status: 'conflict' }));
                if (mutation.operation.kind !== 'normalize') throw new Error('This fixture admits only canonical history normalization');
                historyContent = mutation.operation.content;
                return Response.json(AccountSettingsV2HistoryMutationResponseSchema.parse({ status: 'applied' }));
            }
            if (path === '/v1/account/saved-secrets/resources/activity/read' && init?.method === 'POST' && effect) {
                return effect(path, JSON.parse(String(init.body)));
            }
            // The recipient census carries its seal capability in the query.
            const mutationPath = path + url.search;
            if (mutationPath === PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH && init?.method === 'POST' && persistedMode === 'e2ee') {
                return options.freshHome?.readRoster(init, accountId, recoverySecret) ?? ownerRecipientCensus(init);
            }
            if (init?.method === 'POST' && mutationPaths.has(mutationPath)) {
                const body: unknown = JSON.parse(String(init.body));
                writes.push({ path: mutationPath, body });
                if (effect) return effect(mutationPath, body);
            }
            return Response.json({ error: 'not_found' }, { status: 404 });
        }) });
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(connection.home.id), accountId };
    await waitForHomeGovernance(() => {
        expect(getActiveServerAccountScope()).toEqual(scope);
        expect(storage.getState().settingsScope).toEqual(scope);
        if (!options.freshHome) expect(storage.getState().settings.actionsSettingsV1).toEqual(actionsSettingsV1);
    });
    function materialRow(resourceId: string, resourceMode: 'plain' | 'e2ee', storedContent: SavedSecretResourceStoredContentV1,
        revision = 3, key?: Uint8Array, relationship: 'owner' | 'recipient' = 'owner',
        wireMetadata?: Readonly<{
            name: string | null;
            kind: ReturnType<typeof SharedSavedSecretCreateInputV1Schema.parse>['kind'];
            recipientEnvelope: Extract<SavedSecretResourceMaterialV1, { resourceId: string }>['recipientEnvelope'];
        }>) {
        const encryption = getSyncSingleton().encryption;
        const content = resourceMode === 'plain'
            ? openSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', storedContent })
            : key ? openSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', storedContent, resourceDataKey: key }) : null;
        const row = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{ resourceId, encryptionMode: resourceMode, storedContent,
            recipientEnvelope: wireMetadata ? wireMetadata.recipientEnvelope : key && encryption ? { encryptedDataKey: encryptDataKeyForRecipientV0(key, encodeBase64(encryption.contentDataKey, 'base64')),
                recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryption.contentDataKey) } : null,
            entry: { ref: `happier:shared-secret:v1:${resourceId}`, source: 'shared_resource', relationship,
                ownerAccountId: relationship === 'owner' ? accountId : 'other-owner',
                name: wireMetadata ? wireMetadata.name : content?.name ?? 'Key', kind: wireMetadata?.kind ?? content?.kind ?? 'token', revision,
                materialStatus: 'ready', capabilities: { use: true, rename: relationship === 'owner', rotate: relationship === 'owner',
                    manageAccess: relationship === 'owner', delete: relationship === 'owner' } } }] }).resources[0]!;
        if (!('resourceId' in row)) throw new Error('Expected ready fixture material');
        const material = { ...row, entry: row.entry };
        resources.set(resourceId, material);
        return material;
    }
    return { scope, homeId, serverUrl: connection.home.serverUrl, writes, settingsWriteStacks, sourceReads, censusReads, owedCensusReads, catalogReadPaths, materialReadPaths, metadataReadPaths, historyReadPaths, get artifacts() { return artifacts.list(); }, rows, catalogRows, resources, kvRows, materialRow,
        get raw() { return raw; }, set raw(value: Record<string, unknown>) { raw = value; },
        get settingsVersion() { return settingsVersion; }, set settingsVersion(value: number) { settingsVersion = value; },
        get referenceGuardRevision() { return referenceGuardRevision; }, set referenceGuardRevision(value: number) { referenceGuardRevision = value; },
        setProfileReadStatus(value: number) { profileReadStatus = value; },
        setMaterialReadStatus(value: number, error = 'temporarily_unavailable') { materialReadStatus = value; materialReadError = error; },
        setBeforeMaterialRead(value: (() => void | Promise<void>) | undefined) { beforeMaterialRead = value; },
        setBeforeMetadataRead(value: typeof beforeMetadataRead) { beforeMetadataRead = value; },
        setMetadataReadStatus(value: number) { metadataReadStatus = value; },
        setTrustReadObserver(value: ((path: string) => void) | undefined) { observeTrustRead = value; },
        setEncryptionReadResponse(value: typeof encryptionReadResponse) { encryptionReadResponse = value; },
        setBeforeCatalogRead(value: ((path: string) => void | Promise<void>) | undefined) { beforeCatalogRead = value; },
        setBeforeProfileRead(value: (() => void) | undefined) { beforeProfileRead = value; },
        setBeforeHistoryRead(value: (() => void | Promise<void>) | undefined) { beforeHistoryRead = value; },
        readHistoryContent: () => historyContent,
        rotateServerContentKey() { serverCredentials = { ...serverCredentials, secret: encodeBase64(new Uint8Array(32).fill(25), 'base64url') }; },
        setPersistedMode(value: 'plain' | 'e2ee') { persistedMode = value; },
        setEffect(value: typeof effect) { effect = value; }, setCredentialRequest(value: typeof credentialRequest) { credentialRequest = value; } };
}

const FIRST_SECRET_INPUT = { name: 'First application token', kind: 'token', value: 'synthetic-first-value' } as const;

async function openFirstSecretAccount(mode: 'plain' | 'e2ee', freshHome: ReturnType<typeof createFreshSavedSecretHome>) {
    let admitted = false;
    let submitted = false;
    const account = await openAccount(mode, { freshHome, observeRequest: (path, init) => {
        if (!submitted || path !== ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) return;
        const origin = readRequestOrigin(new Headers(init?.headers).get(REQUEST_ORIGIN_HEADER));
        if (origin?.owner === 'account-encryption' && origin.purpose === 'fresh-authority') admitted = true;
    } });
    // The browser omits request-origin telemetry on cross-origin Homes unless the exact test origin is enabled.
    vi.stubGlobal('__HAPPIER_PERF_REQUEST_ORIGIN__', new URL(account.serverUrl).origin);
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const createPath = SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'];
    const createWrites = () => account.writes.filter(write => write.path === createPath);
    account.setEffect((path, body) => {
        if (path.endsWith('/envelope-census/owed')) return Response.json({ resources: [] });
        if (path.endsWith('/envelope-census')) {
            const input = SharedSavedSecretCreateInputV1Schema.parse(createWrites()[0]?.body);
            return Response.json({ resourceId: input.resourceId, revision: 1, nextCursor: null, recipients: [] });
        }
        expect(path).toBe(createPath);
        const input = SharedSavedSecretCreateInputV1Schema.parse(body);
        const ownerEnvelope = input.keyEnvelopes?.find(envelope => envelope.recipientAccountId === account.scope.accountId);
        account.materialRow(input.resourceId, input.encryptionMode, input.storedContent, 1, undefined, 'owner', {
            name: input.displayName ?? null, kind: input.kind,
            recipientEnvelope: ownerEnvelope ? { encryptedDataKey: ownerEnvelope.encryptedDataKey,
                recipientContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint } : null,
        });
        return Response.json({ resourceId: input.resourceId, revision: 1 });
    });
    return { account, createWrites,
        waitForAdmission: () => vi.waitFor(() => expect(admitted, 'Expected the Home to receive fresh write authority').toBe(true)),
        submit() {
            submitted = true;
            return runTeamAction({
                scope: account.scope, actionId: 'secrets.create', input: FIRST_SECRET_INPUT,
                outputSchema: PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'],
            });
        },
    };
}

function createTeamSecretRecipient() {
    const pair = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(19));
    return { secretKey: pair.secretKey, recipient: {
        account: { kind: 'account' as const, accountId: 'team-member', firstName: 'Team member', lastName: null, username: null, avatarUrl: null },
        readiness: { status: 'available' as const, contentPublicKey: encodeBase64(pair.publicKey),
            contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(pair.publicKey) }, envelopeStatus: 'missing' as const,
    } };
}

async function enrollFixtureRecipient(homeId: string, accountId: string, recoverySecret: Uint8Array) {
    const recipientEd25519Pk = encodeBase64(tweetnacl.sign.keyPair.fromSeed(recoverySecret).publicKey, 'base64url');
    const facts = { homeId, accountId, ed25519Pk: recipientEd25519Pk, predecessorInstallations: [] };
    const proof: { value?: AccountPqEnrollmentV1 } = {};
    await enrollAccountFromRecoverySecretV1({ ...facts, recoverySecret, randomBytes: tweetnacl.randomBytes,
        credentialIsCurrent: async () => true,
        mutate: async request => {
            if (request.operation === 'prepare_pq_enrollment') return { status: 'ready', ...facts };
            const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = request;
            proof.value = { binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature };
            return { status: 'enrolled', enrollment: proof.value };
        },
    });
    return { recipientEd25519Pk, signedXWingRecipient: proof.value };
}

describe('Saved Secret operations through their real Account and Action owners', () => {
    it.each([1, 128])('rotates one personal secret with constant selected reads among %s secrets', async count => {
        const account = await openAccount('plain');
        for (let index = 0; index < count; index++) {
            const resourceId = `rotation-${index}`;
            const row = account.materialRow(resourceId, 'plain', sealSavedSecretResourceStoredContentV1({
                resourceId, mode: 'plain', content: { v: 2, name: 'Vault key', kind: 'token', source: {
                    kind: 'external', contribution: { pluginId: 'acme.vault', localId: 'vault' },
                    account: 'vault-account', reference: `vault:${index}`,
                } },
            }), 3);
            row.entry = { ...row.entry, storage: { kind: 'external', provider: { pluginId: 'acme.vault', localId: 'vault' }, providerLabel: 'Vault' } };
        }
        account.setEffect((path, body) => {
            expect(path).toBe(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update']);
            const input = SharedSavedSecretUpdateInputV1Schema.parse(body);
            expect(input).toMatchObject({ resourceId: 'rotation-0', expectedRevision: 3 });
            account.materialRow(input.resourceId, 'plain', input.storedContent!, 4);
            return Response.json({ resourceId: input.resourceId, revision: 4 });
        });
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        try {
            const execute = createUiPersonalSavedSecretActionExecute(context, createHomeDomainActionExecutorForScope(account.scope));
            account.metadataReadPaths.length = 0;
            account.materialReadPaths.length = 0;
            const listed = await execute({ actionId: 'secrets.list', input: { secretId: 'rotation-0' }, context: { surface: 'ui' } });
            expect(listed).toMatchObject({ secrets: [{ secretId: 'rotation-0', updatedAt: 3 }] });
            const beforeRotation = account.materialReadPaths.length;
            expect(await execute({ actionId: 'secrets.update', input: { secretId: 'rotation-0', expectedUpdatedAt: 3, value: 'replacement' },
                context: { surface: 'ui' } })).toEqual({ secretId: 'rotation-0', updatedAt: 4 });
            expect(account.metadataReadPaths).toEqual([]);
            expect(account.materialReadPaths.slice(beforeRotation)).toEqual([
                '/v1/account/saved-secrets/resources/materials?resourceId=rotation-0&expectedRevision=3&requireManage=true',
            ]);
            const writes = account.writes.length;
            for (const [status, homeCode, errorCode] of [
                [409, 'resource_changed', 'revision_conflict'],
                [404, 'resource_not_found', 'not_found'],
                [403, 'forbidden', 'forbidden'],
            ] as const) {
                account.setMaterialReadStatus(status, homeCode);
                account.materialReadPaths.length = 0;
                expect(await execute({ actionId: 'secrets.update', input: { secretId: 'rotation-0', expectedUpdatedAt: 3, value: 'refused' },
                    context: { surface: 'ui' } })).toMatchObject({ ok: false, errorCode });
                expect(account.materialReadPaths).toEqual([
                    '/v1/account/saved-secrets/resources/materials?resourceId=rotation-0&expectedRevision=3&requireManage=true',
                ]);
            }
            expect(account.writes).toHaveLength(writes);
        } finally { context.dispose(); }
    });
    it.each(['plain', 'e2ee'] as const)('copies only exact used %s secrets into the reviewed Team audience through admitted creation', async mode => {
        const account = await openAccount(mode);
        const resourceId = 'used-resource';
        const key = mode === 'e2ee' ? new Uint8Array(32).fill(13) : undefined;
        const content = { v: 1 as const, name: 'Application key', kind: 'token' as const, value: 'used-secret-sentinel' };
        const stored = mode === 'plain' ? sealSavedSecretResourceStoredContentV1({ resourceId, mode, content })
            : sealSavedSecretResourceStoredContentV1({ resourceId, mode, resourceDataKey: key!, content, randomBytes: tweetnacl.randomBytes });
        const original = account.materialRow(resourceId, mode, stored, 3, key, 'recipient');
        for (let index = 0; index < 1000; index++) {
            const id = `unused-${index}`;
            account.materialRow(id, 'plain', sealSavedSecretResourceStoredContentV1({ resourceId: id, mode: 'plain', content }), 1);
        }
        let reviewedTeamId = 'reviewed-team';
        const recipient = createTeamSecretRecipient();
        let createdDataKey: Uint8Array | null = null;
        let repaired = 0;
        let repairEnvelope: string | undefined;
        let ownerEnvelope: string | undefined;
        const protectedWrite = mode === 'e2ee';
        const teamRecovery = new Uint8Array(32).fill(19);
        const ownerProof = protectedWrite ? await enrollFixtureRecipient(account.homeId, account.scope.accountId, new Uint8Array(32).fill(24)) : null;
        const teamProof = protectedWrite ? await enrollFixtureRecipient(account.homeId, recipient.recipient.account.accountId, teamRecovery) : null;
        const teamXWing = protectedWrite ? await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(teamRecovery))) : null;
        const kem = protectedWrite ? await loadXWingDraft11() : null;
        account.setEffect(async (path, body) => {
            if (path === PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH) return Response.json({ contentEncryptionMode: mode,
                recipients: [{ ...recipient.recipient, account: { ...recipient.recipient.account, accountId: account.scope.accountId },
                    ...ownerProof }] });
            if (path.endsWith('/envelope-census')) return Response.json({ resourceId: [...account.resources.keys()].at(-1), revision: 1,
                recipients: [{ ...recipient.recipient, ...teamProof }], nextCursor: null });
            if (path.endsWith('/envelopes/repair')) {
                const input = SavedSecretResourceEnvelopeRepairInputV1Schema.parse(body);
                expect(input.keyEnvelopes).toHaveLength(1);
                expect(input.keyEnvelopes[0]!.recipientAccountId).toBe(recipient.recipient.account.accountId);
                const envelope = decodeBase64(input.keyEnvelopes[0]!.encryptedDataKey);
                const opened = teamXWing && kem
                    ? openEncryptedDataKeyEnvelopeV1({ envelope, purpose: 'saved-secret', recipient: teamXWing, kem })
                    : openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: recipient.secretKey });
                expect(opened).toEqual(createdDataKey);
                opened?.fill(0);
                repairEnvelope = input.keyEnvelopes[0]!.encryptedDataKey;
                repaired++;
                return Response.json({ resourceId: input.resourceId, revision: input.expectedRevision });
            }
            const input = SharedSavedSecretCreateInputV1Schema.parse(body);
            expect(input).toMatchObject({ teamGrants: [reviewedTeamId], accountGrants: [], groupGrants: [], encryptionMode: mode });
            ownerEnvelope = input.keyEnvelopes?.[0]?.encryptedDataKey;
            const createdKey = mode === 'e2ee'
                ? await getSyncSingleton().encryption!.decryptEncryptionKey(input.keyEnvelopes![0]!.encryptedDataKey, {
                    ...account.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive',
                }) : null;
            createdDataKey = createdKey;
            account.materialRow(input.resourceId, mode, input.storedContent, 1, createdKey ?? undefined, 'owner', protectedWrite ? {
                name: input.displayName ?? null, kind: input.kind, recipientEnvelope: {
                    encryptedDataKey: input.keyEnvelopes![0]!.encryptedDataKey,
                    recipientContentPublicKeyFingerprint: input.keyEnvelopes![0]!.recipientContentPublicKeyFingerprint,
                },
            } : undefined);
            return Response.json({ resourceId: input.resourceId, revision: 1 });
        });
        const result = await copyUsedSavedSecretResourcesToTeam({ scope: account.scope, teamId: 'reviewed-team',
            references: Array.from({ length: 200 }, () => ({ ref: `happier:shared-secret:v1:${resourceId}`, resourceRevision: 3 })),
            executeAdmittedMutation: runTeamAction });
        expect(result).toEqual({ ok: true, copies: [{ sourceRef: `happier:shared-secret:v1:${resourceId}`, sourceRevision: 3,
            ref: expect.stringMatching(/^happier:shared-secret:v1:/), resourceRevision: 1 }] });
        expect(account.materialReadPaths).toEqual(['/v1/account/saved-secrets/resources/materials?resourceId=used-resource&expectedRevision=3']);
        expect(account.writes.filter(write => write.path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'])).toHaveLength(1);
        expect(account.resources.get(resourceId)).toBe(original);
        expect(repaired).toBe(mode === 'e2ee' ? 1 : 0);
        if (mode === 'e2ee') {
            expect({
                owner: readEncryptedDataKeyEnvelopeV1Tag(decodeBase64(ownerEnvelope ?? '')),
                repair: readEncryptedDataKeyEnvelopeV1Tag(decodeBase64(repairEnvelope ?? '')),
            }).toEqual({ owner: ENCRYPTED_DATA_KEY_OTHER_TAG, repair: ENCRYPTED_DATA_KEY_OTHER_TAG });
        }
        expect(JSON.stringify(result)).not.toContain(content.value);
        if (!result.ok) throw new Error('Expected a settled copy');
        await withProfileAccount(account.scope, undefined, async context => {
            expect(await readSavedSecretReferenceInContext(context, result.copies[0]!.ref)).toMatchObject({ ok: true, value: content.value, revision: 1 });
        });
        reviewedTeamId = 'another-reviewed-team';
        const second = await copyUsedSavedSecretResourcesToTeam({ scope: account.scope, teamId: reviewedTeamId,
            references: [{ ref: `happier:shared-secret:v1:${resourceId}`, resourceRevision: 3 }], executeAdmittedMutation: runTeamAction });
        expect(second.ok && second.copies[0]?.ref !== result.copies[0]!.ref).toBe(true);
        expect(account.writes.filter(write => write.path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'])).toHaveLength(2);
        key?.fill(0);
    });

    it.each(['unavailable', 'changed-revision', 'recipient-unavailable', 'repair-unavailable'] as const)('preserves the created copy but does not complete Move preparation after %s recipient census', async scenario => {
        const account = await openAccount('e2ee');
        const resourceId = 'used-resource';
        const key = new Uint8Array(32).fill(13);
        const content = { v: 1 as const, name: 'Application key', kind: 'token' as const, value: 'used-secret-sentinel' };
        account.materialRow(resourceId, 'e2ee', sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee',
            resourceDataKey: key, content, randomBytes: tweetnacl.randomBytes }), 3, key, 'recipient');
        let createdId: string | undefined;
        const { recipient } = createTeamSecretRecipient();
        account.setEffect(async (path, body) => {
            if (path.endsWith('/envelope-census')) return scenario === 'unavailable'
                ? Response.json({ error: 'temporarily_unavailable' }, { status: 503 })
                : Response.json({ resourceId: createdId, revision: scenario === 'changed-revision' ? 2 : 1,
                    recipients: scenario === 'changed-revision' ? [] : [{ ...recipient,
                        ...(scenario === 'recipient-unavailable' ? { readiness: { status: 'unavailable', reason: 'encryption_setup_required' } } : {}),
                    }], nextCursor: null });
            if (path.endsWith('/envelopes/repair')) return Response.json({ error: 'temporarily_unavailable' }, { status: 503 });
            const input = SharedSavedSecretCreateInputV1Schema.parse(body);
            createdId = input.resourceId;
            const createdKey = await getSyncSingleton().encryption!.decryptEncryptionKey(input.keyEnvelopes![0]!.encryptedDataKey, { ...account.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive' });
            account.materialRow(input.resourceId, 'e2ee', input.storedContent, 1, createdKey ?? undefined);
            return Response.json({ resourceId: input.resourceId, revision: 1 });
        });
        const result = await copyUsedSavedSecretResourcesToTeam({ scope: account.scope, teamId: 'reviewed-team',
            references: [{ ref: `happier:shared-secret:v1:${resourceId}`, resourceRevision: 3 }], executeAdmittedMutation: runTeamAction });
        expect(result).toEqual({ ok: false, reason: 'unavailable', copies: [{ sourceRef: `happier:shared-secret:v1:${resourceId}`,
            sourceRevision: 3, ref: `happier:shared-secret:v1:${createdId}`, resourceRevision: 1 }] });
        expect(account.resources.has(createdId!)).toBe(true);
        expect(account.writes.filter(write => write.path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'])).toHaveLength(1);
        expect(JSON.stringify(result)).not.toContain(content.value);
        key.fill(0);
    });

    it.each(['stale', 'missing', 'cancelled', 'unknown', 'withdrawn', 'mode-changed', 'destination-denied'] as const)('does not advance a used-secret Team copy after %s material or creation', async scenario => {
        const account = await openAccount();
        const resourceId = 'used-resource';
        const content = { v: 1 as const, name: 'Application key', kind: 'token' as const, value: 'used-secret-sentinel' };
        const row = account.materialRow(resourceId, 'plain', sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content }), 3);
        if (scenario === 'missing') account.resources.delete(resourceId);
        if (scenario === 'withdrawn' && 'resourceId' in row) account.resources.set(resourceId,
            { ...row, entry: { ...row.entry, capabilities: { ...row.entry.capabilities, use: false } } });
        const controller = new AbortController();
        if (scenario === 'cancelled') account.setBeforeMaterialRead(() => controller.abort());
        if (scenario === 'mode-changed') account.setBeforeMaterialRead(() => account.setPersistedMode('e2ee'));
        account.setEffect(() => {
            if (scenario === 'destination-denied') return Response.json({ error: 'forbidden' }, { status: 403 });
            throw new TypeError('Connection lost before the create outcome was observed');
        });
        const result = await copyUsedSavedSecretResourcesToTeam({ scope: account.scope, teamId: 'reviewed-team',
            references: [{ ref: `happier:shared-secret:v1:${resourceId}`, resourceRevision: scenario === 'stale' ? 2 : 3 }],
            executeAdmittedMutation: runTeamAction, signal: controller.signal });
        expect(result).toMatchObject({ ok: false, reason: scenario === 'stale' ? 'changed'
            : scenario === 'unknown' ? 'outcome_unknown' : scenario === 'destination-denied' ? 'failed' : 'unavailable', copies: [] });
        expect(account.writes).toHaveLength(scenario === 'unknown' || scenario === 'destination-denied' ? 1 : 0);
        expect(account.materialReadPaths.every(path => path.includes('resourceId='))).toBe(true);
        if (scenario !== 'withdrawn') expect(account.resources.get(resourceId)).toBe(scenario === 'missing' ? undefined : row);
        expect(JSON.stringify(result)).not.toContain(content.value);
    });

    it('refuses a used-secret Team copy when an E2EE source has no recipient material', async () => {
        const account = await openAccount('e2ee');
        const resourceId = 'locked-source';
        const key = new Uint8Array(32).fill(13);
        const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', resourceDataKey: key,
            content: { v: 1, name: 'Key', kind: 'token', value: 'locked-secret-sentinel' }, randomBytes: tweetnacl.randomBytes });
        const row = account.materialRow(resourceId, 'e2ee', storedContent, 3, key);
        if (!('resourceId' in row)) throw new Error('Expected a resource material identity');
        account.resources.set(resourceId, { ...row, recipientEnvelope: null, storedContent: null,
            entry: { ...row.entry, materialStatus: 'preparing_encrypted_access', capabilities: { ...row.entry.capabilities, use: false } } });
        key.fill(0);
        expect(await copyUsedSavedSecretResourcesToTeam({ scope: account.scope, teamId: 'reviewed-team',
            references: [{ ref: `happier:shared-secret:v1:${resourceId}`, resourceRevision: 3 }],
            executeAdmittedMutation: runTeamAction })).toEqual({ ok: false, reason: 'unavailable', copies: [],
            diagnosticCode: 'preparing_encrypted_access' });
        expect(account.writes).toEqual([]);
    });

    it('saves and reopens the first Saved Secret after replacement self-enrollment settles', async () => {
        const home = createFreshSavedSecretHome('overlap');
        const attempt = await openFirstSecretAccount('e2ee', home);
        await vi.waitFor(() => expect(home.prepareRequests).toBe(1));

        const action = attempt.submit();
        let replacement: Promise<void> | undefined;
        try {
            await attempt.waitForAdmission();
            await flushHookEffects();
            expect.soft(home.rosterReads).toEqual([]);
            expect(attempt.createWrites()).toHaveLength(0);
            const { account } = attempt;
            const credentials = connection?.credentials;
            if (!credentials) throw new Error('Expected credentials for the fresh Account');
            replacement = scheduleCreatedAccountPqEnrollment({
                canonicalServerUrl: account.serverUrl, endpointUrl: account.serverUrl,
                serverId: account.scope.serverId, serverIdentityId: account.homeId,
            }, credentials.token);
            await vi.waitFor(() => expect(home.prepareRequests).toBe(2));
            home.releaseReplacement();
            await replacement;
            await vi.waitFor(() => expect(home.rosterReads).toEqual(['enrolled']));
        } finally {
            home.releaseEnrollment();
            home.releaseReplacement();
            await replacement;
        }

        const outcome = await action;
        expect(outcome, JSON.stringify(outcome)).toMatchObject({ kind: 'succeeded' });
        if (outcome.kind !== 'succeeded') throw new Error('Expected the first Saved Secret reference');
        expect(home.rosterReads).toEqual(['enrolled']);
        expect(home.prepareRequests).toBe(2);
        expect(attempt.createWrites()).toHaveLength(1);
        expect(attempt.account.settingsVersion).toBe(0);
        expect(await withProfileAccount(attempt.account.scope, undefined, context =>
            readSavedSecretReferenceInContext(context, outcome.value.secretRef)))
            .toMatchObject({ ok: true, value: FIRST_SECRET_INPUT.value, revision: 1 });
    });

    it('preserves the typed first Saved Secret refusal when self-enrollment fails', async () => {
        const home = createFreshSavedSecretHome('refuse');
        const attempt = await openFirstSecretAccount('e2ee', home);
        await vi.waitFor(() => expect(home.prepareRequests).toBe(1));

        const action = attempt.submit();
        try {
            await attempt.waitForAdmission();
            await flushHookEffects();
            expect(attempt.createWrites()).toHaveLength(0);
        } finally {
            home.releaseEnrollment();
        }

        const outcome = await action;
        expect(home.rosterReads).toEqual(['pending']);
        expect(attempt.createWrites()).toHaveLength(0);
        expect(outcome).toMatchObject({
            kind: 'failed',
            failure: { code: 'recipient_key_unavailable', details: { reason: 'encryption_setup_required' } },
        });
    });

    it('retires the first Saved Secret create on an Account change during self-enrollment', async () => {
        const home = createFreshSavedSecretHome();
        const attempt = await openFirstSecretAccount('e2ee', home);
        const initialConnection = connection;
        await vi.waitFor(() => expect(home.prepareRequests).toBe(1));

        let settled = false;
        const action = attempt.submit().finally(() => { settled = true; });
        try {
            await attempt.waitForAdmission();
            await flushHookEffects();
            expect.soft(settled).toBe(false);
            const replacement = await openAccount('plain', { accountId: 'other-secret-owner' });
            expect(await action).toMatchObject({ kind: 'failed' });
            expect(replacement.writes).toHaveLength(0);
        } finally {
            home.releaseEnrollment();
            await initialConnection?.dispose();
        }
        expect(attempt.createWrites()).toHaveLength(0);
    });

    it('saves the first Saved Secret for a Plain Account without self-enrollment', async () => {
        const home = createFreshSavedSecretHome();
        const attempt = await openFirstSecretAccount('plain', home);

        const outcome = await attempt.submit();
        expect(outcome, JSON.stringify(outcome)).toMatchObject({ kind: 'succeeded' });
        expect(home.prepareRequests).toBe(0);
        expect(home.rosterReads).toEqual([]);
        expect(attempt.createWrites()).toHaveLength(1);
        expect(attempt.account.settingsVersion).toBe(0);
    });

    it.each(['account_mode_mismatch', 'recipient_mode_unsupported'])('presents a personal create mode refusal through the mounted editor (%s)', async code => {
        const account = await openAccount();
        account.setEffect(() => Response.json({ error: code }, { status: 409 }));
        const screen = await renderScreen(React.createElement(PrivateSavedSecretCreateHarness, { scope: account.scope, onCreated: vi.fn() }));
        screen.changeTextByTestId('saved-secret-create-name', 'Synthetic key');
        screen.changeTextByTestId('saved-secret-create-value', 'synthetic');
        await flushHookEffects();
        await screen.pressByTestIdAsync('saved-secret-create-submit');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('secrets.catalog.status.recipient_mode_unsupported'));
    });

    it('keeps the Home refusal code and request ID on a Saved Secret create', async () => {
        const account = await openAccount();
        const requestId = 'qa-a-r20-refusal-01';
        account.setEffect(() => Response.json({ error: 'resource_changed', requestId }, {
            status: 409, headers: { 'x-request-id': requestId },
        }));

        await expect(createSavedSecretResource({
            scope: account.scope, name: 'Synthetic', kind: 'token', value: 'synthetic',
            accountGrants: [], teamGrants: [], groupGrants: [],
        })).resolves.toMatchObject({
            ok: false,
            failure: { code: 'resource_changed', actionFailure: { errorCode: 'resource_changed', requestId } },
        });
    });

    it.each(['account_mode_mismatch', 'recipient_mode_unsupported'])('keeps the closed create refusal in standalone and bulk results (%s)', async code => {
        const account = await openAccount();
        account.setEffect(() => Response.json({ error: code }, { status: 409 }));
        const { createSavedSecretResourcesWithCatalogMutationInContext } = await import('./savedSecretResourceOperations');
        const standalone = await createSavedSecretResource({ scope: account.scope, name: 'Synthetic', kind: 'token', value: 'synthetic',
            accountGrants: [], teamGrants: [], groupGrants: [] });
        expect(standalone).toMatchObject({ ok: false, failure: { code } });
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        try {
            const bulk = await createSavedSecretResourcesWithCatalogMutationInContext(context, {
                scope: account.scope, referenceScope: 'resources', resources: [{ id: 'synthetic-create', name: 'Synthetic', kind: 'token',
                    encryptedValue: { _isSecretValue: true, value: 'synthetic' }, createdAt: 1, updatedAt: 1 }],
            });
            expect(bulk).toMatchObject({ ok: false, failure: { code } });
        } finally { context.dispose(); }
    });

    it.each([
        ['reports the waiting peer after preparing the ready peer during Saved Secret create', 'create', false],
        ['reports the waiting peer after preparing the ready peer during Saved Secret grants', 'grants', false],
        ['keeps committed Saved Secret grants successful when recipient repair is refused', 'grants', true],
    ] as const)('%s', async (_title, operation, repairRefused) => {
        const account = await openAccount('e2ee');
        const { recipient } = createTeamSecretRecipient();
        const ready = await enrollFixtureRecipient(account.homeId, recipient.account.accountId, new Uint8Array(32).fill(28));
        const owner = await enrollFixtureRecipient(account.homeId, account.scope.accountId, new Uint8Array(32).fill(24));
        const pending = { ...recipient, account: { ...recipient.account, accountId: 'pending-secret-peer' },
            readiness: { status: 'unavailable', reason: 'encryption_setup_required' } };
        const revision = operation === 'create' ? 1 : 2;
        let resourceId: string | undefined = operation === 'grants' ? 'existing-mixed-secret' : undefined;
        if (resourceId) {
            const key = new Uint8Array(32).fill(9);
            account.materialRow(resourceId, 'e2ee', sealSavedSecretResourceStoredContentV1({
                resourceId, mode: 'e2ee', resourceDataKey: key,
                content: { v: 1, name: 'Mixed token', kind: 'token', value: 'test-token' }, randomBytes: tweetnacl.randomBytes,
            }), 1, key);
        }
        account.setEffect((path, body) => {
            if (path === PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH) return Response.json({ contentEncryptionMode: 'e2ee',
                recipients: [{ ...recipient, account: { ...recipient.account, accountId: account.scope.accountId }, ...owner }] });
            if (path.endsWith('/envelope-census')) return Response.json({ resourceId, revision, nextCursor: null,
                recipients: [{ ...recipient, ...ready }, ...(repairRefused ? [] : [pending])] });
            if (path.endsWith('/envelopes/repair')) {
                return repairRefused ? Response.json({ error: 'resource_changed' }, { status: 409 })
                    : Response.json({ resourceId, revision });
            }
            if (path.endsWith('/grants')) {
                expect(body).not.toHaveProperty('displayName');
                expect(SharedSavedSecretGrantsSetInputV1Schema.parse(body)).toMatchObject({ resourceId, expectedRevision: 1, teamGrants: ['mixed-team'] });
                return Response.json({ resourceId, revision });
            }
            const input = SharedSavedSecretCreateInputV1Schema.parse(body);
            expect(body).not.toHaveProperty('displayName');
            expect(input.keyEnvelopes?.map(envelope => envelope.recipientAccountId)).toEqual([account.scope.accountId]);
            resourceId = input.resourceId;
            return Response.json({ resourceId, revision });
        });
        const audience = { accountGrants: [], teamGrants: ['mixed-team'], groupGrants: [] };
        const result = resourceId
            ? await setSavedSecretResourceGrants({ scope: account.scope, resourceId, expectedRevision: 1, encryptionMode: 'e2ee', ...audience })
            : await createSavedSecretResource({ scope: account.scope, name: 'Mixed token', kind: 'token', value: 'test-token', ...audience });
        expect(result).toMatchObject({
            ok: true, preparation: repairRefused ? { status: 'pending' }
                : { status: 'pending', skippedRecipientAccountIds: ['pending-secret-peer'] },
        });
        if (repairRefused) expect(result).toHaveProperty('preparation', { status: 'pending' });
        const repairs = account.writes.filter(write => write.path.endsWith('/envelopes/repair'));
        expect(repairs).toHaveLength(1);
        const repair = SavedSecretResourceEnvelopeRepairInputV1Schema.parse(repairs[0]!.body);
        expect(repair).toMatchObject({ resourceId, expectedRevision: revision });
        expect(repair.keyEnvelopes.map(envelope => envelope.recipientAccountId)).toEqual([recipient.account.accountId]);
        expect(account.censusReads).toHaveLength(1);
    });

    it('reports one plain Saved Secret created when the Home adds an answer field', async () => {
        const account = await openAccount('plain');
        const rows = new Map<string, ReturnType<typeof SharedSavedSecretCreateInputV1Schema.parse>>();
        account.setEffect((path, body) => {
            expect(path).toBe(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create']);
            const input = SharedSavedSecretCreateInputV1Schema.parse(body);
            expect(input.encryptionMode).toBe('plain');
            rows.set(input.resourceId, input);
            return Response.json({ resourceId: input.resourceId, revision: 1, futureDisplayHint: true }, { status: 201 });
        });
        const result = await createSavedSecretResource({
            scope: account.scope, name: 'Application token', kind: 'token', value: 'fixture-value',
            accountGrants: [], teamGrants: [], groupGrants: [],
        });
        expect(rows.size).toBe(1);
        expect(account.writes).toHaveLength(1);
        expect(result).toMatchObject({
            ok: true, revision: 1, resourceRef: expect.stringMatching(/^happier:shared-secret:v1:/),
        });
    });

    it.each(['plain', 'e2ee'] as const)('stores an explicitly consented Home deploy token readable, with no envelope or grants, on a %s Account', async mode => {
        const account = await openAccount(mode);
        const consents = [{ service: 'always_on' as const, purpose: 'api_deploy' as const }];
        account.setEffect((path, body) => {
            expect(path).toBe(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create']);
            const input = SharedSavedSecretCreateInputV1Schema.parse(body);
            // The Home can only use what it can read: the consented token is the one plain exception, even on E2EE.
            expect(input).toMatchObject({ encryptionMode: 'plain', accountGrants: [], teamGrants: [], groupGrants: [] });
            expect(input.keyEnvelopes).toBeUndefined();
            expect(input.storedContent).toEqual({ t: 'plain', v: { v: 1, name: 'Vercel deploy', kind: 'token',
                value: 'deploy-token-sentinel', hostedWorkerConsents: consents }, storage: { kind: 'value' } });
            return Response.json({ resourceId: input.resourceId, revision: 1 });
        });
        const created = await createSavedSecretResource({ scope: account.scope, name: 'Vercel deploy', kind: 'token',
            value: 'deploy-token-sentinel', accountGrants: [], teamGrants: [], groupGrants: [], hostedWorkerConsents: consents });
        expect(created).toMatchObject({ ok: true, revision: 1, resourceRef: expect.stringMatching(/^happier:shared-secret:v1:/) });
        expect(account.writes).toHaveLength(1);
        // An ordinary secret on the same Account keeps its Account's mode.
        account.setEffect((_path, body) => {
            const input = SharedSavedSecretCreateInputV1Schema.parse(body);
            expect(input.encryptionMode).toBe(mode);
            return Response.json({ resourceId: input.resourceId, revision: 1 });
        });
        expect(await createSavedSecretResource({ scope: account.scope, name: 'Other', kind: 'token', value: 'other',
            accountGrants: [], teamGrants: [], groupGrants: [] })).toMatchObject({ ok: true });
    });

    it.each([
        { mode: 'plain', operation: 'create', purpose: 'api_deploy' },
        { mode: 'e2ee', operation: 'create', purpose: 'api_deploy' },
        { mode: 'plain', operation: 'rotate', purpose: 'api_deploy' },
        { mode: 'e2ee', operation: 'rotate', purpose: 'api_deploy' },
        { mode: 'plain', operation: 'create', purpose: 'data_view_query' },
        { mode: 'e2ee', operation: 'rotate', purpose: 'data_view_query' },
        { mode: 'e2ee', operation: 'create', purpose: 'telegram_automation_result' },
        { mode: 'plain', operation: 'rotate', purpose: 'telegram_automation_result' },
    ] as const)('does not send a $purpose value from a $mode Account on $operation when the installed Broker Home is unconfirmed', async ({ mode, operation, purpose }) => {
        const home = '_unconfirmed_deployment_broker';
        const requests: { path: string; body: BodyInit | null | undefined }[] = [];
        let observing = false;
        const account = await openAccount(mode, { home, observeRequest: (path, init) => {
            if (observing) requests.push({ path, body: init?.body });
        } });
        const hostedWorkerConsents = [{ service: 'always_on', purpose }] as const;
        const config = appConfig.loadAppConfig();
        const pin = vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ ...config, happierCloudBrokerPin: {
            v: 1, homeOrigin: `https://saved-secret-operations-${mode}${home}.test`, homeId: 'srv_unconfirmed_broker_home',
            brokerId: 'private-broker', proofLifetimeMs: 55_000,
            wrappingKey: { keyId: 'broker-key',
                publicKey: encodeBase64((await createXWingDraft11Recipient(new Uint8Array(32).fill(10))).publicKey, 'base64url') },
            callbackUrl: 'https://broker.example.test/oauth/callback', appCallbackUrl: 'happier://broker/callback',
        } });
        const resourceId = 'legacy-deploy-key';
        const value = 'must-never-send-the-deploy-token';
        account.setEffect((_path, body) => Response.json({
            resourceId: SharedSavedSecretCreateInputV1Schema.safeParse(body).data?.resourceId ?? resourceId, revision: 4,
        }));
        try {
            if (operation === 'rotate') {
                account.materialRow(resourceId, 'plain', { t: 'plain',
                    v: { v: 1, name: 'Deployment key', kind: 'token', value: 'old-token', hostedWorkerConsents: [...hostedWorkerConsents] },
                    storage: { kind: 'value' } }, 3);
            }
            observing = true;
            const result = operation === 'create'
                ? await createSavedSecretResource({ scope: account.scope, name: 'Deployment key', kind: 'token', value,
                    hostedWorkerConsents, accountGrants: [], teamGrants: [], groupGrants: [] })
                : await updateSavedSecretResource({ scope: account.scope, resourceId, expectedRevision: 3, nextValue: value, toMode: 'plain' });
            expect({ result, writes: account.writes, sentValue: JSON.stringify(requests).includes(value) }).toMatchObject({
                result: { ok: false, failure: { code: 'broker_signer_unavailable' } }, writes: [], sentValue: false,
            });
            if (operation === 'create') expect(requests).toEqual([]);
        } finally {
            pin.mockRestore();
        }
    });

    it.each(['plain', 'e2ee'] as const)('sends a webhook status notice token only from a plaintext Account (%s)', async mode => {
        const account = await openAccount(mode);
        // The Home accepts whatever arrives, so only the client can keep the readable value on the device.
        account.setEffect((_path, body) => Response.json({
            resourceId: SharedSavedSecretCreateInputV1Schema.parse(body).resourceId, revision: 1 }));
        const created = await createSavedSecretResource({ scope: account.scope, name: 'Telegram bot token', kind: 'token',
            value: 'bot-token-sentinel', accountGrants: [], teamGrants: [], groupGrants: [],
            hostedWorkerConsents: [{ service: 'always_on', purpose: 'channel_status_notice' }] });
        if (mode === 'plain') {
            expect(created).toMatchObject({ ok: true, revision: 1 });
            expect(account.writes).toHaveLength(1);
            return;
        }
        // The same code the Home answers with, so every caller reads one refusal.
        expect(created).toMatchObject({ ok: false, failure: { code: 'account_mode_mismatch', actionFailure: { effectAttempted: false } } });
        expect(account.writes).toEqual([]);
    });

    it.each([
        { title: 'promotes exact Home Cloud consent', mode: 'plain' },
        { title: 'sends no key in an encrypted Cloud promotion, and keeps the refusal of the Home', mode: 'e2ee' },
    ] as const)('$title', async ({ mode }) => {
        const account = await openAccount(mode);
        const id = 'home-cloud-consent';
        const source = { kind: 'qualified-connected-account', ref: {
            service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' },
            accountId: 'selected-cloud-account',
        } } as const;
        const hostedWorkerConsents = [{ service: 'always_on', purpose: 'cloud_session' }] as const;
        const termsAcceptance = { version: HAPPIER_CLOUD_TERMS_VERSION };
        // An encrypted Account may allow Cloud Sessions, but its Home takes that only together with the key the person allowed.
        account.setEffect(() => mode === 'e2ee' ? Response.json({ error: 'account_mode_mismatch' }, { status: 409 })
            : Response.json({ resourceId: id, settingsVersion: 7 }));
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        try {
            const { createSavedSecretResourcesWithCatalogMutationInContext } = await import('./savedSecretResourceOperations');
            const promoted = await createSavedSecretResourcesWithCatalogMutationInContext(context, {
                scope: account.scope, referenceScope: 'resources',
                resources: [{ id, name: 'Cloud Sessions', kind: 'token', source, hostedWorkerConsents }],
                termsAcceptance,
            });
            expect(account.writes.map(write => write.path)).toEqual([SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']]);
            const input = SharedSavedSecretPromoteInputV1Schema.parse(account.writes[0]?.body);
            expect(input).toMatchObject({ encryptionMode: 'plain', accountGrants: [], teamGrants: [], groupGrants: [],
                storedContent: { t: 'plain', storage: { kind: 'connectedAccount' } }, termsAcceptance });
            // The whole content: a link to the connected account and the permission, no key.
            expect(input.storedContent).toHaveProperty('v', { v: 3, name: 'Cloud Sessions', kind: 'token', source, hostedWorkerConsents });
            expect(input.keyEnvelopes).toBeUndefined();
            expect(input.connectedAccountCredentialMutation).toBeUndefined();
            if (mode === 'e2ee') {
                expect(promoted).toMatchObject({ ok: false, failure: { code: 'account_mode_mismatch' } });
            } else {
                expect(promoted).toMatchObject({ ok: true, resourceRefs: new Map([[id, `happier:shared-secret:v1:${id}`]]) });
            }
        } finally { context.dispose(); }
    });

    it('saves the admitted Resend mailbox pair inside the Allow', async () => {
        const account = await openAccount();
        const ref = { service: { pluginId: EMAIL_CHANNEL_PLUGIN_ID, localId: IMAP_SMTP_CONNECTED_ACCOUNT_ID },
            accountId: 'mail-account' };
        const written: ReturnType<typeof SharedSavedSecretCreateInputV1Schema.parse>[] = [];
        account.setEffect((path, body) => {
            if (path !== SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create']) {
                return Response.json({ error: 'unsupported_action' }, { status: 404 });
            }
            const input = SharedSavedSecretCreateInputV1Schema.parse(body);
            written.push(input);
            return Response.json({ resourceId: input.resourceId, revision: 1 });
        });
        const mailbox = 'owner@example.test';
        const receivingAddress = 'owner@incoming.example.test';
        const result = await createSavedSecretResource({
            scope: account.scope, name: 'Cloud Sessions', kind: 'token',
            source: { kind: 'qualified-connected-account', ref },
            accountGrants: [], teamGrants: [], groupGrants: [],
            hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_session' }],
            createdForCloudSession: true,
            cloudSessionEmailEndpoint: { endpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA', mailbox, receivingAddress },
        });
        expect(result.ok).toBe(true);
        expect(written[0]?.storedContent).toMatchObject({
            t: 'plain', v: { source: { ref }, cloudSessionEmailEndpoints: {
                'wh_ep_AAAAAAAAAAAAAAAAAAAAAA': { mailbox, receivingAddress },
            } },
        });
    });

    it.each(['allowed', 'no-Allow', 'broker'] as const)('handles the own-device Resend address save with %s', async state => {
        const account = await openAccount();
        const { ChannelEmailConsent } = await import('@/components/plugins/surfaces/ChannelEmailConsent');
        const credentialRef = { service: { pluginId: EMAIL_CHANNEL_PLUGIN_ID, localId: IMAP_SMTP_CONNECTED_ACCOUNT_ID },
            accountId: 'mail-account' };
        const before = { endpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA', credentialRef,
            mailbox: 'owner@example.test', receivingAddress: 'owner@old.example.test' };
        const otherEndpointId = 'wh_ep_BAAAAAAAAAAAAAAAAAAAAA';
        const resourceId = 'existing-mail-allow';
        const content = {
            v: 3, name: 'Cloud Sessions', kind: 'token',
            source: { kind: 'qualified-connected-account', ref: credentialRef },
            hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_session' }],
            createdForCloudSession: true,
        } satisfies SavedSecretResourceContentV1;
        if (state !== 'no-Allow') {
            account.materialRow(resourceId, 'plain',
                sealSavedSecretResourceStoredContentV1({ mode: 'plain', resourceId, content }), 3);
        }
        let revision = 3;
        let endpoint = { mailbox: before.mailbox, receivingAddress: before.receivingAddress };
        const writes: ReturnType<typeof SharedSavedSecretUpdateInputV1Schema.parse>[] = [];
        account.setEffect((path, body) => {
            if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.hostedCredentials.list']) {
                expect(body).toMatchObject({ cloudSessionEmailEndpointId: before.endpointId, ref: credentialRef });
                return Response.json({
                    resources: state === 'no-Allow' ? [] :
                        [{ resourceId, revision, displayName: 'Cloud Sessions', source: 'qualified_connected_account' }],
                    cloudSessionEmail: state === 'broker' ? { kind: 'unsupported' } : {
                        kind: 'available', ...(state === 'allowed' ? { endpoint } : {}),
                    },
                });
            }
            if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update']) {
                const input = SharedSavedSecretUpdateInputV1Schema.parse(body);
                writes.push(input);
                expect(input).toMatchObject({ resourceId, expectedRevision: revision });
                const newMaterial = account.materialRow(resourceId, 'plain', input.storedContent!, ++revision);
                const stored = openSavedSecretResourceStoredContentV1({ mode: 'plain', resourceId, storedContent: newMaterial.storedContent });
                if (stored?.v === 3 && stored.cloudSessionEmailEndpoints?.[before.endpointId]) {
                    endpoint = stored.cloudSessionEmailEndpoints[before.endpointId];
                }
                return Response.json({ resourceId, revision });
            }
            return Response.json({ error: 'unsupported_action' }, { status: 404 });
        });
        let save: Parameters<NonNullable<React.ComponentProps<typeof ChannelEmailConsent>['registerEmailSave']>>[0] | undefined;
        const registerEmailSave: React.ComponentProps<typeof ChannelEmailConsent>['registerEmailSave'] =
            callback => { save = callback; return () => { if (save === callback) save = undefined; }; };
        const screen = await renderScreen(React.createElement(ChannelEmailConsent, { scope: account.scope, endpoint: before, registerEmailSave }));
        await waitForHomeGovernance(() => {
            const id = state === 'allowed' ? 'withdraw' : state === 'no-Allow' ? 'allow' : 'waiting';
            expect(screen.findByTestId(`channels:email-cloud-consent:${id}`)).toBeTruthy();
        });
        await act(async () => { await save?.({ ...before, endpointId: otherEndpointId, receivingAddress: 'unrelated@example.test' }); });
        expect(writes).toEqual([]);

        const receivingAddress = 'owner@new.example.test';
        await act(async () => { await save?.({ ...before, receivingAddress }); });
        if (state !== 'allowed') {
            expect(writes).toEqual([]);
            expect(account.writes.every(write => write.path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.hostedCredentials.list'])).toBe(true);
            return;
        }
        expect(writes).toHaveLength(1);
        expect(writes[0]?.storedContent).toMatchObject({
            t: 'plain', v: { hostedWorkerConsents: content.hostedWorkerConsents, cloudSessionEmailEndpoints: {
                [before.endpointId]: { mailbox: before.mailbox, receivingAddress },
            } },
        });
        expect(account.writes.some(write => write.path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'])).toBe(false);
    });

    it('grants and withdraws Home Cloud consent from Connected Account detail', async ({ onTestFinished }) => {
        const account = await openAccount();
        const { Modal } = await import('@/modal');
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        const { module: modalHost } = createModalModuleMock({ renderCustomModals: true });
        const show = vi.spyOn(Modal, 'show').mockImplementation(modalHost.Modal.show);
        const hide = vi.spyOn(Modal, 'hide').mockImplementation(modalHost.Modal.hide);
        onTestFinished(() => {
            show.mockRestore();
            hide.mockRestore();
        });
        const ref = { service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' },
            accountId: 'selected-cloud-account' };
        let eligible: { resourceId: string; revision: number; displayName: string; source: 'qualified_connected_account' } | undefined;
        const allows: ReturnType<typeof SharedSavedSecretCreateInputV1Schema.parse>[] = [];
        account.setEffect((path, body) => {
            if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.hostedCredentials.list']) {
                return Response.json({ resources: eligible ? [eligible] : [] });
            }
            if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create']) {
                const input = SharedSavedSecretCreateInputV1Schema.parse(body);
                allows.push(input);
                if (!input.termsAcceptance) return Response.json({ error: 'terms_acceptance_required' }, { status: 403 });
                eligible = { resourceId: input.resourceId, revision: 1, displayName: input.displayName ?? '',
                    source: 'qualified_connected_account' };
                account.materialRow(input.resourceId, 'plain', input.storedContent, 1);
                return Response.json({ resourceId: input.resourceId, revision: 1 });
            }
            if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update']) {
                const input = SharedSavedSecretUpdateInputV1Schema.parse(body);
                eligible = undefined;
                account.materialRow(input.resourceId, 'plain', input.storedContent, 2);
                return Response.json({ resourceId: input.resourceId, revision: 2 });
            }
            return Response.json({ error: 'unsupported_action' }, { status: 404 });
        });
        const screen = await renderScreen(React.createElement(modalHost.ModalProvider, null, React.createElement(QualifiedAccountDetail, {
            serverId: account.scope.serverId, account: ref, serviceLabel: 'Cursor', legacyServiceId: null,
            identity: { email: null, accountId: null }, status: 'connected', machineId: null,
            presentation: { primaryLabel: 'Cursor Cloud', secondaryLabel: 'Cursor', accessibilityLabel: 'Cursor Cloud' },
        })));
        await waitForHomeGovernance(() => expect(screen.findByTestId('qualified-account-detail:home-cloud-consent:allow')).toBeTruthy());
        await screen.pressByTestIdAsync('qualified-account-detail:home-cloud-consent:allow');
        await waitForHomeGovernance(() => expect(allows).toHaveLength(1));
        await waitForHomeGovernance(() => expect(screen.findByTestId('hosted-terms-accept')).toBeTruthy());
        expect(account.resources.size).toBe(0);
        await screen.pressByTestIdAsync('hosted-terms-accept');
        await screen.pressByTestIdAsync('hosted-terms-continue');
        await waitForHomeGovernance(() => expect(screen.findByTestId('qualified-account-detail:home-cloud-consent:withdraw')).toBeTruthy());
        expect(account.writes.find(write => write.path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.hostedCredentials.list'])?.body)
            .toEqual({ purpose: 'cloud_session', ref });
        expect(allows).toHaveLength(2);
        const [draft, allowed] = allows;
        expect(allowed).toEqual({ ...draft, resourceId: allowed?.resourceId, termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } });
        expect(allowed).toMatchObject({ accountGrants: [], teamGrants: [], groupGrants: [],
            storedContent: { t: 'plain', v: { v: 3, source: { ref }, createdForCloudSession: true,
                hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_session' }] } } });
        await screen.pressByTestIdAsync('qualified-account-detail:home-cloud-consent:withdraw');
        await waitForHomeGovernance(() => expect(screen.findByTestId('qualified-account-detail:home-cloud-consent:allow')).toBeTruthy());
        const withdrawal = account.writes.find(write => write.path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update']);
        expect(SharedSavedSecretUpdateInputV1Schema.parse(withdrawal?.body)).toMatchObject({
            resourceId: allowed?.resourceId, expectedRevision: 1, storedContent: { t: 'plain', v: {
                v: 3, source: { ref }, hostedWorkerConsents: [],
            } },
        });
    });

    it('asks to allow an encrypted Account again only after a changed sign-in ended the Allow', async () => {
        const account = await openAccount('e2ee');
        const { ModalProvider } = await import('@/modal');
        const { t } = await import('@/text');
        const { readHomeName } = await import('@/components/plans/alwaysOn/useAlwaysOnLookAfter');
        const ref = { service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' },
            accountId: 'selected-cloud-account' };
        const pin = { resourceId: 'cloud-grant', revision: 3, displayName: 'Cloud Sessions', source: 'qualified_connected_account' };
        let allowed = true;
        account.setEffect(path => path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.hostedCredentials.list']
            ? Response.json({ resources: allowed ? [pin] : [] })
            : Response.json({ error: 'unsupported_action' }, { status: 404 }));
        const detail = (credentialRevision: string) => React.createElement(ModalProvider, null, React.createElement(QualifiedAccountDetail, {
            serverId: account.scope.serverId, account: ref, serviceLabel: 'Cursor', legacyServiceId: null,
            identity: { email: null, accountId: null }, status: 'connected', machineId: null,
            presentation: { primaryLabel: 'Cursor Cloud', secondaryLabel: 'Cursor', accessibilityLabel: 'Cursor Cloud' },
            providerUsageProfile: { ref, credentialRevision, configurationRevision: null, kind: 'token' },
        }));
        const screen = await renderScreen(detail('csr_aaaaaaaaaaaaaaaaaaaaaaaa'));
        await waitForHomeGovernance(() => expect(screen.findByTestId('qualified-account-detail:home-cloud-consent:withdraw')).toBeTruthy());
        expect(screen.findByTestId('qualified-account-detail:home-cloud-consent:allow')).toBeNull();
        allowed = false;
        await screen.update(detail('csr_bbbbbbbbbbbbbbbbbbbbbbbb'));
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('qualified-account-detail:home-cloud-consent:allow')).toBeTruthy();
            expect(screen.findAllByProps({ testID: 'qualified-account-detail:home-cloud-consent',
                subtitle: t('connectedServicesSettings.homeCloudConsentAllowAgain', { home: readHomeName(account.scope.serverId) }) })).not.toHaveLength(0);
        });
    });

    it('offers withdrawal for ambiguous Home Cloud consent without showing it as available', async () => {
        const account = await openAccount();
        const { ModalProvider } = await import('@/modal');
        const { t } = await import('@/text');
        const ref = { service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' },
            accountId: 'legacy-cloud-account' };
        const content = { t: 'plain' as const, v: {
            v: 3 as const, name: 'Cursor connection', kind: 'token' as const,
            source: { kind: 'qualified-connected-account' as const, ref },
            hostedWorkerConsents: [{ service: 'always_on' as const, purpose: 'cloud_session' as const }],
        } };
        const pins = [
            { resourceId: 'cloud-grant-first', revision: 3, displayName: content.v.name, source: 'qualified_connected_account' },
            { resourceId: 'cloud-grant-second', revision: 7, displayName: content.v.name, source: 'qualified_connected_account' },
        ];
        for (const pin of pins) account.materialRow(pin.resourceId, 'plain', content, pin.revision);
        const withdrawn: ReturnType<typeof SharedSavedSecretUpdateInputV1Schema.parse>[] = [];
        account.setEffect((path, body) => {
            if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.hostedCredentials.list']) {
                return Response.json({ resources: pins, cloudSelection: 'ambiguous' });
            }
            if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update']) {
                const input = SharedSavedSecretUpdateInputV1Schema.parse(body);
                withdrawn.push(input);
                return Response.json({ resourceId: input.resourceId, revision: input.expectedRevision + 1 });
            }
            return Response.json({ error: 'unsupported_action' }, { status: 404 });
        });
        const screen = await renderScreen(React.createElement(ModalProvider, null, React.createElement(QualifiedAccountDetail, {
            serverId: account.scope.serverId, account: ref, serviceLabel: 'Cursor', legacyServiceId: null,
            identity: { email: null, accountId: null }, status: 'connected', machineId: null,
            presentation: { primaryLabel: 'Cursor Cloud', secondaryLabel: 'Cursor', accessibilityLabel: 'Cursor Cloud' },
        })));
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('qualified-account-detail:home-cloud-consent:withdraw')).toBeTruthy();
            expect(screen.findAllByProps({
                testID: 'qualified-account-detail:home-cloud-consent', subtitle: t('common.unavailable'),
            })).not.toHaveLength(0);
        });
        await screen.pressByTestIdAsync('qualified-account-detail:home-cloud-consent:withdraw');
        await waitForHomeGovernance(() => expect(screen.findByTestId('qualified-account-detail:home-cloud-consent:allow')).toBeTruthy());
        expect(withdrawn).toMatchObject(pins.map(pin => ({
            resourceId: pin.resourceId, expectedRevision: pin.revision,
            storedContent: { t: 'plain', v: { source: { ref }, hostedWorkerConsents: [] } },
        })));
    });

    it('keeps the closed create refusal through the full transaction', async () => {
        const account = await openAccount();
        const draft = { id: 'refused-create', name: 'Synthetic', kind: 'token' as const,
            encryptedValue: { _isSecretValue: true as const, value: 'synthetic' }, createdAt: 1, updatedAt: 1 };
        const record = ProfileRecordV1Schema.parse({ v: 1, id: 'refused-profile', enabled: true, promptStack: [],
            definition: { kind: 'legacy', profile: { id: 'refused-profile', name: 'Profile', environmentVariables: [], createdAt: 1, updatedAt: 1 } },
            secretBindings: {} });
        account.rows.push({ id: record.id, revision: 2, content: { t: 'plain', v: record } });
        account.setEffect(() => Response.json({ error: 'account_mode_mismatch' }, { status: 409 }));
        const { createSavedSecretResourcesWithCatalogMutation } = await import('./savedSecretResourceOperations');
        const result = await createSavedSecretResourcesWithCatalogMutation({ scope: account.scope, referenceScope: 'full', resources: [draft],
            mutateCatalogs: ({ rawSettings, catalogs, resourceRefs }) => ({ settings: rawSettings,
                catalogs: { ...catalogs, profileRecords: catalogs.profileRecords.map(current => ({ ...current,
                    secretBindings: { TOKEN: resourceRefs.get(draft.id)! } })) } }) });
        expect(account.writes.map(write => write.path)).toEqual([SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']]);
        expect(result).toMatchObject({ ok: false, failure: { code: 'account_mode_mismatch' } });
        expect(account.resources.size).toBe(0);
    });

    it.each(['plain', 'e2ee'] as const)('bulk vault links prepare external resources in one Home transaction: %s', async mode => {
        const account = await openAccount(mode);
        const source = { kind: 'external' as const, contribution: { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' },
            account: 'vault-account', reference: 'op://vault/item/field' };
        const drafts = ['vault-one', 'vault-two'].map(id => ({ id, name: id, kind: 'token' as const, source }));
        account.setEffect(async (path, body) => {
            expect(path).toBe(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']);
            const input = SharedSavedSecretPromoteInputV1Schema.parse(body);
            for (const resource of [input, ...(input.additionalSavedSecretResources ?? [])]) {
                const encryption = getSyncSingleton().encryption;
                const envelope = resource.keyEnvelopes?.[0];
                const key = envelope && encryption ? await encryption.decryptEncryptionKey(envelope.encryptedDataKey, { ...account.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive' }) : undefined;
                let content;
                if (mode === 'plain') {
                    content = openSavedSecretResourceStoredContentV1({ resourceId: resource.resourceId, mode,
                        storedContent: resource.storedContent });
                } else {
                    if (!key || !encryption) throw new Error('Expected encrypted fixture material key');
                    const ownerKeys = await encryption.readSavedSecretOwnerKeys(undefined, false);
                    expect(ownerKeys[0] && recognizesOwnedSavedSecretIdV1(ownerKeys[0], resource.resourceId)).toBe(true);
                    content = openSavedSecretResourceStoredContentV1({ resourceId: resource.resourceId, mode,
                        storedContent: resource.storedContent, resourceDataKey: key, ownerKeys });
                }
                expect(content).toMatchObject({ v: 2, source });
                account.materialRow(resource.resourceId, mode, resource.storedContent, 1, key ?? undefined);
            }
            return Response.json({ resourceId: input.resourceId, settingsVersion: 7 });
        });
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        try {
            const { createSavedSecretResourcesWithCatalogMutationInContext } = await import('./savedSecretResourceOperations');
            const result = await createSavedSecretResourcesWithCatalogMutationInContext(context, {
                scope: account.scope, referenceScope: 'resources', resources: drafts,
            });
            expect(result).toMatchObject({ ok: true });
            if (result.ok) expect([...result.resourceRefs.keys()]).toEqual(['vault-one', 'vault-two']);
            expect(account.resources.size).toBe(2);
            expect(account.writes).toHaveLength(1);
            expect(account.raw.secrets).toBeUndefined();
        } finally { context.dispose(); }
    });

    it.each(['stored', 'locked', 'native-missing', 'shared', 'external', 'passkey'] as const)('vault export converts the original resource only after successful native store (%s)', async scenario => {
        const account = await openAccount();
        const resourceId = 'exportable-resource';
        const stored = scenario === 'stored' || scenario === 'shared';
        const nonInline = scenario === 'external' || scenario === 'passkey';
        const originalContent: SavedSecretResourceContentV1 = scenario === 'external' ? { v: 2, name: 'Existing source', kind: 'other',
            source: { kind: 'external', contribution: { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' },
                account: 'vault-account', reference: 'op://vault/item/password' } }
            : scenario === 'passkey' ? { v: 2, name: 'Existing source', kind: 'other',
                source: { kind: 'passkey', rpId: 'example.com', credentialId: 'AQID', userHandle: 'BAUG',
                    privateKey: 'cHJpdmF0ZS1wYXNza2V5LWtleS1tYXRlcmlhbA==', algorithm: -7, signCount: 0,
                    backupEligibility: true, backupState: true } }
            : { v: 1, name: 'Account API token', kind: 'token', value: 'vault-export-private-marker' };
        const original = account.materialRow(resourceId, 'plain', sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
            content: originalContent }), 3);
        account.resources.set(resourceId, { ...original, entry: { ...original.entry,
            audience: { accounts: [], teams: scenario === 'shared' ? [{ kind: 'team', teamId: 'team', name: 'Team' }] : [], groups: [] } } });
        if (!vaultSocket) throw new Error('Expected socket boundary');
        const operands: unknown[] = [];
        vaultRpc = async (event, raw: unknown) => {
            if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
            expect(raw).toMatchObject({ method: 'vault-machine:daemon.secrets.source.invoke.v1' });
            operands.push(Reflect.get(raw as object, 'params'));
            return { ok: true, result: stored ? { ok: true, account: 'vault-account', reference: 'op://vault/new/password' }
                : scenario === 'native-missing' ? { ok: false, code: 'native_unavailable', repair: 'install' }
                : { ok: false, code: 'authentication_required', repair: 'unlock' } };
        };
        configureVaultRpc(vaultSocket);
        account.setEffect((path, body) => {
            expect(path).toBe(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update']);
            const input = SharedSavedSecretUpdateInputV1Schema.parse(body);
            expect(input.expectedRevision).toBe(3);
            account.materialRow(input.resourceId, 'plain', input.storedContent!, 4);
            return Response.json({ resourceId: input.resourceId, revision: 4 });
        });
        const hook = await renderHook(() => useSavedSecretCatalog({ scope: account.scope, includeMaterial: false }));
        try {
            const outcome = await hook.getCurrent().exportResourcesToVault({
                target: { contribution: { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' },
                    account: 'vault-account', vaultId: 'vault', machineId: 'vault-machine' },
                secrets: [{ secretId: resourceId, expectedUpdatedAt: 3 }],
            });
            expect(outcome.kind).toBe('succeeded');
            if (outcome.kind !== 'succeeded') throw new Error('Expected per-item results');
            const result = outcome.value;
            expect(result.results).toEqual([stored ? { secretId: resourceId,
                secretRef: `happier:shared-secret:v1:${resourceId}`, status: 'exported', updatedAt: 4 }
                : { secretId: resourceId, secretRef: `happier:shared-secret:v1:${resourceId}`,
                    status: 'failed', ...(nonInline ? { code: 'unsupported_source' }
                        : scenario === 'native-missing' ? { code: 'native_unavailable', repair: 'install' }
                        : { code: 'authentication_required', repair: 'unlock' }) }]);
            expect(operands).toHaveLength(nonInline ? 0 : 1);
            if (!nonInline) expect(operands[0]).toMatchObject({ operation: 'store', value: 'vault-export-private-marker', title: 'Account API token' });
            expect(account.writes).toHaveLength(stored ? 1 : 0);
            expect(account.materialReadPaths.every(path => path.includes('resourceId=exportable-resource'))).toBe(true);
            const row = account.resources.get(resourceId)!;
            if (!('resourceId' in row)) throw new Error('Expected material');
            const content = openSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', storedContent: row.storedContent! });
            expect(content).toMatchObject(stored ? { v: 2, source: { kind: 'external', reference: 'op://vault/new/password' } }
                : originalContent);
            expect(JSON.stringify(result)).not.toContain('vault-export-private-marker');
        } finally { await hook.unmount(); }
    });

    it.each([false, true])('personal list retains linked vault metadata without acquiring values or opening inline resources; corrupt row=%s', async corruptRow => {
        const account = await openAccount();
        const source = { kind: 'external' as const, contribution: { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' },
            account: 'vault-account', reference: 'op://vault/item/password', metadata: { vault: { id: 'vault', name: 'Private' },
                item: { id: 'item', title: 'Example' }, field: { id: 'password', title: 'Password', kind: 'password' } } };
        const linked = account.materialRow('linked', 'plain', sealSavedSecretResourceStoredContentV1({ resourceId: 'linked', mode: 'plain',
            content: { v: 2, name: 'Example / Password', kind: 'password', source } }), 3);
        account.resources.set('linked', { ...linked, entry: { ...linked.entry, storage: { kind: 'external', provider: source.contribution } } });
        account.materialRow('inline', 'plain', sealSavedSecretResourceStoredContentV1({ resourceId: 'inline', mode: 'plain',
            content: { v: 1, name: 'Inline', kind: 'token', value: 'never-return-inline-marker' } }), 3);
        if (corruptRow) account.resources.set('opaque-row-id', { entry: {
            materialStatus: 'resource_corrupt', relationship: 'owner',
            repair: { kind: 'delete_resource', resourceId: 'opaque-row-id', expectedRevision: -3 },
        } });
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        try {
            const execute = createUiPersonalSavedSecretActionExecute(context, createHomeDomainActionExecutorForScope(account.scope));
            const result = await execute({ actionId: 'secrets.list', input: {}, context: { surface: 'ui' } });
            expect(result).toMatchObject({ secrets: [ { secretId: 'linked', source }, { secretId: 'inline' } ] });
            expect(JSON.stringify(result)).not.toContain('never-return-inline-marker');
            expect(account.materialReadPaths).toHaveLength(1);
            expect(account.materialReadPaths[0]).toContain('resourceId=linked');
            expect(account.writes).toHaveLength(0);
        } finally { context.dispose(); }
    });

    it.each([{ surface: 'ui', authority: 'present_user' }, agentCaller] as const)(
        'ordinary Saved Secret list leaves older Settings alone ($surface)', async caller => {
        const older = { id: 'agent-old-key', name: 'Old key', kind: 'token' as const,
            encryptedValue: { _isSecretValue: true as const, value: 'made-up-old-value' }, createdAt: 1, updatedAt: 2 };
        const account = await openAccount();
        account.raw = { ...account.raw, secrets: [older] };
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        try {
            const execute = createUiPersonalSavedSecretActionExecute(context, createHomeDomainActionExecutorForScope(account.scope));
            const result = await execute({ actionId: 'secrets.list', input: {}, context: { ...caller } });
            expect(result).toEqual({ sources: [], secrets: [] });
            expect(account.raw.secrets).toEqual([older]);
            expect(account.writes).toEqual([]);
            expect(account.artifacts).toHaveLength(0);
        } finally { context.dispose(); }
    });

    it.each(['plain', 'e2ee'] as const)('personal list reads external descriptors in one ordered parallel wave: %s', async mode => {
        const account = await openAccount(mode);
        const source = { kind: 'external' as const, contribution: { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' },
            account: 'vault-account', reference: 'op://vault/item/password' };
        for (const id of ['first', 'second']) {
            const content = { v: 2, name: id, kind: 'password', source } as const;
            const key = new Uint8Array(32).fill(7);
            const storedContent = mode === 'plain'
                ? sealSavedSecretResourceStoredContentV1({ resourceId: id, mode, content })
                : sealSavedSecretResourceStoredContentV1({ resourceId: id, mode, content, resourceDataKey: key, randomBytes: tweetnacl.randomBytes });
            const row = account.materialRow(id, mode, storedContent, 3, mode === 'e2ee' ? key : undefined);
            account.resources.set(id, { ...row, entry: { ...row.entry, storage: { kind: 'external', provider: source.contribution } } });
        }
        const gates = [createDeferred<void>(), createDeferred<void>()];
        let dispatched = 0;
        account.setBeforeMaterialRead(() => gates[dispatched++]!.promise);
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        const controller = new AbortController();
        const execute = createUiPersonalSavedSecretActionExecute(context, createHomeDomainActionExecutorForScope(account.scope));
        const listing = execute({ actionId: 'secrets.list', input: {}, context: { surface: 'ui', signal: controller.signal } });
        try {
            await vi.waitFor(() => expect(dispatched).toBe(2));
            gates[1]!.resolve();
            gates[0]!.resolve();
            expect(await listing).toMatchObject({ secrets: [{ secretId: 'first', source }, { secretId: 'second', source }] });
            expect(account.materialReadPaths).toHaveLength(2);
            expect(account.materialReadPaths.every(path => path.includes('expectedRevision=3'))).toBe(true);
            account.setBeforeMaterialRead(undefined);
            account.setMaterialReadStatus(503);
            const unavailable = await execute({ actionId: 'secrets.list', input: {}, context: { surface: 'ui' } });
            expect(unavailable)
                .toMatchObject({ secrets: [{ secretId: 'first', secretRef: 'happier:shared-secret:v1:first', name: 'first', kind: 'password', updatedAt: 3 },
                    { secretId: 'second', secretRef: 'happier:shared-secret:v1:second', name: 'second', kind: 'password', updatedAt: 3 }] });
            expect(JSON.stringify(unavailable)).not.toContain('op://');
        } finally {
            gates.forEach(gate => gate.resolve());
            await listing;
            context.dispose();
        }
    });

    it('vault fields retain missing-tool recovery through the list Action and Retry reads the same draft', async () => {
        const account = await openAccount();
        if (!vaultSocket) throw new Error('Expected socket boundary');
        let installed = false;
        vaultRpc = async (event, raw: unknown) => {
            if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
            expect(raw).toMatchObject({ method: 'vault-machine:daemon.secrets.source.invoke.v1',
                params: { operation: 'list', source: { account: 'unconfigured.invalid' } } });
            return { ok: true, result: installed ? { ok: true, vaults: [{ id: 'private', name: 'Private' }], fields: [] }
                : { ok: false, code: 'native_unavailable', repair: 'install' } };
        };
        configureVaultRpc(vaultSocket);
        const { SavedSecretVaultFields, useSavedSecretVaultChoice } = await import('@/components/secrets/vault/SavedSecretVaultFields');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const { t } = await import('@/text');
        const source = { key: 'happier.secret-source.onepassword/onepassword', title: '1Password',
            contribution: { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' },
            capabilities: { list: true as const }, machineIds: ['vault-machine'] };
        function VaultFields() {
            const choice = useSavedSecretVaultChoice({ scope: account.scope, source });
            return React.createElement(SavedSecretVaultFields, { choice, provider: source.title, testID: 'vault' });
        }
        const screen = await renderScreen(React.createElement(VaultFields));
        await act(async () => screen.changeTextByTestId('vault-account', 'unconfigured.invalid'));
        await screen.pressByTestIdAsync('vault-show');
        await vi.waitFor(() => expect(screen.root.findByType(SurfaceStateCard).props).toMatchObject({
            diagnosticCode: 'native_unavailable', title: t('secretsSettings.vaultInstall', { provider: source.title }),
        }));
        expect(screen.root.findByType(SurfaceStateCard).props.diagnosticDetail).toContain('native_unavailable');
        expect(screen.root.findByType(SurfaceStateCard).props.diagnosticDetail).toMatch(/[a-f\d]{8}-[a-f\d]{4}/i);
        installed = true;
        const retry = screen.root.findByType(SurfaceStateCard).props.action;
        if (!retry) throw new Error('The unavailable vault must offer its retry action');
        await act(async () => { await retry.onPress(); });
        await vi.waitFor(() => expect(screen.findByTestId('vault-vault-only')).not.toBeNull());
        expect(screen.findByTestId('vault-account')?.props.value).toBe('unconfigured.invalid');
        expect(screen.getTextContent()).toContain('Private');
    });

    it.each([
        { code: 'authentication_required', repair: 'unlock' },
        { code: 'native_unavailable', repair: 'install' },
    ] as const)('vault picker loads only while open and distinguishes pending, empty, $repair repair and populated metadata', async failure => {
        const account = await openAccount();
        if (!vaultSocket) throw new Error('Expected socket boundary');
        let pending = createDeferred<unknown>();
        let reads = 0;
        vaultRpc = async (event, raw: unknown) => {
            if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
            expect(raw).toMatchObject({ method: 'vault-machine:daemon.secrets.source.invoke.v1', params: { operation: 'list' } });
            reads += 1;
            return { ok: true, result: await pending.promise };
        };
        configureVaultRpc(vaultSocket);
        const { useSavedSecretVaultPicker } = await import('@/components/secrets/useSavedSecretVaultPicker');
        const source = { contribution: { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' },
            account: 'vault-account', machineId: 'vault-machine' };
        const hook = await renderHook((active: boolean) => useSavedSecretVaultPicker({ scope: account.scope, source, active }),
            { initialProps: false });
        expect(hook.getCurrent().state.status).toBe('idle');
        expect(reads).toBe(0);
        await hook.rerender(true);
        await vi.waitFor(() => expect(reads).toBe(1));
        expect(hook.getCurrent().state.status).toBe('loading');
        await act(async () => { pending.resolve({ ok: true, fields: [] }); });
        await vi.waitFor(() => expect(hook.getCurrent().state.status).toBe('empty'));
        pending = createDeferred<unknown>();
        await act(async () => { hook.getCurrent().reload(); });
        await vi.waitFor(() => expect(reads).toBe(2));
        await act(async () => { pending.resolve({ ok: false, ...failure }); });
        await vi.waitFor(() => expect(hook.getCurrent().state).toMatchObject({ status: 'unavailable', ...failure }));
        pending = createDeferred<unknown>();
        await act(async () => { hook.getCurrent().reload(); });
        await vi.waitFor(() => expect(reads).toBe(3));
        const field = { account: 'vault-account', reference: 'op://vault/item/password', vault: { id: 'vault', name: 'Private' },
            item: { id: 'item', title: 'Example' }, field: { id: 'password', title: 'Password', kind: 'password' } };
        await act(async () => { pending.resolve({ ok: true, fields: [field] }); });
        await vi.waitFor(() => expect(hook.getCurrent().state).toMatchObject({ status: 'ready', fields: [field], vaults: [field.vault] }));
        pending = createDeferred<unknown>();
        await act(async () => { hook.getCurrent().reload(); });
        await vi.waitFor(() => expect(reads).toBe(4));
        expect(hook.getCurrent().state).toMatchObject({ status: 'loading', fields: [field], vaults: [field.vault] });
        await hook.rerender(false);
        expect(hook.getCurrent().state.status).toBe('idle');
        await act(async () => { pending.resolve({ ok: true, fields: [field] }); });
        expect(hook.getCurrent().state.status).toBe('idle');
        expect(reads).toBe(4);
        await hook.unmount();
    });

    it.each(['plain', 'e2ee'] as const)('vault picker offers an empty vault for saving through the real list Action: %s', async mode => {
        const account = await openAccount(mode, { encryptedVaultMachine: mode === 'e2ee' });
        if (!vaultSocket) throw new Error('Expected socket boundary');
        const vaults = [{ id: 'empty-vault', name: 'Empty' }];
        let reads = 0;
        vaultRpc = async (event, raw: unknown) => {
            if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
            if (!raw || typeof raw !== 'object' || !('method' in raw) || typeof raw.method !== 'string' || !('params' in raw))
                throw new Error('Expected socket RPC request');
            expect(raw.method).toBe('vault-machine:daemon.secrets.source.invoke.v1');
            reads += 1;
            if (mode === 'e2ee') {
                const cipher = getSyncSingleton().encryption?.getMachineEncryption('vault-machine');
                if (!cipher) throw new Error('Expected encrypted Machine');
                const codec = { mode: 'e2ee' as const, cipher };
                const request = await socketRpcCodec.decodeRequestParams(codec, raw.params, raw.method);
                expect(request.params).toMatchObject({ operation: 'list' });
                return { ok: true, result: await socketRpcCodec.encodeResponse(codec, { ok: true, vaults, fields: [] }, request.callId) };
            }
            expect(raw.params).toMatchObject({ operation: 'list' });
            return { ok: true, result: { ok: true, vaults, fields: [] } };
        };
        configureVaultRpc(vaultSocket);
        const { useSavedSecretVaultPicker } = await import('@/components/secrets/useSavedSecretVaultPicker');
        const source = { contribution: { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' },
            account: 'vault-account', machineId: 'vault-machine' };
        const hook = await renderHook(() => useSavedSecretVaultPicker({ scope: account.scope, source, active: true }));
        await vi.waitFor(() => expect(hook.getCurrent().state).toMatchObject({ status: 'ready', vaults, fields: [] }));
        expect(reads).toBe(1);
        expect(account.writes).toEqual([]);
        await hook.unmount();
    });

    it('tests a linked vault connection only on explicit Settings presses through the Machine route', async () => {
        const account = await openAccount();
        const resourceId = 'verify-linked';
        const contribution = { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' };
        const reference = 'op://private-vault/private-item/private-field';
        const row = account.materialRow(resourceId, 'plain', sealSavedSecretResourceStoredContentV1({
            resourceId, mode: 'plain', content: { v: 2, name: 'Linked fixture', kind: 'token',
                source: { kind: 'external', contribution, account: 'work', reference } },
        }));
        account.resources.set(resourceId, { ...row, entry: { ...row.entry, storage: { kind: 'external', provider: contribution } } });
        if (!vaultSocket) throw new Error('Expected Socket boundary');
        const requests: unknown[] = [];
        vaultRpc = async (event, raw) => {
            if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
            requests.push(raw);
            return { ok: true, result: requests.length === 1
                ? { ok: false, code: 'authentication_required', repair: 'unlock' }
                : { ok: true, scope: 'vault' } };
        };
        configureVaultRpc(vaultSocket);
        const source = { key: `${contribution.pluginId}/${contribution.localId}`, contribution, title: '1Password',
            machineIds: ['vault-machine'], capabilities: { list: true as const, verify: true as const } };
        const { useSavedSecretVaultChoice } = await import('@/components/secrets/vault/SavedSecretVaultFields');
        const picker = await renderHook(() => useSavedSecretVaultChoice({ scope: account.scope, source }));
        await flushHookEffects();
        expect(requests).toEqual([]);
        await picker.unmount();

        const { SavedSecretConnectionTest } = await import('@/components/settings/secrets/SavedSecretConnectionTest');
        const testID = 'linked-vault-test';
        const screen = await renderScreen(React.createElement(SavedSecretConnectionTest, { scope: account.scope, source,
            subject: { kind: 'saved', secretId: resourceId, revision: 3 }, testID }));
        expect(requests).toEqual([]);
        await screen.pressByTestIdAsync(testID);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('secretsSettings.vaultUnlock'));
        await screen.pressByTestIdAsync(testID);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('secretsSettings.vaultAccessVerified'));
        const request = { method: 'vault-machine:daemon.secrets.source.invoke.v1', params: {
            operation: 'verify', source: { contribution, account: 'work', reference }, accountEncryptionMode: 'plain',
        } };
        expect(requests).toMatchObject([request, request]);
        expect(screen.getTextContent()).not.toContain('private-vault');
        expect(account.writes).toEqual([]);
    });

    it('tests a typed source account only on an explicit Settings press, and offers no test where the vault lists its items', async () => {
        const account = await openAccount();
        const pluginId = 'happier.secret-source.onepassword';
        const contribution = { pluginId, localId: 'onepassword' };
        const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
        const offerSource = (capabilities: Readonly<{ list?: true; verify: true }>, availabilityCursor: number) => replacePluginAccountAvailabilityProjection({ scope: account.scope, snapshot: {
            availabilityCursor, intentReads: [], snapshots: [], materializations: [{
                serverIdentityId: account.scope.serverId, machineId: 'vault-machine', materializationId: 'configured-source',
                pluginId, version: '0.0.0', sourceClass: 'localPath', portableRelease: false,
                uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1,
                declaredManifest: PluginManifestV2LoadSchema.parse({ schemaVersion: 2, id: pluginId, version: '0.0.0', displayName: 'Vault',
                    engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: { secretSources: [
                        { id: contribution.localId, title: 'Vault', capabilities },
                    ] } }),
            }],
        } });
        offerSource({ verify: true }, 1);
        if (!vaultSocket) throw new Error('Expected Socket boundary');
        const requests: unknown[] = [];
        vaultRpc = async (event, raw) => {
            if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
            requests.push(raw);
            return { ok: true, result: { ok: true, scope: 'account' } };
        };
        configureVaultRpc(vaultSocket);
        const screen = await renderScreen(React.createElement(SavedSecretCreateEditor, {
            scope: account.scope, enableSourceConnectionTest: true, approvalPending: false,
            onCreatePersonal: async () => null, onLinkVault: async () => { throw new Error('Verification must not link'); },
            requestApproval: () => { throw new Error('Verification must not request approval'); }, onCreated: () => {},
        }));
        await screen.pressByTestIdAsync(`saved-secret-create-origin:${pluginId}/onepassword`);
        expect(requests).toEqual([]);
        screen.changeTextByTestId('saved-secret-create-link-account', ' work ');
        await flushHookEffects();
        expect(requests).toEqual([]);
        const testId = 'saved-secret-create-test-connection';
        await screen.pressByTestIdAsync(testId);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('secretsSettings.vaultAccountVerified'));
        expect(requests).toMatchObject([{ method: 'vault-machine:daemon.secrets.source.invoke.v1',
            params: { operation: 'verify', source: { contribution, account: 'work' }, accountEncryptionMode: 'plain' } }]);
        expect(requests[0]).not.toMatchObject({ params: { source: { vaultId: expect.anything() } } });
        screen.changeTextByTestId('saved-secret-create-link-account', 'other');
        await flushHookEffects();
        expect(screen.getTextContent()).not.toContain('secretsSettings.vaultAccountVerified');
        expect(requests).toHaveLength(1);

        // The found items are the answer: no second "Not checked yet" stands below them.
        await act(async () => offerSource({ list: true, verify: true }, 2));
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret-create-vault-account')).toBeTruthy());
        expect(screen.findByTestId(testId)).toBeNull();
        expect(account.materialReadPaths).toEqual([]);
        expect(account.writes).toEqual([]);
    });

    it.each([
        { status: 'unavailable', result: { ok: false, code: 'forbidden' } },
        { status: 'empty', result: { ok: true, fields: [] } },
        { status: 'vault-only', result: { ok: true, fields: [], vaults: [{ id: 'empty', name: 'Empty' }] } },
    ])('links a typed reference in Credentials when the list is $status', async ({ status, result }) => {
        const account = await openAccount();
        const contribution = { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' };
        const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
        replacePluginAccountAvailabilityProjection({ scope: account.scope, snapshot: {
            availabilityCursor: 1, intentReads: [], snapshots: [], materializations: [{
                serverIdentityId: account.scope.serverId, machineId: 'vault-machine', materializationId: 'manual-reference-vault',
                pluginId: contribution.pluginId, version: '0.0.0', sourceClass: 'localPath', portableRelease: false,
                uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1,
                declaredManifest: PluginManifestV2LoadSchema.parse({ schemaVersion: 2, id: contribution.pluginId,
                    version: '0.0.0', displayName: 'Vault', engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 },
                    contributes: { secretSources: [{ id: contribution.localId, title: 'Vault', capabilities: { list: true } }] } }),
            }],
        } });
        if (!vaultSocket) throw new Error('Expected Socket boundary');
        const nativeRequests: unknown[] = [];
        vaultRpc = async (event, raw) => {
            if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
            nativeRequests.push(raw);
            return { ok: true, result };
        };
        configureVaultRpc(vaultSocket);
        account.setEffect((path, body) => {
            if (path !== SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create']) {
                return Response.json({ error: 'not_found' }, { status: 404 });
            }
            const input = SharedSavedSecretCreateInputV1Schema.parse(body);
            account.materialRow(input.resourceId, 'plain', input.storedContent, 1);
            return Response.json({ resourceId: input.resourceId, revision: 1 });
        });
        const hook = await renderHook(() => useSavedSecretCatalog({ scope: account.scope, includeMaterial: false }));
        const catalog = hook.getCurrent();
        const onCreated = vi.fn();
        let refusal: unknown;
        const screen = await renderScreen(React.createElement(SavedSecretCreateEditor, {
            scope: account.scope, onLinkVault: catalog.linkVaultItems,
            onCreatePersonal: async (input, approval) => catalog.personalMutations.create(input, approval).catch(cause => {
                refusal = cause;
                throw cause;
            }),
            approvalPending: false, requestApproval: vi.fn(), onCreated,
        }));
        await screen.pressByTestIdAsync(`saved-secret-create-origin:${contribution.pluginId}/${contribution.localId}`);
        screen.changeTextByTestId('saved-secret-create-vault-account', 'work');
        await flushHookEffects();
        await screen.pressByTestIdAsync('saved-secret-create-vault-show');
        await vi.waitFor(() => expect(screen.findByTestId(`saved-secret-create-vault-${status}`)).toBeTruthy());
        const reference = 'op://private/signing/token';
        expect(screen.findByTestId('saved-secret-create-link-reference')).toBeTruthy();
        screen.changeTextByTestId('saved-secret-create-link-reference', reference);
        screen.changeTextByTestId('saved-secret-create-name', 'Signing token');
        await flushHookEffects();
        expect(screen.findByTestId('saved-secret-create-submit')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('saved-secret-create-submit');
        await vi.waitFor(() => {
            if (refusal) throw refusal;
            expect(onCreated).toHaveBeenCalledWith(expect.any(String), 'personal');
        });
        expect([...account.resources.values()]).toMatchObject([{ storedContent: { t: 'plain', v: {
            v: 2, name: 'Signing token', source: { kind: 'external', contribution, account: 'work', reference },
        } } }]);
        expect(nativeRequests).toMatchObject([{ params: { operation: 'list', source: { account: 'work' } } }]);
        await hook.unmount();
    });

    it.each([
        ['uses the refreshed vault choice to link Saved Secrets', 'link'],
        ['uses the refreshed vault choice to move Saved Secrets', 'move'],
        ['an approved link leaves a replacement Saved Secret editor open', 'replace'],
        ['does not link a replacement when the manually checked sole Vault item vanishes', 'removedItem'],
    ] as const)('%s', async (_title, operation) => {
        const surface = operation === 'move' ? 'move' : 'link';
        const account = await openAccount('plain', { ask: true });
        const contribution = { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' };
        const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
        replacePluginAccountAvailabilityProjection({ scope: account.scope, snapshot: {
            availabilityCursor: 1, intentReads: [], snapshots: [], materializations: [{
                serverIdentityId: account.scope.serverId, machineId: 'vault-machine', materializationId: 'manual-reference-vault',
                pluginId: contribution.pluginId, version: '0.0.0', sourceClass: 'localPath', portableRelease: false,
                uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1,
                declaredManifest: PluginManifestV2LoadSchema.parse({ schemaVersion: 2, id: contribution.pluginId,
                    version: '0.0.0', displayName: 'Vault', engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 },
                    contributes: { secretSources: [{ id: contribution.localId, title: 'Vault', capabilities: { list: true, store: true } }] } }),
            }],
        } });
        if (!vaultSocket) throw new Error('Expected Socket boundary');
        let refresh: ReturnType<typeof createDeferred<unknown>> | undefined;
        let itemIds = operation === 'removedItem' ? ['first'] : ['first', 'second'];
        vaultRpc = async (event, raw) => {
            if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
            const { params } = raw as { params: { operation: 'list'; source: { account: string; vaultsOnly?: true } } | { operation: 'store' } };
            if (params.operation === 'store') return { ok: true, result: { ok: true,
                account: 'work', reference: 'op://private/moved/password' } };
            const vaultAccount = params.source.account;
            if (refresh) return refresh.promise;
            if (surface === 'move') expect(params.source.vaultsOnly).toBe(true);
            if (params.source.vaultsOnly) {
                return { ok: true, result: { ok: true, vaults: [{ id: 'private', name: vaultAccount }], fields: [] } };
            }
            return { ok: true, result: { ok: true, fields: itemIds.map(id => ({
                account: vaultAccount, reference: `op://private/${id}/password`, vault: { id: 'private', name: vaultAccount },
                item: { id, title: `${vaultAccount} ${id}` }, field: { id: 'password', title: 'Password', kind: 'password' },
            })) } };
        };
        configureVaultRpc(vaultSocket);
        const { useSavedSecretSources } = await import('@/components/secrets/vault/useSavedSecretSources');
        const hook = await renderHook(() => ({
            source: useSavedSecretSources(account.scope, true)[0],
            catalog: useSavedSecretCatalog({ scope: account.scope, includeMaterial: false }),
        }));
        const { source, catalog } = hook.getCurrent();
        if (!source) throw new Error('Expected installed vault source');
        const { Modal } = await import('@/modal');
        const onCreated = vi.fn();
        const linkReturned = createDeferred<void>();
        const editorProps: React.ComponentProps<typeof SavedSecretCreateEditor> = {
            scope: account.scope, onCreatePersonal: catalog.personalMutations.create,
            onLinkVault: async (...args) => {
                try { return await catalog.linkVaultItems(...args); }
                finally { linkReturned.resolve(); }
            },
            approvalPending: false, requestApproval: vi.fn(), onCreated,
        };
        let screen: Awaited<ReturnType<typeof renderScreen>>;
        if (surface === 'link') {
            screen = await renderScreen(React.createElement(SavedSecretCreateEditor, editorProps));
            await screen.pressByTestIdAsync(`saved-secret-create-origin:${source.key}`);
        } else {
            const row = account.materialRow('move-secret', 'plain', sealSavedSecretResourceStoredContentV1({
                resourceId: 'move-secret', mode: 'plain', content: { v: 1, name: 'Move secret', kind: 'token', value: 'synthetic' },
            }), 3);
            account.resources.set('move-secret', { ...row, entry: { ...row.entry,
                audience: { accounts: [], teams: [], groups: [] } } });
            const { presentSavedSecretVaultExportSheet } = await import('@/components/secrets/vault/SavedSecretVaultExportSheet');
            const show = vi.spyOn(Modal, 'show');
            presentSavedSecretVaultExportSheet({ scope: account.scope, source, candidates: [row.entry], initialRef: row.entry.ref,
                exportResources: catalog.exportResourcesToVault, requestApproval: vi.fn(), onSettled: vi.fn() });
            const modal = show.mock.calls.at(-1)?.[0];
            show.mockRestore();
            if (!modal) throw new Error('Expected export modal');
            screen = await renderScreen(React.createElement(modal.component, { ...modal.props, onClose: vi.fn() }));
        }

        const prefix = surface === 'link' ? 'saved-secret-create-vault' : 'saved-secret-export-vault';
        const submit = surface === 'link' ? 'saved-secret-create-submit' : 'saved-secret-export:confirm';
        const firstItem = `${prefix}-items-item:first`;
        const showAccount = async (name: string) => {
            screen.changeTextByTestId(`${prefix}-account`, name);
            await flushHookEffects();
            await screen.pressByTestIdAsync(`${prefix}-show`);
            await vi.waitFor(() => expect(screen.findByTestId(submit)?.props.disabled).toBe(false));
        };
        await showAccount('work');
        if (operation === 'link') {
            await screen.pressByTestIdAsync('saved-secret-create-vault-mode:new');
            await vi.waitFor(() => expect(screen.findByTestId(`${prefix}-vault-only`)).toBeTruthy());
            await screen.pressByTestIdAsync('saved-secret-create-vault-mode:existing');
            await vi.waitFor(() => expect(screen.findByTestId(firstItem)).toBeTruthy());
        }
        if (operation === 'removedItem') {
            try {
                const allItems = `${prefix}-items-all`;
                const secondItem = `${prefix}-items-item:second`;
                await screen.pressByTestIdAsync(allItems);
                expect(screen.findByTestId(firstItem)?.props.accessibilityState.checked).toBe(false);
                expect(screen.findByTestId(submit)?.props.disabled).toBe(true);
                await screen.pressByTestIdAsync(firstItem);
                expect(screen.findByTestId(firstItem)?.props.accessibilityState.checked).toBe(true);
                expect(screen.findByTestId(allItems)?.props.accessibilityState.checked).toBe(true);
                expect(screen.findByTestId(submit)?.props.disabled).toBe(false);

                itemIds = ['second'];
                const { invokeTestInstanceHandler } = await import('@/dev/testkit/render/renderScreen');
                await act(async () => {
                    invokeTestInstanceHandler(screen.findByTestId(`${prefix}-account`), 'onSubmitEditing');
                });
                await vi.waitFor(() => {
                    expect(screen.findByTestId(firstItem)).toBeNull();
                    expect(screen.findByTestId(secondItem)).toBeTruthy();
                });
                expect(screen.findByTestId(secondItem)?.props.accessibilityState.checked).toBe(false);
                expect(screen.findByTestId(submit)?.props.disabled).toBe(true);
                expect(account.resources.size).toBe(0);
                expect(account.writes).toEqual([]);
            } finally {
                await screen.unmount();
                await hook.unmount();
            }
            return;
        }
        if (surface === 'link') {
            await screen.pressByTestIdAsync(firstItem);
            expect(screen.findByTestId(firstItem)?.props.accessibilityState.checked).toBe(false);
        }

        if (operation !== 'replace') {
            refresh = createDeferred<unknown>();
            const { invokeTestInstanceHandler } = await import('@/dev/testkit/render/renderScreen');
            await act(async () => {
                invokeTestInstanceHandler(screen.findByTestId(`${prefix}-account`), 'onSubmitEditing');
            });
            await vi.waitFor(() => expect(screen.findByTestId(`${prefix}-loading`)).toBeTruthy());
            expect(screen.findByTestId(submit)?.props.disabled).toBe(true);
            await act(async () => {
                refresh?.resolve({ ok: true, result: { ok: false, code: 'source_unavailable' } });
            });
            await vi.waitFor(() => expect(screen.findByTestId(`${prefix}-unavailable`)).toBeTruthy());
            expect(screen.findByTestId(submit)?.props.disabled).toBe(true);
            expect(account.writes).toEqual([]);

            refresh = undefined;
            await screen.pressByTestIdAsync(`${prefix}-unavailable-action`);
            await vi.waitFor(() => expect(screen.findByTestId(submit)?.props.disabled).toBe(false));
            if (surface === 'link') {
                expect(screen.findByTestId(firstItem)?.props.accessibilityState.checked).toBe(false);
                expect(screen.findByTestId(`${prefix}-items-item:second`)?.props.accessibilityState.checked).toBe(true);
            }
        }
        account.setEffect((path, body) => {
            if (surface === 'link') {
                expect(path).toBe(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']);
                const input = SharedSavedSecretPromoteInputV1Schema.parse(body);
                account.materialRow(input.resourceId, 'plain', input.storedContent, 1);
                return Response.json({ resourceId: input.resourceId, settingsVersion: account.settingsVersion });
            }
            expect(path).toBe(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update']);
            const input = SharedSavedSecretUpdateInputV1Schema.parse(body);
            account.materialRow(input.resourceId, 'plain', input.storedContent!, 4);
            return Response.json({ resourceId: input.resourceId, revision: 4 });
        });
        const approval = createDeferred<boolean>();
        const confirm = vi.spyOn(Modal, 'confirm').mockReturnValueOnce(approval.promise).mockResolvedValue(true);
        try {
            await screen.pressByTestIdAsync(submit);
            await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
            expect(account.writes).toEqual([]);
            if (operation === 'replace') {
                await screen.unmount();
                screen = await renderScreen(React.createElement(SavedSecretCreateEditor, editorProps));
                await act(async () => {
                    screen.changeTextByTestId('saved-secret-create-name', 'Replacement draft');
                    approval.resolve(true);
                    await linkReturned.promise;
                });
                expect(onCreated).not.toHaveBeenCalled();
                expect(screen.findByTestId('saved-secret-create-name')?.props.value).toBe('Replacement draft');
            } else {
                await act(async () => { approval.resolve(false); });
                await vi.waitFor(() => expect(screen.findByTestId(submit)?.props.disabled).toBe(false));
                expect(account.writes).toEqual([]);
                await screen.pressByTestIdAsync(submit);
                if (surface === 'link') await vi.waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
                else await vi.waitFor(() => expect(screen.getTextContent()).toContain('secretsSettings.exportMoved'));
            }
            expect([...account.resources.values()]).toMatchObject([{ storedContent: { t: 'plain', v: {
                source: { reference: surface === 'link' ? 'op://private/second/password' : 'op://private/moved/password' },
            } } }]);
            expect(account.writes).toHaveLength(1);
            expect(account.artifacts).toEqual([]);
        } finally {
            confirm.mockRestore();
        }
        if (operation === 'link') {
            await showAccount('personal');
            expect(screen.findByTestId(firstItem)?.props.accessibilityState.checked).toBe(true);
        }
        await hook.unmount();
    });

    it('refuses to link any selected vault fields when one selected item is gone', async () => {
        const account = await openAccount();
        const contribution = { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' };
        const target = { contribution, account: 'work', machineId: 'vault-machine', vaultId: 'private' };
        const remaining = { account: 'work', reference: 'op://private/still-there/password', vault: { id: 'private', name: 'Private' },
            item: { id: 'still-there', title: 'Still there' }, field: { id: 'password', title: 'Password', kind: 'password' } };
        if (!vaultSocket) throw new Error('Expected Socket boundary');
        let fields = [remaining, { ...remaining, item: { id: 'gone', title: 'Gone' } }];
        vaultRpc = async event => event === SOCKET_RPC_EVENTS.CALL
            ? { ok: true, result: { ok: true, fields } } : { v: 1, ok: true, admittedSessionIds: [] };
        configureVaultRpc(vaultSocket);
        const listed = await runTeamAction({ scope: account.scope, actionId: 'secrets.list', input: { source: target },
            outputSchema: PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.list'] });
        if (listed.kind === 'failed') throw new Error('Expected listed vault items');
        const itemIds = listed.value.fields?.map(field => field.item.id);
        expect(itemIds).toEqual(['still-there', 'gone']);
        fields = [remaining];
        let creates = 0;
        account.setEffect(() => {
            creates += 1;
            return Response.json({ error: 'forbidden' }, { status: 403 });
        });
        const outcome = await runTeamAction({ scope: account.scope, actionId: 'secrets.link', input: { source: target, itemIds },
            outputSchema: PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.link'] });
        expect(outcome).toMatchObject({ kind: 'failed', failure: { code: 'not_found' } });
        expect(creates).toBe(0);
    });

    // These public UI ports are the Action boundary; native list selection remains real below Socket transport.
    it.each(['link', 'export'] as const)('presents vault repair and typed outer refusals in the %s surface', async surface => {
        const account = await openAccount();
        const row = account.materialRow('presented-secret', 'plain', sealSavedSecretResourceStoredContentV1({
            resourceId: 'presented-secret', mode: 'plain', content: { v: 1, name: 'Synthetic key', kind: 'token', value: 'synthetic' },
        }), 3);
        const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
        replacePluginAccountAvailabilityProjection({ scope: account.scope, snapshot: {
            availabilityCursor: 1, intentReads: [], snapshots: [], materializations: [{
                serverIdentityId: account.scope.serverId, machineId: 'vault-machine', materializationId: 'presented-vault',
                pluginId: 'happier.secret-source.onepassword', version: '0.0.0', sourceClass: 'localPath', portableRelease: false,
                uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1,
                declaredManifest: PluginManifestV2LoadSchema.parse({ schemaVersion: 2, id: 'happier.secret-source.onepassword', version: '0.0.0', displayName: 'Vault',
                    engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: { secretSources: [
                        { id: 'onepassword', title: 'Test vault', capabilities: { list: true, store: true } },
                    ] } }),
            }],
        } });
        if (!vaultSocket) throw new Error('Expected Socket boundary');
        vaultRpc = async event => event === SOCKET_RPC_EVENTS.CALL ? { ok: true, result: { ok: true, fields: [{
            account: 'vault-account', reference: 'synthetic-reference', vault: { id: 'vault', name: 'Private' },
            item: { id: 'item', title: 'Synthetic' }, field: { id: 'password', title: 'Password', kind: 'password' },
        }] } } : { v: 1, ok: true, admittedSessionIds: [] };
        configureVaultRpc(vaultSocket);
        let repair = true;
        const failed = async () => ({ kind: 'failed' as const, failure: { kind: 'unknown' as const, retryable: false,
            code: repair ? 'authentication_required' : 'forbidden',
            details: repair ? { repair: 'unlock', message: 'private-vault-diagnostic' } : { message: 'private-vault-diagnostic' },
        } });
        const { useSavedSecretSources } = await import('@/components/secrets/vault/useSavedSecretSources');
        const sourceHook = await renderHook(() => useSavedSecretSources(account.scope, true));
        const source = sourceHook.getCurrent()[0];
        if (!source) throw new Error('Expected installed vault source');
        let screen: Awaited<ReturnType<typeof renderScreen>>;
        if (surface === 'link') {
            screen = await renderScreen(React.createElement(SavedSecretCreateEditor, { scope: account.scope,
                sharedAvailable: false, onCreatePersonal: async () => null, onLinkVault: failed,
                approvalPending: false, requestApproval: vi.fn(), onCancel: vi.fn(), onCreated: vi.fn() }));
            await screen.pressByTestIdAsync('saved-secret-create-origin:happier.secret-source.onepassword/onepassword');
            await screen.pressByTestIdAsync('saved-secret-create-vault-mode:existing');
        } else {
            const { Modal } = await import('@/modal');
            const { presentSavedSecretVaultExportSheet } = await import('@/components/secrets/vault/SavedSecretVaultExportSheet');
            const show = vi.spyOn(Modal, 'show');
            presentSavedSecretVaultExportSheet({ scope: account.scope, source, candidates: [row.entry], initialRef: row.entry.ref,
                exportResources: failed, requestApproval: vi.fn(), onSettled: vi.fn() });
            const modal = show.mock.calls.at(-1)?.[0];
            if (!modal) throw new Error('Expected export modal');
            screen = await renderScreen(React.createElement(modal.component, { ...modal.props, onClose: vi.fn() }));
            show.mockRestore();
        }
        const prefix = surface === 'link' ? 'saved-secret-create-vault' : 'saved-secret-export-vault';
        screen.changeTextByTestId(`${prefix}-account`, 'vault-account');
        await flushHookEffects();
        await screen.pressByTestIdAsync(`${prefix}-show`);
        const submit = surface === 'link' ? 'saved-secret-create-submit' : 'saved-secret-export:confirm';
        await vi.waitFor(() => expect(screen.findByTestId(submit)?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync(submit);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('secretsSettings.vaultUnlock'));
        repair = false;
        await screen.pressByTestIdAsync(submit);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('errors.permissionDenied'));
        expect(screen.getTextContent()).not.toContain('private-vault-diagnostic');
        await sourceHook.unmount();
    });

    it.each(['Store-in', 'single-field Store-in', 'export'] as const)('composed vault choice resumes %s after a refused Happier write', async operation => {
        const create = operation !== 'export';
        const singleField = operation === 'single-field Store-in';
        const account = await openAccount();
        const resourceId = 'choice-export-resource';
        const original = account.materialRow(resourceId, 'plain', sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
            content: { v: 1, name: 'Choice export', kind: 'token', value: 'choice-private-value' } }), 3);
        account.resources.set(resourceId, { ...original, entry: { ...original.entry,
            audience: { accounts: [], teams: [], groups: [] } } });
        if (!vaultSocket) throw new Error('Expected socket boundary');
        const nativeOperations: string[] = [];
        vaultRpc = async (event, raw: unknown) => {
            if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
            if (!raw || typeof raw !== 'object' || !('params' in raw) || !raw.params || typeof raw.params !== 'object'
                || !('operation' in raw.params) || typeof raw.params.operation !== 'string') throw new Error('Expected native vault request');
            expect(raw).toMatchObject({ method: 'vault-machine:daemon.secrets.source.invoke.v1' });
            nativeOperations.push(raw.params.operation);
            if (raw.params.operation === 'list') return { ok: true, result: { ok: true,
                vaults: [{ id: 'empty-vault', name: 'Empty' }], fields: [] } };
            expect(raw.params).toMatchObject({ operation: 'store', target: { vaultId: 'empty-vault' }, value: 'choice-private-value' });
            return { ok: true, result: { ok: true, account: 'vault-account', reference: 'op://empty-vault/created/password' } };
        };
        configureVaultRpc(vaultSocket);
        let attempts = 0;
        const writePath = SHARED_SAVED_SECRET_ACTION_PATHS_V1[operation === 'export' ? 'secrets.shared.update' : 'secrets.shared.create'];
        account.setEffect((path, body) => {
            if (path !== writePath) return Response.json({ error: 'not_found' }, { status: 404 });
            if (++attempts === 1) return Response.json({ error: 'forbidden' }, { status: 403 });
            if (operation === 'export') {
                expect(path).toBe(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update']);
                const input = SharedSavedSecretUpdateInputV1Schema.parse(body);
                account.materialRow(input.resourceId, 'plain', input.storedContent!, 4);
                return Response.json({ resourceId: input.resourceId, revision: 4 });
            }
            expect(path).toBe(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create']);
            const input = SharedSavedSecretCreateInputV1Schema.parse(body);
            account.materialRow(input.resourceId, 'plain', input.storedContent, 1);
            return Response.json({ resourceId: input.resourceId, revision: 1 });
        });
        const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
        const machineIds = ['vault-machine'];
        replacePluginAccountAvailabilityProjection({ scope: account.scope, snapshot: {
            availabilityCursor: 1, intentReads: [], snapshots: [], materializations: machineIds.map(machineId => ({
                serverIdentityId: account.scope.serverId, machineId, materializationId: `onepassword-${machineId}`,
                pluginId: 'happier.secret-source.onepassword', version: '0.0.0', sourceClass: 'localPath', portableRelease: false,
                uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1,
                declaredManifest: PluginManifestV2LoadSchema.parse({ schemaVersion: 2, id: 'happier.secret-source.onepassword', version: '0.0.0', displayName: '1Password',
                    engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: { secretSources: [
                        { id: 'onepassword', title: '1Password', capabilities: { list: true, store: true } },
                    ] } }),
            })),
        } });
        const { useSavedSecretSources } = await import('@/components/secrets/vault/useSavedSecretSources');
        const hook = await renderHook(() => ({
            source: useSavedSecretSources(account.scope, true)[0],
            catalog: useSavedSecretCatalog({ scope: account.scope, includeMaterial: false }),
        }));
        const source = hook.getCurrent().source;
        if (!source) throw new Error('Expected installed vault source');
        const storedSource = { kind: 'external' as const, contribution: source.contribution,
            account: 'vault-account', reference: 'op://empty-vault/created/password' };
        const { catalog } = hook.getCurrent();
        const onCreated = vi.fn();
        let screen: Awaited<ReturnType<typeof renderScreen>>;
        let settlement: unknown;
        if (create) {
            screen = await renderScreen(React.createElement(SavedSecretCreateEditor, { scope: account.scope,
                sharedAvailable: false, presentation: singleField ? 'sheet' : undefined,
                onLinkVault: singleField ? undefined : catalog.linkVaultItems, approvalPending: false,
                onCreatePersonal: async (input, approval) => catalog.personalMutations.create(input, approval).catch(error => {
                    settlement = error;
                    throw error;
                }),
                requestApproval: vi.fn(), onCreated,
            }));
            await screen.pressByTestIdAsync(`saved-secret-create-origin:${source.key}`);
            await screen.pressByTestIdAsync('saved-secret-create-vault-mode:new');
            screen.changeTextByTestId('saved-secret-create-name', 'Choice new');
            screen.changeTextByTestId('saved-secret-create-value', 'choice-private-value');
        } else {
            const { Modal } = await import('@/modal');
            const { presentSavedSecretVaultExportSheet } = await import('@/components/secrets/vault/SavedSecretVaultExportSheet');
            const show = vi.spyOn(Modal, 'show');
            presentSavedSecretVaultExportSheet({ scope: account.scope, source, candidates: [original.entry], initialRef: original.entry.ref,
                exportResources: async (input, signal) => {
                    const outcome = await catalog.exportResourcesToVault(input, signal);
                    settlement = outcome;
                    return outcome;
                },
                requestApproval: vi.fn(), onSettled: vi.fn(),
            });
            const modal = show.mock.calls.at(-1)?.[0];
            if (!modal) throw new Error('Expected export modal');
            screen = await renderScreen(React.createElement(modal.component, { ...modal.props, onClose: vi.fn() }));
            show.mockRestore();
        }
        const prefix = create ? 'saved-secret-create-vault' : 'saved-secret-export-vault';
        screen.changeTextByTestId(`${prefix}-account`, 'vault-account');
        await flushHookEffects();
        await screen.pressByTestIdAsync(`${prefix}-show`);
        const submit = create ? 'saved-secret-create-submit' : 'saved-secret-export:confirm';
        await vi.waitFor(() => expect(screen.findByTestId(submit)?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync(submit);
        if (create) {
            await vi.waitFor(() => expect(screen.findByTestId('saved-secret-create-value')).toBeNull());
            expect(settlement).toMatchObject({ code: 'forbidden', details: { storedSource } });
            await screen.pressByTestIdAsync(submit);
            await vi.waitFor(() => expect(onCreated).toHaveBeenCalledWith(expect.any(String), 'personal'));
        } else {
            const retry = 'saved-secret-export:retry';
            await vi.waitFor(() => expect(settlement ?? screen.getTextContent()).toMatchObject({
                kind: 'succeeded', value: { results: [{ secretId: resourceId, status: 'failed', code: 'forbidden', storedSource }] },
            }));
            expect(screen.findByTestId(retry)).toBeTruthy();
            await screen.pressByTestIdAsync(retry);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('secretsSettings.exportMoved'));
        }
        expect(JSON.stringify(settlement)).not.toContain('choice-private-value');
        expect(JSON.stringify([...account.resources.values()])).toContain(storedSource.reference);
        expect(nativeOperations).toEqual(['list', 'store']);
        await hook.unmount();
    });

    it('relinks a moved vault field on the same Saved Secret and verifies its new reference', async () => {
        const account = await openAccount();
        const contribution = { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' };
        const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
        replacePluginAccountAvailabilityProjection({ scope: account.scope, snapshot: {
            availabilityCursor: 1, intentReads: [], snapshots: [], materializations: [{
                serverIdentityId: account.scope.serverId, machineId: 'vault-machine', materializationId: 'relink-vault',
                pluginId: contribution.pluginId, version: '0.0.0', sourceClass: 'localPath', portableRelease: false,
                uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1,
                declaredManifest: PluginManifestV2LoadSchema.parse({ schemaVersion: 2, id: contribution.pluginId,
                    version: '0.0.0', displayName: 'Vault', engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 },
                    contributes: { secretSources: [{ id: contribution.localId, title: 'Vault', capabilities: { list: true, verify: true } }] } }),
            }],
        } });
        const resourceId = 'moved-vault-key';
        const originalSource = { kind: 'external' as const, contribution, account: 'work', reference: 'op://private/old/password' };
        const replacement = 'op://private/new/password';
        const storage = { kind: 'external' as const, provider: contribution };
        const audience = { accounts: [], teams: [], groups: [] };
        const original = account.materialRow(resourceId, 'plain', sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
            content: { v: 2, name: 'Moved vault key', kind: 'token', source: originalSource } }), 3);
        account.resources.set(resourceId, { ...original, entry: { ...original.entry, storage, audience } });
        if (!vaultSocket) throw new Error('Expected Socket boundary');
        const verified: unknown[] = [];
        vaultRpc = async (event, raw) => {
            if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
            const { params } = raw as { params: { operation: string; source: { reference?: string } } };
            if (params.operation === 'verify') {
                verified.push(params.source.reference);
                return { ok: true, result: { ok: true, scope: 'vault' } };
            }
            expect(params.operation).toBe('list');
            return { ok: true, result: { ok: true, fields: [{ account: 'work', reference: replacement,
                vault: { id: 'private', name: 'Private' }, item: { id: 'new', title: 'Moved' },
                field: { id: 'password', title: 'Password', kind: 'password' } }] } };
        };
        configureVaultRpc(vaultSocket);
        account.setEffect((path, body) => {
            if (path !== SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update']) {
                return Response.json({ error: 'not_found' }, { status: 404 });
            }
            const input = SharedSavedSecretUpdateInputV1Schema.parse(body);
            expect(input).toMatchObject({ resourceId, expectedRevision: 3, displayName: 'Moved vault key', kind: 'token',
                storedContent: { t: 'plain', v: { v: 2, source: { ...originalSource, reference: replacement } } } });
            const updated = account.materialRow(input.resourceId, 'plain', input.storedContent, 4);
            account.resources.set(resourceId, { ...updated, entry: { ...updated.entry, storage, audience } });
            return Response.json({ resourceId, revision: 4 });
        });
        const { router } = await import('expo-router');
        const { SecretsSettingsScreen } = await import('@/components/settings/secrets/SecretsSettingsScreen');
        const screen = await renderScreen(React.createElement(SecretsSettingsScreen));
        const row = `saved-secret:${original.entry.ref}`;
        try {
            await act(async () => { router.setParams({ secret: original.entry.ref }); });
            await vi.waitFor(() => expect(screen.findByTestId(`${row}:relink`)).toBeTruthy());
            await screen.pressByTestIdAsync(`${row}:relink`);
            await act(async () => screen.changeTextByTestId(`${row}:relink-vault-account`, 'work'));
            await screen.pressByTestIdAsync(`${row}:relink-vault-show`);
            const field = `${row}:relink-field:${replacement}`;
            await vi.waitFor(() => expect(screen.findByTestId(field)).toBeTruthy());
            await screen.pressByTestIdAsync(field);
            await screen.pressByTestIdAsync(`${row}:relink-save`);
            await vi.waitFor(() => expect(screen.findByTestId(`${row}:relink-save`)).toBeNull());
            expect(account.writes.filter(write => write.path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update'])).toHaveLength(1);
            expect(account.resources.size).toBe(1);
            await screen.pressByTestIdAsync(`${row}:test-connection`);
            await vi.waitFor(() => expect(verified).toEqual([replacement]));
        } finally { await act(async () => { router.setParams({ secret: undefined }); }); }
    });

    it('retains settled ref-only copies when a later used-secret Team copy has an unknown outcome', async () => {
        const account = await openAccount();
        const references = ['first', 'second', 'unreached'].map(id => {
            account.materialRow(id, 'plain', sealSavedSecretResourceStoredContentV1({ resourceId: id, mode: 'plain',
                content: { v: 1, name: id, kind: 'token', value: `partial-copy-sentinel-${id}` } }), 3);
            return { ref: `happier:shared-secret:v1:${id}`, resourceRevision: 3 };
        });
        let firstCreatedRef: string | undefined;
        account.setEffect((_path, body) => {
            const input = SharedSavedSecretCreateInputV1Schema.parse(body);
            if (firstCreatedRef) throw new TypeError('Connection lost after the second create was dispatched');
            firstCreatedRef = `happier:shared-secret:v1:${input.resourceId}`;
            account.materialRow(input.resourceId, 'plain', input.storedContent, 1);
            return Response.json({ resourceId: input.resourceId, revision: 1 });
        });
        const result = await copyUsedSavedSecretResourcesToTeam({ scope: account.scope, teamId: 'reviewed-team',
            references, executeAdmittedMutation: runTeamAction });
        expect(result).toEqual({ ok: false, reason: 'outcome_unknown', copies: [{ sourceRef: references[0]!.ref,
            sourceRevision: 3, ref: firstCreatedRef, resourceRevision: 1 }], failure: {
                code: 'outcome_unknown', context: { kind: 'outcome_unknown' }, actionFailure: {
                    ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', requestId: expect.any(String),
                },
            } });
        expect(account.writes).toHaveLength(2);
        expect(account.materialReadPaths.some(path => path.includes('resourceId=unreached'))).toBe(false);
        expect(JSON.stringify(result)).not.toContain('partial-copy-sentinel');
    });

    it.each(['plain', 'e2ee'] as const)('stores plugin material only in resources on an already migrated Account: %s', async mode => {
        const account = await openAccount(mode, { raw: { preferredLanguage: 'fr' } });
        const sharedByOwner = new Set<string>();
        account.setEffect(async (path, body) => {
            if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create']) {
                const input = SharedSavedSecretCreateInputV1Schema.parse(body);
                expect(input.encryptionMode === mode && input.storedContent.t === (mode === 'plain' ? 'plain' : 'encrypted')).toBe(true);
                const envelope = input.keyEnvelopes?.[0];
                const encryption = getSyncSingleton().encryption;
                const key = envelope && encryption ? await encryption.decryptEncryptionKey(envelope.encryptedDataKey, { ...account.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive' }) : undefined;
                account.materialRow(input.resourceId, mode, input.storedContent, 1, key ?? undefined);
                return Response.json({ resourceId: input.resourceId, revision: 1 });
            }
            if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.delete']) {
                const input = SharedSavedSecretDeleteInputV1Schema.parse(body);
                // The Home keeps a shared resource when the caller asked for that condition, and deletes it otherwise.
                if (input.onlyIfUnshared && sharedByOwner.has(input.resourceId)) return Response.json({ error: 'resource_in_use' }, { status: 409 });
                account.resources.delete(input.resourceId);
                return Response.json({ resourceId: input.resourceId });
            }
            throw new Error('Unexpected resource mutation');
        });
        const target = { kind: 'account' as const, serverIdentityId: resolveScopedPluginSettingsServerIdentity(account.scope.serverId)! };
        const input = { pluginId: 'acme.settings', scope: { kind: 'account' as const }, target,
            fields: [{ key: 'token', redacted: true }], fieldId: 'token' };
        const set = () => scopedPluginAccountSecretSettingsAdapter.write({ ...input,
            expectedRevision: { kind: 'account-secret', value: account.settingsVersion },
            mutation: { kind: 'set', value: 'fixture-plugin-material' } });
        expect((await set()).status).toBe('ready');
        expect(Array.isArray(account.raw.secrets) ? account.raw.secrets.length : 0).toBe(0);
        expect(account.resources.size).toBe(1);
        const first = resolveAccountSettingsPluginSecretBinding(account.raw, { pluginId: input.pluginId, localId: input.fieldId });
        expect(first?.createdForBinding).toBe(true);
        expect((await set()).status).toBe('ready');
        expect(account.resources.size).toBe(1);
        const next = resolveAccountSettingsPluginSecretBinding(account.raw, { pluginId: input.pluginId, localId: input.fieldId });
        expect(next?.savedSecretId !== first?.savedSecretId).toBe(true);
        expect(await eraseCurrentAccountPluginSecretBindings({ pluginId: input.pluginId, target })).toEqual({ status: 'completed', changed: true });
        expect(account.resources.size).toBe(0);
        // A value the owner has shared since stays for the others after a new value and after erasing the plugin's data.
        const shareBound = () => sharedByOwner.add(resolveAccountSettingsPluginSecretBinding(account.raw,
            { pluginId: input.pluginId, localId: input.fieldId })!.savedSecretId.slice('happier:shared-secret:v1:'.length));
        expect((await set()).status).toBe('ready');
        shareBound();
        expect((await set()).status).toBe('ready');
        expect(account.resources.size).toBe(2);
        shareBound();
        expect(await eraseCurrentAccountPluginSecretBindings({ pluginId: input.pluginId, target })).toEqual({ status: 'completed', changed: true });
        expect(resolveAccountSettingsPluginSecretBinding(account.raw, { pluginId: input.pluginId, localId: input.fieldId })).toBeNull();
        expect([...account.resources.keys()].sort()).toEqual([...sharedByOwner].sort());
    });
    it.each(['plain', 'e2ee'] as const)('keeps an MCP credential when its plugin binding changes: %s', async mode => {
        const account = await openAccount(mode);
        const accountId = account.scope.accountId;
        const home = mode === 'plain' ? await openPluginSecretPlainHome(accountId, account.referenceGuardRevision) : null;
        try {
            const deleteOutcomes: { id: string; error: string | null }[] = [];
            account.setEffect(async (path, body) => {
                if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create']) {
                    const input = SharedSavedSecretCreateInputV1Schema.parse(body);
                    if (home) await home.create(input);
                    const envelope = input.keyEnvelopes?.[0];
                    const key = envelope ? await getSyncSingleton().encryption!.decryptEncryptionKey(envelope.encryptedDataKey,
                        { ...account.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive' }) : undefined;
                    account.materialRow(input.resourceId, mode, input.storedContent, 1, key ?? undefined);
                    return Response.json({ resourceId: input.resourceId, revision: 1 });
                }
                if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) {
                    const input = McpServerCatalogRowMutationV1Schema.parse(body);
                    const revision = input.expectedRevision === 'absent' ? 0 : input.expectedRevision + 1;
                    const row = home ? await home.writeMcp(input, account.settingsVersion, account.raw)
                        : { status: 'present', content: input.content, revision };
                    account.catalogRows.set(path, row);
                    return Response.json({ status: 'updated', revision, cursor: revision + 1 });
                }
                if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.delete']) {
                    const input = SharedSavedSecretDeleteInputV1Schema.parse(body);
                    if (!home) {
                        account.resources.delete(input.resourceId);
                        return Response.json({ resourceId: input.resourceId });
                    }
                    const result = await home.remove(input, account.settingsVersion, account.raw);
                    deleteOutcomes.push({ id: input.resourceId, error: result.ok ? null : result.error });
                    if (!result.ok) {
                        return Response.json({ error: result.error }, { status: 409 });
                    }
                    account.referenceGuardRevision = await home.readReferenceGuard();
                    account.resources.delete(input.resourceId);
                    return Response.json(result.value);
                }
                if (path === PLUGIN_ACCOUNT_DATA_ERASE_HTTP_PATH_V1) {
                    expect(PluginAccountDataEraseActionInputV1Schema.parse(body)).toEqual({ pluginId: 'acme.settings' });
                    return Response.json({ status: 'erased', changed: false });
                }
                throw new Error(`Unexpected fixture write: ${path}`);
            });

            const target = { kind: 'account' as const, serverIdentityId: resolveScopedPluginSettingsServerIdentity(account.scope.serverId)! };
            const input = { pluginId: 'acme.settings', scope: { kind: 'account' as const }, target,
                fields: [{ key: 'token', redacted: true }], fieldId: 'token' };
            const groups = projectAccountDeclaredPluginSettingsGroups({ pluginId: input.pluginId, declaration: { id: input.pluginId,
                contributes: { settings: [PluginSettingsContributionV2Schema.parse({ id: 'preferences', title: 'Preferences',
                    scope: 'account', target: { kind: 'plugin' }, fields: [{ id: input.fieldId, title: 'Token',
                        schema: { type: 'string' }, secret: { custody: 'account' } }] })] } } });
            const binding = () => resolveAccountSettingsPluginSecretBinding(account.raw, { pluginId: input.pluginId, localId: input.fieldId });
            const set = async (value: string) => {
                const result = await scopedPluginAccountSecretSettingsAdapter.write({ ...input, mutation: { kind: 'set', value },
                    expectedRevision: { kind: 'account-secret', value: account.settingsVersion } });
                expect(result).toMatchObject({ status: 'ready' });
            };
            const changeSelection = async (actionId: 'plugins.settings.secret.delete' | 'plugins.settings.secret.bind', savedSecretId?: string) => {
                const result = await executePluginSettingsAdministrationStorageAction({ actionId,
                    input: { pluginId: input.pluginId, scope: input.scope, target: input.scope, localId: input.fieldId,
                        ...(savedSecretId ? { savedSecretId } : {}) },
                    target, groups, context: { surface: 'ui' }, assertCurrent() {} });
                expect(result).toMatchObject({ ok: true });
            };
            const choice = await createSavedSecretResource({ scope: account.scope, name: 'Chosen credential', kind: 'token',
                value: 'another-value', accountGrants: [], teamGrants: [], groupGrants: [] });
            if (!choice.ok) throw new Error(`Fixture secret creation returned ${choice.reason}`);
            const choiceRef = choice.resourceRef;
            let expectedRevision: number | 'absent' = 'absent';
            for (const operation of ['remove', 'replace', 'choose', 'erase'] as const) {
                const value = `fixture-before-${operation}`;
                await set(value);
                const ref = binding()?.savedSecretId;
                if (!ref) throw new Error(`Fixture binding missing before ${operation}`);
                const catalog = McpServerCatalogV1Schema.parse({ v: 1, bindings: [], servers: [{ id: 'personal', name: 'personal',
                    transport: 'stdio', stdio: { command: 'mcp-fixture', args: [] },
                    env: { TOKEN: { t: 'savedSecret', secretId: ref } }, createdAt: 1, updatedAt: 1 }] });
                const saved = await writeMcpServerCatalog(account.scope, { catalog, expectedRevision,
                    ...(expectedRevision === 'absent' ? { sourceSettingsVersion: account.settingsVersion } : {}) });
                if (saved.status !== 'updated') throw new Error(`Fixture MCP write returned ${saved.status}`);
                expectedRevision = saved.revision;
                const readCredential = async () => {
                    const opened = await readMcpServerCatalog(account.scope);
                    if (opened.status !== 'ready') throw new Error(`Fixture MCP read returned ${opened.status}`);
                    const refs = listMcpServerCatalogSavedSecretRefsV1(opened.catalog).map(entry => entry.secretId);
                    expect(refs, operation).toEqual([ref]);
                    return withProfileAccount(account.scope, undefined, context => readSavedSecretReferenceInContext(context, refs[0]!));
                };
                expect(await readCredential(), operation).toMatchObject({ ok: true, value });
                if (operation === 'remove') await changeSelection('plugins.settings.secret.delete');
                if (operation === 'replace') await set('replacement-value');
                if (operation === 'choose') await changeSelection('plugins.settings.secret.bind', choiceRef);
                if (operation === 'erase') {
                    const accountContext = await captureLazyActionAccountContext(account.scope.serverId);
                    try {
                        expect(await executeAccountPluginDataEraseAction({ pluginId: input.pluginId }, { accountContext }))
                            .toMatchObject({ status: 'completed', settings: { status: 'completed', changed: true },
                                data: { status: 'completed', changed: false } });
                    } finally {
                        accountContext.dispose();
                    }
                }
                if (operation === 'choose') expect(binding()?.savedSecretId).toBe(choiceRef);
                else if (operation === 'replace') {
                    const replaced = binding()?.savedSecretId;
                    if (!replaced) throw new Error('Replacement binding missing');
                    expect(replaced).not.toBe(ref);
                    expect(await withProfileAccount(account.scope, undefined, context => readSavedSecretReferenceInContext(context, replaced)))
                        .toMatchObject({ ok: true, value: 'replacement-value' });
                }
                else expect(binding()).toBeNull();
                expect(await readCredential(), operation).toMatchObject({ ok: true, value });
                if (home) {
                    const id = ref.slice('happier:shared-secret:v1:'.length);
                    expect(deleteOutcomes, operation).toContainEqual({ id, error: 'resource_in_use' });
                }
                // Remove the MCP reference before the next operation so its fixture starts with a fresh binding.
                const cleared = await writeMcpServerCatalog(account.scope, { catalog: { ...catalog, servers: [] }, expectedRevision });
                if (cleared.status !== 'updated') throw new Error(`Fixture MCP clear returned ${cleared.status}`);
                expectedRevision = cleared.revision;
            }
        } finally {
            await home?.close();
        }
    }, 60_000);

    it.each([{}, { secrets: [] }])('reads only current material on a refresh, never Settings history (%j)', async raw => {
        const account = await openAccount('plain', { raw, historySnapshot: { preferredLanguage: 'de' } });
        const baselineHistory = account.historyReadPaths.length;
        const baselineCatalogs = account.catalogReadPaths.length;
        await refreshSavedSecretCatalog(account.scope);
        expect(getSavedSecretCatalogSnapshot(account.scope)).toMatchObject({ status: 'ready' });
        expect(account.historyReadPaths.slice(baselineHistory)).toEqual([]);
        expect(account.catalogReadPaths.slice(baselineCatalogs)).toEqual([]);
        expect(account.writes).toEqual([]);
    });

    it('private creation on an Ask-on-UI row confirms in place and creates once (87d625db617)', async () => {
        // The person's own press answers its explicit Ask with the local confirmation; no self-approval Artifact.
        const account = await openAccount('plain', { ask: true });
        let resourceRef: string | undefined;
        account.setEffect((path, body) => {
            expect(path).toBe(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create']);
            const input = SharedSavedSecretCreateInputV1Schema.parse(body);
            resourceRef = `happier:shared-secret:v1:${input.resourceId}`;
            account.materialRow(input.resourceId, 'plain', input.storedContent, 1);
            return Response.json({ resourceId: input.resourceId, revision: 1 });
        });
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        try {
            const onCreated = vi.fn();
            const screen = await renderScreen(React.createElement(PrivateSavedSecretCreateHarness, { scope: account.scope, onCreated }));
            await act(async () => {
                screen.findByTestId('saved-secret-create-name')!.props.onChangeText('Private key');
                screen.findByTestId('saved-secret-create-value')!.props.onChangeText('private-value');
            });
            await act(async () => { screen.findByTestId('saved-secret-create-submit')!.props.onPress(); });
            await vi.waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
            expect(confirm).toHaveBeenCalled();
            expect(onCreated).toHaveBeenCalledWith(resourceRef, 'personal');
            expect(account.artifacts).toEqual([]);
            expect(account.writes).toHaveLength(1);
        } finally { confirm.mockRestore(); }
    });
    it('keeps a reviewed configuration selection revision when promoting a different entered Secret', async () => {
        const account = await openAccount('plain', { home: '-configuration-selected-revision' });
        const destination = '/v1/account/entity-rows/connected-accounts/configurations';
        const service = { pluginId: 'custom.configuration', localId: 'service' };
        account.catalogRows.set(destination, { status: 'present', revision: 9,
            content: { t: 'plain', v: { key: 'configurations', value: { v: 1, entries: [] } } } });
        const selected = account.materialRow('selected', 'plain', sealSavedSecretResourceStoredContentV1({ resourceId: 'selected',
            mode: 'plain', content: { v: 1, name: 'Selected key', kind: 'token', value: 'unopened-selected-value' } }), 7);
        const draft = { id: 'new-key', name: 'New key', kind: 'token' as const,
            encryptedValue: { _isSecretValue: true as const, value: 'entered-new-value' }, createdAt: 1, updatedAt: 1 };
        account.setEffect((path, body) => {
            expect(path).toBe(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']);
            const input = SharedSavedSecretPromoteInputV1Schema.parse(body);
            expect(input.catalogMutations?.connectedConfigurations).toMatchObject({ expectedRevision: 9,
                savedSecretRevisions: [{ resourceId: draft.id, expectedRevision: 1 }, { resourceId: 'selected', expectedRevision: 6 }] });
            return Response.json({ error: 'invalid_reference' }, { status: 400 });
        });
        const { createSavedSecretResourcesWithCatalogMutation } = await import('./savedSecretResourceOperations');
        const result = await createSavedSecretResourcesWithCatalogMutation({ scope: account.scope, resources: [draft],
            catalogKeys: ['connectedConfigurations'], selectedSecrets: [{ ref: selected.entry.ref, resourceRevision: 6 }],
            mutateCatalogs: ({ catalogs, resourceRefs }) => ({ catalogs: { ...catalogs, connectedConfigurations: { v: 1, entries: [{
                service, modeId: 'manual', revision: 'replacement', values: {},
                secretRefs: { entered: resourceRefs.get(draft.id)!, selected: selected.entry.ref },
            }] } } }) });
        expect(result).toMatchObject({ ok: false });
        expect(account.writes).toHaveLength(1);
        expect(account.materialReadPaths).toEqual([]);
        expect(account.resources.size).toBe(1);
    });

    it.each(['with-revisions', 'without-revisions', 'mode-refusal'] as const)('compound catalog save creates every draft credential in one transaction despite unrelated Settings drift (%s)', async receiptShape => {
        const account = await openAccount('plain', { home: `-compound-${receiptShape}`, raw: { userNote: 'initial' } });
        expect(getMcpServerCatalogSnapshot(account.scope).revision).not.toBe(11);
        const destination = '/v1/account/entity-rows/mcp';
        const reread = createDeferred<void>();
        let committed = false;
        let rereadStarted = false;
        account.setBeforeCatalogRead(async path => {
            if (committed && path === destination) { rereadStarted = true; await reread.promise; }
        });
        account.catalogRows.set(destination, { status: 'present', revision: 10, content: { t: 'plain', v: { v: 1, servers: [], bindings: [] } } });
        // An unrelated locked/invalid domain is not part of this destination-only save.
        account.catalogRows.set('/v1/account/entity-rows/acp', { status: 'present', revision: 12,
            content: { t: 'plain', v: { v: 1, definitions: [{ unsupported: true }] } } });
        const drafts = ['draft-a', 'draft-b'].map(id => ({ id, name: id, kind: 'token' as const,
            encryptedValue: { _isSecretValue: true as const, value: `value-${id}` }, createdAt: 1, updatedAt: 1 }));
        const candidate = McpServerCatalogV1Schema.parse({ v: 1, servers: [{ id: 'imported-server', name: 'imported-server',
            transport: 'stdio', stdio: { command: 'server', args: [] }, env: {
                KEY_A: { t: 'savedSecret', secretId: drafts[0]!.id }, KEY_B: { t: 'savedSecret', secretId: drafts[1]!.id },
            }, createdAt: 1, updatedAt: 1 }], bindings: [] });
        account.setEffect((path, body) => {
            if (path !== SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']) throw new Error('Expected one composite transaction');
            const input = SharedSavedSecretPromoteInputV1Schema.parse(body);
            if (receiptShape === 'mode-refusal') return Response.json({ error: 'account_mode_mismatch' }, { status: 409 });
            if (input.expectedSettingsVersion !== undefined && input.expectedSettingsVersion !== account.settingsVersion) {
                return Response.json({ error: 'settings_conflict' }, { status: 409 });
            }
            const mutation = McpServerCatalogRowMutationV1Schema.parse(input.catalogMutations?.mcp);
            for (const resource of [input, ...(input.additionalSavedSecretResources ?? [])]) {
                account.materialRow(resource.resourceId, 'plain', resource.storedContent, 1);
            }
            account.catalogRows.set(destination, { status: 'present', revision: 11, content: mutation.content });
            committed = true;
            return Response.json({ resourceId: input.resourceId, settingsVersion: account.settingsVersion,
                ...(receiptShape === 'with-revisions' ? { catalogRevisions: { mcp: 11 } } : {}) });
        });
        const { createSavedSecretResourcesWithCatalogMutation } = await import('./savedSecretResourceOperations');
        try {
        const result = await createSavedSecretResourcesWithCatalogMutation({ scope: account.scope, resources: drafts,
            catalogKeys: ['mcp'], mutateCatalogs: ({ resourceRefs, catalogRevisions }: Readonly<{
                resourceRefs: ReadonlyMap<string, string>; catalogRevisions: Partial<SavedSecretCatalogRevisionsV1>;
            }>) => {
                expect(catalogRevisions.mcp).toBe(10);
                account.raw = { ...account.raw, userNote: 'changed elsewhere' };
                account.settingsVersion += 1;
                return { catalogs: { mcp: remapMcpServerCatalogSavedSecretReferencesV1(candidate, Object.fromEntries(resourceRefs)) } };
            } });
        if (receiptShape === 'mode-refusal') {
            expect(account.writes).toHaveLength(1);
            expect(result).toMatchObject({ ok: false, failure: { code: 'account_mode_mismatch' } });
            expect(account.resources.size).toBe(0);
            return;
        }
        expect(result).toMatchObject({ ok: true });
        expect(account.writes.map(write => write.path)).toEqual([SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']]);
        const input = SharedSavedSecretPromoteInputV1Schema.parse(account.writes[0]?.body);
        expect(input).toMatchObject({ nextSettings: null, profileMutations: [],
            referenceCensus: { scope: 'catalogs', accountMode: 'plain', catalogs: { mcp: 10 } } });
        expect(input).not.toHaveProperty('expectedSettingsVersion');
        expect([input.resourceId, ...(input.additionalSavedSecretResources ?? []).map(resource => resource.resourceId)]).toEqual(drafts.map(draft => draft.id));
        expect(input.catalogMutations?.mcp).toMatchObject({ referencedSavedSecretIds: drafts.map(draft => `happier:shared-secret:v1:${draft.id}`),
            savedSecretRevisions: drafts.map(draft => ({ resourceId: draft.id, expectedRevision: 1 })) });
        expect(account.resources.size).toBe(2);
        expect(account.raw.userNote).toBe('changed elsewhere');
        expect(account.raw.secrets ?? []).toEqual([]);
        if (receiptShape === 'with-revisions') {
            const { observeMcpServerCatalog } = await import('@/sync/engine/settings/mcpServerCatalogEngine');
            const unobserve = observeMcpServerCatalog(account.scope);
            try {
                expect(getMcpServerCatalogSnapshot(account.scope)).toMatchObject({ revision: 11, stale: false,
                    value: { servers: [{ env: { KEY_A: { secretId: 'happier:shared-secret:v1:draft-a' },
                        KEY_B: { secretId: 'happier:shared-secret:v1:draft-b' } } }] } });
                expect(rereadStarted).toBe(false);
            } finally { unobserve(); }
        } else {
            await expect.poll(() => rereadStarted).toBe(true);
            expect(getMcpServerCatalogSnapshot(account.scope).revision).not.toBe(11);
        }
        reread.resolve();
        await expect.poll(() => getMcpServerCatalogSnapshot(account.scope).revision).toBe(11);
        expect(getMcpServerCatalogSnapshot(account.scope).value).toMatchObject({ servers: [{ env: {
            KEY_A: { secretId: 'happier:shared-secret:v1:draft-a' }, KEY_B: { secretId: 'happier:shared-secret:v1:draft-b' },
        } }] });
        } finally { reread.resolve(); }
    });
    it.each([{ conflict: false, previousShared: false, throughVoice: false, activeShared: false }, { conflict: true, previousShared: false, throughVoice: false, activeShared: false },
        { conflict: false, previousShared: true, throughVoice: false, activeShared: false },
        { conflict: false, previousShared: true, throughVoice: true, activeShared: false },
        { conflict: false, previousShared: true, throughVoice: true, activeShared: true }])('full reference credential save commits Voice, purpose and Profile bindings atomically (conflict: $conflict, previous shared: $previousShared, Voice entry: $throughVoice, active shared: $activeShared)', async ({ conflict, previousShared, throughVoice, activeShared }) => {
        const contribution = { pluginId: 'happier.voice.openai', localId: 'realtime-openai' };
        const declaration = VoiceProviderContributionSchema.parse({ id: contribution.localId, title: 'OpenAI Realtime',
            kind: 'conversation', roles: ['realtime_conversation'], platforms: ['web'],
            capabilities: { turn: { cancelResponse: true, bargeIn: false } },
            credentials: { slot: { id: 'api_key', purpose: 'voice.client-auth', title: 'API key' },
                requirement: { kind: 'always' }, sources: [{ kind: 'savedSecret', secretKinds: ['apiKey'],
                    rawGrants: [{ realm: 'web', phase: 'prepare', request: { kind: 'httpHeaders',
                        origin: 'https://api.openai.com', headerNames: ['authorization'] } }] },
                    { kind: 'connectedAccount', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } }] },
            client: { artifactId: 'voice-runtime-web', exportName: 'activate' } });
        const oldSharedRef = 'happier:shared-secret:v1:revoked-old-voice-resource';
        const account = await openAccount('plain', { raw: normalizeVoiceSettingsServerDelta({ untouched: { preserve: true }, voiceSettingsV1: {
            providers: {}, credentialBindings: [{ contribution, credentialSlotId: 'api_key',
                credentialSource: { kind: previousShared ? 'savedSecret' : 'connectedAccount' },
                credentialBindings: { account: previousShared ? { api_key: oldSharedRef } : {} } }],
        } }) });
        if (activeShared) account.materialRow('revoked-old-voice-resource', 'plain', sealSavedSecretResourceStoredContentV1({
            resourceId: 'revoked-old-voice-resource', mode: 'plain',
            content: { v: 1, name: 'Existing Voice credential', kind: 'apiKey', value: 'existing-voice-value' },
        }), 4);
        const purposePath = '/v1/account/entity-rows/connected-accounts/purposes';
        const originalPurpose = { status: 'present', revision: 9, content: { t: 'plain', v: {
            key: 'purposes', value: { v: 1, bindings: [{ purpose: { consumer: contribution, purpose: 'voice.client-auth' },
                target: { kind: 'account', account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
                    accountId: 'existing-connected-account' } } }] },
        } } };
        account.catalogRows.set(purposePath, originalPurpose);
        const record = ProfileRecordV1Schema.parse({ v: 1, id: 'full-save-profile', enabled: true, promptStack: [],
            definition: { kind: 'legacy', profile: { id: 'full-save-profile', name: 'Profile', environmentVariables: [], createdAt: 1, updatedAt: 1 } },
            secretBindings: {} });
        account.rows.push({ id: record.id, revision: 2, content: { t: 'plain', v: record } });
        const replacement = createAccountVoiceCredentialReplacementMutation({ settings: settingsParse(account.raw), contribution,
            credentialSlotId: 'api_key', value: 'new-voice-private-key', generateId: () => 'full-voice-draft', now: 10,
            expectedSecretId: previousShared ? oldSharedRef : null, expectedSecretUpdatedAt: null });
        const profileDraft = { id: 'full-profile-draft', name: 'Profile key', kind: 'token' as const,
            encryptedValue: { _isSecretValue: true as const, value: 'new-profile-private-key' }, createdAt: 10, updatedAt: 10 };
        const before = account.raw;
        account.setEffect((path, body) => {
            if (path !== SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']) throw new Error('Expected one full resource transaction');
            const input = SharedSavedSecretPromoteInputV1Schema.parse(body);
            if (conflict || input.expectedSettingsVersion !== account.settingsVersion) return Response.json({ error: 'settings_conflict' }, { status: 409 });
            if (input.nextSettings?.t !== 'plain') throw new Error('Expected canonical prepared Settings');
            const purpose = ConnectedAccountCatalogRowMutationV1Schema.parse(input.catalogMutations?.connectedPurposes);
            for (const resource of [input, ...(input.additionalSavedSecretResources ?? [])]) account.materialRow(resource.resourceId, 'plain', resource.storedContent, 1);
            account.raw = input.nextSettings.v;
            account.settingsVersion = 23;
            account.catalogRows.set(purposePath, { status: 'present', revision: 10, content: purpose.content });
            for (const mutation of input.profileMutations) {
                if (mutation.content?.t !== 'plain') throw new Error('Expected canonical prepared Profile');
                const index = account.rows.findIndex(row => row.id === mutation.id);
                account.rows[index] = { id: mutation.id, revision: 3, content: mutation.content };
            }
            return Response.json({ resourceId: input.resourceId, settingsVersion: 23 });
        });
        const { createSavedSecretResourcesWithCatalogMutation } = await import('./savedSecretResourceOperations');
        const result = throughVoice ? await mutateScopedAccountVoiceCredentialSource({ scope: account.scope,
            mutation: { contribution, credentialSlotId: 'api_key', expectedSettingsVersion: 7,
                selection: { kind: 'savedSecret' },
                savedSecretMutation: replacement.mutation },
            resolveCurrentDeclaration: () => declaration,
        }) : await createSavedSecretResourcesWithCatalogMutation({ scope: account.scope,
            resources: [replacement.mutation.secret, profileDraft], referenceScope: 'full',
            mutateCatalogs: ({ rawSettings, settingsVersion, catalogs }: Readonly<{
                rawSettings: Readonly<Record<string, unknown>>; settingsVersion: number; catalogs: SavedSecretReferenceCatalogsV1;
            }>) => {
                const candidate = applySavedSecretCatalogVoiceCredentialSourceMutationV1(rawSettings, { contribution,
                    credentialSlotId: 'api_key', expectedSettingsVersion: settingsVersion, selection: { kind: 'savedSecret' },
                    savedSecretMutation: replacement.mutation,
                }, declaration, catalogs);
                return { settings: { ...candidate.settings, secrets: [...settingsParse(candidate.settings).secrets, profileDraft] },
                    catalogs: { ...catalogs, connectedPurposes: candidate.connectedPurposes,
                        profileRecords: catalogs.profileRecords.map(current => current.id === record.id
                            ? { ...current, secretBindings: { TOKEN: profileDraft.id } } : current) } };
            } });
        if (conflict) {
            expect(account.raw).toEqual(before);
            expect(account.resources.size).toBe(0);
            expect(account.catalogRows.get(purposePath)).toEqual(originalPurpose);
            expect(account.rows[0]).toMatchObject({ revision: 2, content: { v: { secretBindings: {} } } });
        }
        expect(result).toMatchObject(throughVoice ? { status: 'applied', settingsVersion: 23, selection: { kind: 'savedSecret' } }
            : conflict ? { ok: false, reason: 'changed' } : { ok: true, settingsVersion: 23 });
        expect(account.writes.map(write => write.path)).toEqual([SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']]);
        const input = SharedSavedSecretPromoteInputV1Schema.parse(account.writes[0]?.body);
        expect(input).toMatchObject({ expectedSettingsVersion: 7, referenceCensus: { accountMode: 'plain',
            profiles: { referenceGuardRevision: 3, rows: [{ id: record.id, revision: 2 }] },
            catalogs: { mcp: 'absent', acp: 'absent', providerConnections: 'absent', connectedConfigurations: 'absent', connectedPurposes: 9 },
            remoteHosts: { revision: 'absent', resourceRefs: [] } },
            nextSettings: { t: 'plain', v: { secrets: [], untouched: { preserve: true }, voiceSettingsV1: {
                credentialBindings: [{ credentialSource: { kind: 'savedSecret' },
                    credentialBindings: { account: { api_key: 'happier:shared-secret:v1:full-voice-draft' } } }],
            } } }, additionalSavedSecretResources: throughVoice ? [] : [{ resourceId: profileDraft.id }],
            profileMutations: throughVoice ? [] : [{ id: record.id, expectedRevision: 2, content: { t: 'plain', v: {
                secretBindings: { TOKEN: 'happier:shared-secret:v1:full-profile-draft' },
            } } }], catalogMutations: { connectedPurposes: { expectedRevision: 9, content: { t: 'plain', v: {
                key: 'purposes', value: { v: 1, bindings: [] },
            } } } } });
        if (!conflict) {
            expect(account.resources.size).toBe((throughVoice ? 1 : 2) + (activeShared ? 1 : 0));
            if (activeShared) expect(account.resources.get('revoked-old-voice-resource')).toMatchObject({ entry: { revision: 4 } });
            expect(account.raw.secrets).toEqual([]);
            expect(account.catalogRows.get(purposePath)).toMatchObject({ revision: 10, content: { v: { value: { bindings: [] } } } });
            expect(account.rows[0]).toMatchObject(throughVoice ? { revision: 2, content: { v: { secretBindings: {} } } }
                : { revision: 3, content: { v: { secretBindings: { TOKEN: 'happier:shared-secret:v1:full-profile-draft' } } } });
        }
    });
    it('full reference credential save refuses a changed original source before any resource or row write', async () => {
        const account = await openAccount('plain', { raw: { untouched: 'original' } });
        const record = ProfileRecordV1Schema.parse({ v: 1, id: 'full-source-profile', enabled: true, promptStack: [],
            definition: { kind: 'legacy', profile: { id: 'full-source-profile', name: 'Profile', environmentVariables: [], createdAt: 1, updatedAt: 1 } },
            secretBindings: {} });
        account.rows.push({ id: record.id, revision: 2, content: { t: 'plain', v: record } });
        const draft = { id: 'full-source-draft', name: 'Profile key', kind: 'token' as const,
            encryptedValue: { _isSecretValue: true as const, value: 'private-profile-key' }, createdAt: 10, updatedAt: 10 };
        const originalSource = { rawSettings: account.raw, settingsVersion: account.settingsVersion };
        account.raw = { ...account.raw, untouched: 'changed elsewhere' };
        account.settingsVersion = 8;
        const changedSettings = account.raw;
        account.setEffect((path, body) => {
            if (path !== SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']) throw new Error('Expected only a full transaction');
            const input = SharedSavedSecretPromoteInputV1Schema.parse(body);
            if (input.expectedSettingsVersion !== account.settingsVersion) return Response.json({ error: 'settings_conflict' }, { status: 409 });
            if (input.nextSettings?.t !== 'plain') throw new Error('Expected canonical prepared Settings');
            account.materialRow(input.resourceId, 'plain', input.storedContent, 1);
            account.raw = input.nextSettings.v;
            account.settingsVersion = 23;
            return Response.json({ resourceId: input.resourceId, settingsVersion: 23 });
        });
        const params = { scope: account.scope, resources: [draft], referenceScope: 'full' as const, originalSource,
            mutateCatalogs: ({ rawSettings, catalogs }: Readonly<{ rawSettings: Readonly<Record<string, unknown>>;
                catalogs: SavedSecretReferenceCatalogsV1 }>) => ({ settings: { ...rawSettings, secrets: [draft] },
                catalogs: { ...catalogs, profileRecords: catalogs.profileRecords.map(current => current.id === record.id
                    ? { ...current, secretBindings: { TOKEN: draft.id } } : current) } }),
        };
        const { createSavedSecretResourcesWithCatalogMutation } = await import('./savedSecretResourceOperations');
        expect(await createSavedSecretResourcesWithCatalogMutation(params)).toMatchObject({ ok: false, reason: 'changed' });
        expect(account.writes).toEqual([]);
        expect(account.resources.size).toBe(0);
        expect(account.raw).toEqual(changedSettings);
        expect(account.settingsVersion).toBe(8);
        expect(account.rows[0]).toMatchObject({ revision: 2, content: { v: { secretBindings: {} } } });
    });
    it('full reference credential save refuses an invalid notification reference facet before creating its resource', async () => {
        const account = await openAccount('plain');
        const record = NotificationChannelCatalogRecordV1Schema.parse({ v: 1, channels: [{
            v: 1, id: 'notification-webhook', kind: 'webhook', url: 'https://notifications.example.test/hook',
            topics: {}, signingSecretRef: null,
        }] });
        const content = sealNotificationChannelCatalogContentV1({ writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, record, mode: 'plain', material: null });
        account.catalogRows.set(NOTIFICATION_CHANNELS_ROUTE_V1, { status: 'present', revision: 12, content });
        const draft = { id: 'unprepared-notification-draft', name: 'Signing key', kind: 'token' as const,
            encryptedValue: { _isSecretValue: true as const, value: 'new-signing-key' }, createdAt: 10, updatedAt: 10 };
        account.setEffect((path, body) => {
            if (path !== SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']) throw new Error('Expected only the full transaction');
            const input = SharedSavedSecretPromoteInputV1Schema.parse(body);
            account.materialRow(input.resourceId, 'plain', input.storedContent, 1);
            if (input.nextSettings?.t !== 'plain') throw new Error('Expected canonical Plain Settings');
            account.raw = input.nextSettings.v;
            account.settingsVersion = 23;
            return Response.json({ resourceId: input.resourceId, settingsVersion: 23 });
        });
        const { createSavedSecretResourcesWithCatalogMutation } = await import('./savedSecretResourceOperations');
        const result = await createSavedSecretResourcesWithCatalogMutation({ scope: account.scope,
            referenceScope: 'full', resources: [draft],
            mutateCatalogs: ({ rawSettings, catalogs, resourceRefs }) => ({
                settings: { ...rawSettings, secrets: [draft] },
                catalogs: { ...catalogs, notificationChannels: { ...record,
                    channels: record.channels.map(channel => channel.kind === 'webhook'
                        ? { ...channel, signingSecretRef: resourceRefs.get(draft.id)!,
                            futureCredentialRef: { t: 'savedSecret', secretId: resourceRefs.get(draft.id)! } } : channel) } },
            }),
        });
        expect(result).toEqual({ ok: false, reason: 'unavailable' });
        expect(account.resources.size).toBe(0);
        expect(account.catalogRows.get(NOTIFICATION_CHANNELS_ROUTE_V1)).toEqual({ status: 'present', revision: 12, content });
        expect(account.writes).toEqual([]);
    });
    it.each([{ mode: 'plain', staleTarget: false }, { mode: 'plain', staleTarget: true },
        { mode: 'e2ee', staleTarget: false }, { mode: 'e2ee', staleTarget: true }] as const)(
        'full reference credential save commits a notification signing resource atomically ($mode, stale target: $staleTarget)', async ({ mode, staleTarget }) => {
        const account = await openAccount(mode);
        const capturedCrypto = await withProfileAccount(account.scope, undefined, async (context, accountMode, material) => ({
            accountMode, material, encryption: (await context.resolveAccountEncryption()).encryption,
        }));
        const record = NotificationChannelCatalogRecordV1Schema.parse({ v: 1, channels: [{
            v: 1, id: 'notification-webhook', kind: 'webhook', url: 'https://notifications.example.test/hook',
            topics: {}, signingSecretRef: null,
        }] });
        const content = sealNotificationChannelCatalogContentV1({ writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, record, mode: capturedCrypto.accountMode, material: capturedCrypto.material });
        account.catalogRows.set(NOTIFICATION_CHANNELS_ROUTE_V1, { status: 'present', revision: 12, content });
        const originalSettings = account.raw;
        const draft = { id: 'notification-signing-draft', name: 'Signing key', kind: 'token' as const,
            encryptedValue: { _isSecretValue: true as const, value: 'new-signing-key' }, createdAt: 10, updatedAt: 10 };
        let ref = '';
        account.setEffect(async (path, body) => {
            if (path !== SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']) throw new Error('Expected one outer resource transaction');
            const input = SharedSavedSecretPromoteInputV1Schema.parse(body);
            expect(formatSharedSavedSecretRefV1(input.resourceId)).toBe(ref);
            const notification = NotificationChannelCatalogMutationV1Schema.parse(input.notificationChannelMutation);
            expect(notification.expectedRevision).toBe(12);
            expect(notification.savedSecretRevisions).toEqual([{ resourceRef: ref, revision: 1 }]);
            expect(notification.settingsMutation).toBeUndefined();
            expect(input.referenceCensus.notificationChannels).toEqual({ revision: 12, resourceRefs: [] });
            expect(input.encryptionMode).toBe(mode);
            expect(notification.content?.t).toBe(mode === 'plain' ? 'plain' : 'encrypted');
            expect(input.nextSettings).toBeNull();
            expect(openNotificationChannelCatalogContentV1({ content: notification.content,
                mode: capturedCrypto.accountMode, material: capturedCrypto.material })).toMatchObject({ status: 'opened',
                record: { channels: [{ signingSecretRef: ref }] } });
            if (mode === 'e2ee') expect(JSON.stringify(input)).not.toContain('new-signing-key');
            if (staleTarget) account.catalogRows.set(NOTIFICATION_CHANNELS_ROUTE_V1, { status: 'present', revision: 13, content });
            const currentRow = account.catalogRows.get(NOTIFICATION_CHANNELS_ROUTE_V1);
            // The real HTTP boundary enforces row CAS before any resource or Settings mutation.
            if (!currentRow || typeof currentRow !== 'object' || !('revision' in currentRow)
                || currentRow.revision !== notification.expectedRevision) return Response.json({ error: 'references_conflict' }, { status: 409 });
            if (input.expectedSettingsVersion !== account.settingsVersion) return Response.json({ error: 'settings_conflict' }, { status: 409 });
            const envelope = input.keyEnvelopes?.find(value => value.recipientAccountId === account.scope.accountId);
            const key = envelope && capturedCrypto.encryption
                ? await capturedCrypto.encryption.decryptEncryptionKey(envelope.encryptedDataKey, { ...account.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive' }) : null;
            if (mode === 'e2ee' && !key) throw new Error('Expected an authenticated owner resource envelope');
            account.materialRow(input.resourceId, mode, input.storedContent, 1, key ?? undefined);
            account.catalogRows.set(NOTIFICATION_CHANNELS_ROUTE_V1, { status: 'present', revision: 13, content: notification.content });
            return Response.json({ resourceId: input.resourceId, settingsVersion: 7, notificationChannelRevision: 13 });
        });
        const { createSavedSecretResourcesWithCatalogMutation } = await import('./savedSecretResourceOperations');
        const result = await createSavedSecretResourcesWithCatalogMutation({ scope: account.scope,
            referenceScope: 'full', resources: [draft], mutateCatalogs: ({ rawSettings, catalogs, resourceRefs }) => {
                ref = resourceRefs.get(draft.id)!;
                return {
                    settings: rawSettings,
                    catalogs: { ...catalogs, notificationChannels: NotificationChannelCatalogRecordV1Schema.parse({ ...record,
                        channels: record.channels.map(channel => channel.kind === 'webhook'
                            ? { ...channel, signingSecretRef: ref } : channel) }) },
                };
            },
        });
        if (staleTarget) {
            expect(account.resources.size).toBe(0);
            expect(account.raw).toEqual(originalSettings);
            expect(account.settingsVersion).toBe(7);
            expect(account.catalogRows.get(NOTIFICATION_CHANNELS_ROUTE_V1)).toEqual({ status: 'present', revision: 13, content });
            expect(result).toMatchObject({ ok: false });
        } else {
            expect(result).toMatchObject({ ok: true, settingsVersion: 7 });
            expect(account.resources.size).toBe(1);
            expect(account.raw).toEqual(originalSettings);
            expect(account.settingsVersion).toBe(7);
            const captured = await withProfileAccount(account.scope, undefined, (context, accountMode) =>
                captureSavedSecretReferenceStateInContext(context, accountMode));
            expect(captured).toMatchObject({ ok: true, catalogs: { notificationChannels: { channels: [{ signingSecretRef: ref }] } },
                referenceCensus: { notificationChannels: { revision: 13, resourceRefs: [ref] } } });
            expect(await withProfileAccount(account.scope, undefined, context => readSavedSecretReferenceInContext(context, ref)))
                .toEqual({ ok: true, value: 'new-signing-key', revision: 1 });
        }
        expect(account.writes.map(write => write.path)).toEqual([SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']]);
    });
    it.each([{ mode: 'plain', staleTarget: false }, { mode: 'e2ee', staleTarget: false },
        { mode: 'plain', staleTarget: true }] as const)(
        'full reference credential save commits an SSH password resource atomically ($mode, stale target: $staleTarget)', async ({ mode, staleTarget }) => {
        const account = await openAccount(mode);
        const capturedCrypto = await withProfileAccount(account.scope, undefined, async (context, accountMode, material) => ({
            accountMode, material, encryption: (await context.resolveAccountEncryption()).encryption,
        }));
        const record = RemoteHostCatalogRecordV1Schema.parse({ v: 1, hosts: [{
            id: 'atomic-ssh-host', name: 'SSH host', createdAt: 1, updatedAt: 2, lastUsedAt: null,
            ssh: { target: 'user@host.example.test', authMode: 'password', passwordSecretRef: null },
        }] });
        const content = sealRemoteHostCatalogContentV1({ writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, record, mode: capturedCrypto.accountMode, material: capturedCrypto.material });
        account.catalogRows.set(REMOTE_HOST_ROWS_ROUTE_V1, { status: 'present', revision: 14, content });
        const originalSettings = account.raw;
        const draft = { id: 'atomic-ssh-password', name: 'SSH password', kind: 'password' as const,
            encryptedValue: { _isSecretValue: true as const, value: 'new-ssh-password' }, createdAt: 10, updatedAt: 10 };
        let ref = '';
        account.setEffect(async (path, body) => {
            if (path !== SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']) throw new Error('Expected one outer resource transaction');
            const input = SharedSavedSecretPromoteInputV1Schema.parse(body);
            expect(formatSharedSavedSecretRefV1(input.resourceId)).toBe(ref);
            const remoteHost = RemoteHostCatalogRowMutationV1Schema.parse(input.remoteHostMutation);
            expect(remoteHost.expectedRevision).toBe(14);
            expect(remoteHost.referencedSavedSecretRevisions).toEqual([{ resourceId: input.resourceId, revision: 1 }]);
            expect(input.nextSettings).toBeNull();
            expect(input.referenceCensus.remoteHosts).toEqual({ revision: 14, resourceRefs: [] });
            expect(openRemoteHostCatalogContentV1({ content: remoteHost.content,
                mode: capturedCrypto.accountMode, material: capturedCrypto.material })).toMatchObject({ status: 'ready',
                hosts: [{ ssh: { passwordSecretRef: ref } }] });
            if (mode === 'e2ee') expect(JSON.stringify(input)).not.toContain('new-ssh-password');
            if (staleTarget) account.catalogRows.set(REMOTE_HOST_ROWS_ROUTE_V1, { status: 'present', revision: 15, content });
            const currentRow = account.catalogRows.get(REMOTE_HOST_ROWS_ROUTE_V1);
            // The HTTP boundary refuses the stale row before publishing resources or Settings.
            if (!currentRow || typeof currentRow !== 'object' || !('revision' in currentRow)
                || currentRow.revision !== remoteHost.expectedRevision) return Response.json({ error: 'references_conflict' }, { status: 409 });
            const envelope = input.keyEnvelopes?.find(value => value.recipientAccountId === account.scope.accountId);
            const key = envelope && capturedCrypto.encryption
                ? await capturedCrypto.encryption.decryptEncryptionKey(envelope.encryptedDataKey, { ...account.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive' }) : null;
            if (mode === 'e2ee' && !key) throw new Error('Expected authenticated owner resource envelope');
            account.materialRow(input.resourceId, mode, input.storedContent, 1, key ?? undefined);
            account.catalogRows.set(REMOTE_HOST_ROWS_ROUTE_V1, { status: 'present', revision: 15, content: remoteHost.content });
            return Response.json({ resourceId: input.resourceId, settingsVersion: 7, remoteHostRevision: 15 });
        });
        const { createSavedSecretResourcesWithCatalogMutation } = await import('./savedSecretResourceOperations');
        const result = await createSavedSecretResourcesWithCatalogMutation({ scope: account.scope,
            referenceScope: 'full', resources: [draft], mutateCatalogs: ({ rawSettings, catalogs, resourceRefs }) => {
                ref = resourceRefs.get(draft.id)!;
                return {
                    settings: rawSettings,
                    catalogs: { ...catalogs, remoteHostRecords: record.hosts.map(host => ({ ...host,
                        ssh: { ...host.ssh, passwordSecretRef: ref } })) },
                };
            },
        });
        if (staleTarget) {
            expect(result).toMatchObject({ ok: false });
            expect(account.resources.size).toBe(0);
            expect(account.raw).toEqual(originalSettings);
            expect(account.settingsVersion).toBe(7);
            expect(account.catalogRows.get(REMOTE_HOST_ROWS_ROUTE_V1)).toEqual({ status: 'present', revision: 15, content });
        } else {
            expect(result).toMatchObject({ ok: true, settingsVersion: 7 });
            expect(account.resources.size).toBe(1);
            expect(account.raw).toEqual(originalSettings);
            expect(account.settingsVersion).toBe(7);
            const captured = await withProfileAccount(account.scope, undefined, (context, accountMode) =>
                captureSavedSecretReferenceStateInContext(context, accountMode));
            expect(captured).toMatchObject({ ok: true, catalogs: { remoteHostRecords: [{ ssh: { passwordSecretRef: ref } }] },
                referenceCensus: { remoteHosts: { revision: 15, resourceRefs: [ref] } } });
            expect(await withProfileAccount(account.scope, undefined, context => readSavedSecretReferenceInContext(context, ref)))
                .toEqual({ ok: true, value: 'new-ssh-password', revision: 1 });
        }
        expect(account.writes.map(write => write.path)).toEqual([SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']]);
    });
    it('full reference credential save refuses an incomplete SSH facet before resource dispatch', async () => {
        const account = await openAccount();
        const record = RemoteHostCatalogRecordV1Schema.parse({ v: 1, hosts: [{
            id: 'unclassified-ssh-host', name: 'SSH host', createdAt: 1, updatedAt: 2, lastUsedAt: null,
            ssh: { target: 'user@host.example.test', authMode: 'agent' },
        }] });
        const content = sealRemoteHostCatalogContentV1({ writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, record, mode: 'plain', material: null });
        account.catalogRows.set(REMOTE_HOST_ROWS_ROUTE_V1, { status: 'present', revision: 14, content });
        const draft = { id: 'unclassified-ssh-password', name: 'SSH password', kind: 'password' as const,
            encryptedValue: { _isSecretValue: true as const, value: 'new-ssh-password' }, createdAt: 10, updatedAt: 10 };
        const { createSavedSecretResourcesWithCatalogMutation } = await import('./savedSecretResourceOperations');
        const result = await createSavedSecretResourcesWithCatalogMutation({ scope: account.scope,
            referenceScope: 'full', resources: [draft], mutateCatalogs: ({ rawSettings, catalogs, resourceRefs }) => ({
                settings: { ...rawSettings, secrets: [draft] },
                catalogs: { ...catalogs, remoteHostRecords: record.hosts.map(host => ({ ...host,
                    ssh: { ...host.ssh, passwordSecretRef: resourceRefs.get(draft.id)! },
                    futureCredentialRef: { t: 'savedSecret', secretId: resourceRefs.get(draft.id)! } })) },
            }),
        });
        expect(result).toEqual({ ok: false, reason: 'unavailable' });
        expect(account.resources.size).toBe(0);
        expect(account.catalogRows.get(REMOTE_HOST_ROWS_ROUTE_V1)).toEqual({ status: 'present', revision: 14, content });
        expect(account.writes).toEqual([]);
    });
    it.each([true, false])('full reference credential save borrows the original caller lifetime without owning disposal (retired: %s)', async retired => {
        const account = await openAccount('plain');
        const record = ProfileRecordV1Schema.parse({ v: 1, id: 'borrowed-full-profile', enabled: true, promptStack: [],
            definition: { kind: 'legacy', profile: { id: 'borrowed-full-profile', name: 'Profile', environmentVariables: [], createdAt: 1, updatedAt: 1 } },
            secretBindings: {} });
        account.rows.push({ id: record.id, revision: 2, content: { t: 'plain', v: record } });
        const draft = { id: 'borrowed-full-draft', name: 'Profile key', kind: 'token' as const,
            encryptedValue: { _isSecretValue: true as const, value: 'borrowed-private-key' }, createdAt: 10, updatedAt: 10 };
        const cancellation = new AbortController();
        const context = await captureLazyActionAccountContext(account.scope.serverId, cancellation.signal);
        try {
            const originalSource = { rawSettings: await context.readRawSettings(), settingsVersion: account.settingsVersion };
            let callbackReached = false;
            account.setEffect((path, body) => {
                if (path !== SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']) throw new Error('Expected only the captured full transaction');
                const input = SharedSavedSecretPromoteInputV1Schema.parse(body);
                if (input.nextSettings?.t !== 'plain') throw new Error('Expected canonical prepared Settings');
                account.materialRow(input.resourceId, 'plain', input.storedContent, 1);
                account.raw = input.nextSettings.v;
                account.settingsVersion = 23;
                return Response.json({ resourceId: input.resourceId, settingsVersion: 23 });
            });
            if (retired) cancellation.abort();
            const { createSavedSecretResourcesWithCatalogMutationInContext } = await import('./savedSecretResourceOperations');
            const result = await createSavedSecretResourcesWithCatalogMutationInContext(context, { scope: account.scope,
                resources: [draft], referenceScope: 'full', originalSource,
                mutateCatalogs: ({ rawSettings, catalogs }) => {
                    callbackReached = true;
                    return { settings: { ...rawSettings, secrets: [draft] },
                        catalogs: { ...catalogs, profileRecords: catalogs.profileRecords.map(current => current.id === record.id
                            ? { ...current, secretBindings: { TOKEN: draft.id } } : current) } };
                },
            });
            expect(result).toMatchObject(retired ? { ok: false } : { ok: true, settingsVersion: 23 });
            expect(callbackReached).toBe(!retired);
            expect(account.writes.map(write => write.path)).toEqual(retired ? [] : [SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']]);
            expect(account.resources.size).toBe(retired ? 0 : 1);
            expect(context.accountLifetime.isCurrent()).toBe(!retired);
            if (!retired) {
                expect(await context.readRawSettings()).toMatchObject({ secrets: [] });
                expect(await readSavedSecretReferenceInContext(context, `happier:shared-secret:v1:${draft.id}`))
                    .toEqual({ ok: true, value: 'borrowed-private-key', revision: 1 });
                // A disposed context loses its credential watch even though a GET can still succeed.
                // Rewriting the same Account credential is not revocation;
                // actual credential removal must still retire the borrower.
                const deviceStorage = installLocalStorageMock();
                try {
                    const activeScopeFence = captureActiveServerAccountScopeCurrentness();
                    expect(activeScopeFence.isCurrent()).toBe(true);
                    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
                    expect(await TokenStorage.setCredentialsForServerUrl(context.endpointUrl,
                        { serverId: context.serverId }, context.credentials)).toBe(true);
                    expect(activeScopeFence.isCurrent()).toBe(true);
                    expect(context.accountLifetime.isCurrent()).toBe(true);
                    expect(await TokenStorage.removeCredentialsForServerUrl(context.endpointUrl,
                        { serverId: context.serverId })).toBe(true);
                    expect(context.accountLifetime.isCurrent()).toBe(false);
                    await expect(context.request('/v2/account/settings', { method: 'GET' }, { retry: 'none' }))
                        .rejects.toMatchObject({ code: 'action_account_scope_changed' });
                } finally { deviceStorage.restore(); }
            }
        } finally { context.dispose(); }
    });
    it('full reference credential save on an Ask-on-UI row writes nothing when the person declines (87d625db617)', async () => {
        const account = await openAccount('plain', { ask: true });
        const record = ProfileRecordV1Schema.parse({ v: 1, id: 'full-approval-profile', enabled: true, promptStack: [],
            definition: { kind: 'legacy', profile: { id: 'full-approval-profile', name: 'Profile', environmentVariables: [], createdAt: 1, updatedAt: 1 } },
            secretBindings: {} });
        account.rows.push({ id: record.id, revision: 2, content: { t: 'plain', v: record } });
        const draft = { id: 'full-approval-draft', name: 'Profile key', kind: 'token' as const,
            encryptedValue: { _isSecretValue: true as const, value: 'private-profile-key' }, createdAt: 10, updatedAt: 10 };
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
        try {
            const { createSavedSecretResourcesWithCatalogMutation } = await import('./savedSecretResourceOperations');
            const result = await createSavedSecretResourcesWithCatalogMutation({ scope: account.scope,
                resources: [draft], referenceScope: 'full',
                mutateCatalogs: ({ rawSettings, catalogs }) => ({ settings: { ...rawSettings, secrets: [draft] },
                    catalogs: { ...catalogs, profileRecords: catalogs.profileRecords.map(current => current.id === record.id
                        ? { ...current, secretBindings: { TOKEN: draft.id } } : current) } }),
            });
            expect(confirm).toHaveBeenCalled();
            expect(result).toMatchObject({ ok: false });
            expect(account.artifacts).toEqual([]);
            expect(account.writes).toEqual([]);
            expect(account.resources.size).toBe(0);
        } finally { confirm.mockRestore(); }
    });
    it.each([
        { mode: 'plain', observation: 'matching' }, { mode: 'plain', observation: 'unchanged-settings' },
        { mode: 'plain', observation: 'top-only' }, { mode: 'plain', observation: 'changed-settings' },
        { mode: 'plain', observation: 'changed-profile' }, { mode: 'plain', observation: 'changed-notification' },
        { mode: 'plain', observation: 'changed-ssh' }, { mode: 'e2ee', observation: 'matching' },
        { mode: 'e2ee', observation: 'unchanged-settings' },
    ] as const)(
        'verifies an unknown full credential commit without replaying its original intent ($mode, $observation)', async ({ mode, observation }) => {
        const account = await openAccount(mode, { raw: { untouched: 'original' } });
        const crypto = await withProfileAccount(account.scope, undefined, async (context, accountMode, material) => ({
            accountMode, material, encryption: (await context.resolveAccountEncryption()).encryption,
        }));
        const draft = { id: 'full-unknown-resource', name: 'Recovered credential', kind: 'token' as const,
            encryptedValue: { _isSecretValue: true as const, value: 'private-original-value' }, createdAt: 10, updatedAt: 10 };
        let ref = '';
        const record = ProfileRecordV1Schema.parse({ v: 1, id: 'full-unknown-profile', enabled: true, promptStack: [],
            definition: { kind: 'legacy', profile: { id: 'full-unknown-profile', name: 'Profile', environmentVariables: [], createdAt: 1, updatedAt: 1 } },
            secretBindings: {} });
        const profileContent = sealProfileRecordContentV1({ writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, record, mode, material: crypto.material, randomBytes: tweetnacl.randomBytes });
        account.rows.push({ id: record.id, revision: 2, content: profileContent });
        const notification = NotificationChannelCatalogRecordV1Schema.parse({ v: 1, channels: [{ v: 1,
            id: 'unknown-signing-channel', kind: 'webhook', url: 'https://notifications.example.test/unknown', topics: {}, signingSecretRef: null }] });
        const hosts = RemoteHostCatalogRecordV1Schema.parse({ v: 1, hosts: [{ id: 'unknown-ssh-host', name: 'SSH',
            createdAt: 1, updatedAt: 1, lastUsedAt: null, ssh: { target: 'user@host.example.test', authMode: 'password', passwordSecretRef: null } }] });
        const notificationContent = sealNotificationChannelCatalogContentV1({ writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, record: notification, mode, material: crypto.material });
        const hostContent = sealRemoteHostCatalogContentV1({ writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, record: hosts, mode, material: crypto.material });
        account.catalogRows.set(NOTIFICATION_CHANNELS_ROUTE_V1, { status: 'present', revision: 12, content: notificationContent });
        account.catalogRows.set(REMOTE_HOST_ROWS_ROUTE_V1, { status: 'present', revision: 14, content: hostContent });
        const original = account.raw;
        account.setEffect(async (path, body) => {
            if (path !== SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']) throw new Error('Expected only the original S2 intent');
            const input = SharedSavedSecretPromoteInputV1Schema.parse(body);
            expect(formatSharedSavedSecretRefV1(input.resourceId)).toBe(ref);
            expect(input.expectedSettingsVersion).toBe(7);
            expect(input.nextSettings === null).toBe(observation === 'unchanged-settings' || observation === 'top-only');
            if (input.nextSettings) {
                const opened = openAccountSettingsStoredContent({ content: input.nextSettings, encryption: crypto.encryption, expectedMode: mode });
                if (!opened.raw) throw new Error('Expected the canonical sent Settings candidate');
                account.raw = opened.raw;
                account.settingsVersion = 8;
            }
            for (const mutation of input.profileMutations) {
                if (!mutation.content) throw new Error('Expected a Profile attachment');
                account.rows[0] = { id: mutation.id, revision: 3, content: mutation.content };
            }
            if (observation !== 'top-only') account.referenceGuardRevision = 4;
            account.catalogRows.set(NOTIFICATION_CHANNELS_ROUTE_V1, { status: 'present', revision: 13,
                content: NotificationChannelCatalogMutationV1Schema.parse(input.notificationChannelMutation).content });
            account.catalogRows.set(REMOTE_HOST_ROWS_ROUTE_V1, { status: 'present', revision: 15,
                content: RemoteHostCatalogRowMutationV1Schema.parse(input.remoteHostMutation).content });
            const envelope = input.keyEnvelopes?.[0];
            const key = envelope ? await crypto.encryption!.decryptEncryptionKey(envelope.encryptedDataKey, { ...account.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive' }) : null;
            const resource = account.materialRow(input.resourceId, mode, input.storedContent, 1, key ?? undefined);
            if (!('resourceId' in resource)) throw new Error('Expected complete authoritative resource material');
            account.resources.set(input.resourceId, { ...resource,
                ...(envelope ? { recipientEnvelope: { encryptedDataKey: envelope.encryptedDataKey,
                    recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint } } : {}), entry: { ...resource.entry,
                audience: { accounts: [], teams: [], groups: [] } } });
            key?.fill(0);
            if (mode === 'e2ee') expect(JSON.stringify(input)).not.toContain('private-original-value');
            throw new TypeError('Lost response after accepting the complete full transaction');
        });
        const { createSavedSecretResourcesWithCatalogMutation } = await import('./savedSecretResourceOperations');
        const result = await createSavedSecretResourcesWithCatalogMutation({ scope: account.scope, referenceScope: 'full', resources: [draft],
            mutateCatalogs: ({ rawSettings, catalogs, resourceRefs }) => {
                ref = resourceRefs.get(draft.id)!;
                return {
                    settings: observation === 'unchanged-settings' || observation === 'top-only' ? rawSettings : { ...rawSettings, untouched: 'committed' },
                    catalogs: { ...catalogs, profileRecords: observation === 'top-only' ? catalogs.profileRecords : catalogs.profileRecords.map(current => ({ ...current,
                        secretBindings: { TOKEN: ref } })),
                        notificationChannels: { ...notification, channels: notification.channels.map(channel => ({ ...channel, signingSecretRef: ref })) },
                        remoteHostRecords: hosts.hosts.map(host => ({ ...host, ssh: { ...host.ssh, passwordSecretRef: ref } })) },
                };
            },
        });
        expect(result).toMatchObject({ ok: false, reason: 'outcome_unknown' });
        if (observation === 'changed-settings') { account.raw = { ...account.raw, untouched: 'different winner' }; account.settingsVersion = 9; }
        if (observation === 'changed-profile') account.rows[0] = { id: record.id, revision: 3, content: profileContent };
        if (observation === 'changed-notification') account.catalogRows.set(NOTIFICATION_CHANNELS_ROUTE_V1,
            { status: 'present', revision: 13, content: notificationContent });
        if (observation === 'changed-ssh') account.catalogRows.set(REMOTE_HOST_ROWS_ROUTE_V1,
            { status: 'present', revision: 15, content: hostContent });
        const verify = Reflect.get(result, 'verifyOutcome');
        const verified = typeof verify === 'function' ? await verify() : result;
        expect(verified).toMatchObject(observation === 'matching' || observation === 'unchanged-settings' || observation === 'top-only'
            ? { ok: true, settingsVersion: observation === 'matching' ? 8 : 7 }
            : { ok: false, reason: 'outcome_unknown' });
        expect(typeof verify).toBe('function');
        expect(account.writes.map(write => write.path)).toEqual([SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']]);
        expect([...account.resources.keys()].map(formatSharedSavedSecretRefV1)).toEqual([ref]);
        if (observation === 'unchanged-settings' || observation === 'top-only') expect(account.raw).toEqual(original);
    });
    it.each([
        ['plain', 'matching'], ['plain', 'changed-row'], ['plain', 'changed-resource'], ['plain', 'corrupt-resource'], ['plain', 'incomplete-audience'], ['plain', 'retired-scope'],
        ['e2ee', 'matching'], ['e2ee', 'changed-envelope'], ['e2ee', 'changed-account-key'],
    ] as const)('verifies an unknown compound credential commit only from exact authoritative material (%s, %s)', async (mode, observation) => {
        const account = await openAccount(mode);
        const path = '/v1/account/entity-rows/mcp';
        await withProfileAccount(account.scope, undefined, async (_context, accountMode, material) => {
            account.catalogRows.set(path, { status: 'present', revision: 4, content: sealMcpServerCatalogContentV1({
                writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE,
                mode: accountMode, material, catalog: McpServerCatalogV1Schema.parse({ v: 1, servers: [], bindings: [] }), randomBytes: tweetnacl.randomBytes,
            }) });
        });
        const draft = { id: 'unknown-draft-key', name: 'Imported key', kind: 'token' as const,
            encryptedValue: { _isSecretValue: true as const, value: 'secret-value' }, createdAt: 1, updatedAt: 1 };
        const second = { ...draft, id: 'unknown-second-key', name: 'Second key' };
        const candidate = McpServerCatalogV1Schema.parse({ v: 1, servers: [{ id: 'unknown-server', name: 'unknown-server',
            transport: 'stdio', stdio: { command: 'mcp-server', args: [] }, env: {
                TOKEN: { t: 'savedSecret', secretId: draft.id }, SECOND_TOKEN: { t: 'savedSecret', secretId: second.id } },
            createdAt: 1, updatedAt: 1 }], bindings: [] });
        let secondResourceId = '';
        account.setEffect(async (effectPath, body) => {
            if (effectPath !== SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']) throw new Error('Expected single S2 mutation');
            const input = SharedSavedSecretPromoteInputV1Schema.parse(body);
            const mutation = McpServerCatalogRowMutationV1Schema.parse(input.catalogMutations?.mcp);
            for (const created of [input, ...(input.additionalSavedSecretResources ?? [])]) {
                const envelope = created.keyEnvelopes?.[0];
                const key = envelope ? await getSyncSingleton().encryption!.decryptEncryptionKey(envelope.encryptedDataKey,
                    { dataKeyPurpose: 'saved-secret', workClass: 'interactive', serverId: account.scope.serverId, accountId: account.scope.accountId }) : null;
                const resource = account.materialRow(created.resourceId, mode, created.storedContent, 1, key ?? undefined);
                if ((observation !== 'incomplete-audience' || created.resourceId !== secondResourceId) && 'resourceId' in resource) {
                    account.resources.set(resource.resourceId, { ...resource,
                        ...(envelope ? { recipientEnvelope: { encryptedDataKey: envelope.encryptedDataKey,
                            recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint } } : {}), entry: { ...resource.entry,
                        audience: { accounts: [], teams: [], groups: [] } } });
                }
                key?.fill(0);
            }
            account.catalogRows.set(path, { status: 'present', revision: 5, content: mutation.content });
            throw new TypeError('Connection lost after the atomic commit');
        });
        const { createSavedSecretResourcesWithCatalogMutation } = await import('./savedSecretResourceOperations');
        const result = await createSavedSecretResourcesWithCatalogMutation({ scope: account.scope, resources: [draft, second], catalogKeys: ['mcp'],
            mutateCatalogs: ({ resourceRefs }) => {
                const secondRef = parseSavedSecretRefV1(resourceRefs.get(second.id)!);
                if (secondRef.kind !== 'shared_resource') throw new Error('Expected the prepared Saved Secret reference');
                secondResourceId = secondRef.resourceId;
                return { catalogs: { mcp: remapMcpServerCatalogSavedSecretReferencesV1(candidate, Object.fromEntries(resourceRefs)) } };
            },
        });
        expect(result).toMatchObject({ ok: false, reason: 'outcome_unknown' });
        if (observation === 'changed-row') account.catalogRows.set(path, { status: 'present', revision: 5,
            content: { t: 'plain', v: { v: 1, servers: [], bindings: [] } } });
        if (observation === 'changed-resource') account.materialRow(secondResourceId, 'plain', sealSavedSecretResourceStoredContentV1({
            resourceId: secondResourceId, mode: 'plain', content: { v: 1, name: second.name, kind: second.kind, value: 'different-material' },
        }), 1);
        if (observation === 'corrupt-resource') account.resources.set(secondResourceId, { entry: {
            materialStatus: 'resource_corrupt', relationship: 'owner',
            repair: { kind: 'delete_resource', resourceId: secondResourceId, expectedRevision: 1 },
        } });
        if (observation === 'changed-envelope') {
            const resource = account.resources.get(secondResourceId);
            if (!resource || !('resourceId' in resource) || !resource.recipientEnvelope) throw new Error('Expected committed encrypted material');
            account.resources.set(secondResourceId, { ...resource, recipientEnvelope: { ...resource.recipientEnvelope,
                recipientContentPublicKeyFingerprint: 'different-content-key' } });
        }
        if (observation === 'retired-scope') {
            // Changing focus keeps a captured Home valid; dispose its credential fixture to retire it.
            await connection?.dispose();
            await openAccount('plain', { home: 'verification-other-home' });
        }
        if (observation === 'changed-account-key') account.setBeforeMaterialRead(() => account.rotateServerContentKey());
        const finalTrustReads: string[] = [];
        if (mode === 'e2ee' && observation === 'matching') {
            let materialRead = false;
            account.setBeforeMaterialRead(() => { materialRead = true; });
            account.setTrustReadObserver(path => { if (materialRead) finalTrustReads.push(path); });
        }
        const verify = Reflect.get(result, 'verifyOutcome');
        const verified = typeof verify === 'function' ? await verify() : result;
        expect(verified).toMatchObject(observation === 'matching' ? { ok: true } : { ok: false, reason: 'outcome_unknown' });
        expect(account.writes.map(write => write.path)).toEqual([SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']]);
        expect(account.resources.size).toBe(2);
        if (mode === 'e2ee' && observation === 'matching') expect(finalTrustReads).toEqual(['/v1/account/encryption/currentness']);
    });
    it.each(['rename', 'rotate'] as const)('current picker %s preserves resource identity and never recreates a Settings credential', async action => {
        const account = await openAccount();
        account.materialRow('managed-key', 'plain', sealSavedSecretResourceStoredContentV1({
            resourceId: 'managed-key', mode: 'plain', content: { v: 1, name: 'Managed key', kind: 'token', value: 'first-value' },
        }), 3);
        account.setEffect((path, body) => {
            if (path !== SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update']) throw new Error('Expected resource update');
            const input = SharedSavedSecretUpdateInputV1Schema.parse(body);
            account.materialRow(input.resourceId, 'plain', input.storedContent, 4);
            return Response.json({ resourceId: input.resourceId, revision: 4 });
        });
        const hook = await renderHook(() => useSavedSecretCatalog({ scope: account.scope, includeMaterial: true }));
        await act(async () => { await hook.getCurrent().reload(); });
        const secret = hook.getCurrent().materializedSecrets[0];
        if (!secret) throw new Error('Expected actual opened resource material');
        const applied = action === 'rename' ? await hook.getCurrent().personalMutations.rename(secret, 'Renamed key')
            : await hook.getCurrent().personalMutations.rotate(secret, 'second-value');
        expect(applied).toBe(true);
        const input = SharedSavedSecretUpdateInputV1Schema.parse(account.writes[0]?.body);
        expect(account.writes.map(write => write.path)).toEqual([SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update']]);
        expect(input).toMatchObject({ resourceId: 'managed-key', expectedRevision: 3 });
        expect(openSavedSecretResourceStoredContentV1({ resourceId: input.resourceId, mode: 'plain', storedContent: input.storedContent }))
            .toMatchObject({ name: action === 'rename' ? 'Renamed key' : 'Managed key', value: action === 'rotate' ? 'second-value' : 'first-value' });
        expect(account.raw.secrets ?? []).toEqual([]);
    });
    it('a mounted picker retains its initiating Home scope when the active Home changes', async () => {
        const account = await openAccount();
        account.materialRow('initiating-home-key', 'plain', sealSavedSecretResourceStoredContentV1({
            resourceId: 'initiating-home-key', mode: 'plain', content: { v: 1, name: 'Initiating Home key', kind: 'token', value: 'first-value' },
        }), 1);
        await refreshSavedSecretCatalog(account.scope);
        const { SavedSecretPickerModal } = await import('@/components/ui/forms/valueRefs/SavedSecretPickerModal');
        const onClose = vi.fn();
        const onSelect = vi.fn();
        const pickerProps = { scope: account.scope, onClose, referenceSelection: { selected: null, onSelect } };
        const screen = await renderScreen(React.createElement(SavedSecretPickerModal, pickerProps));
        const capturedCatalog = await renderHook(() => useSavedSecretCatalog({ scope: account.scope }));
        await waitForTestEvent(screen.subscribe, () =>
            expect(screen.findByTestId('saved-secret-picker:saved:happier:shared-secret:v1:initiating-home-key')).toBeTruthy());
        const initiatingConnection = connection;
        let otherHomeWrites: typeof account.writes = [];
        await act(async () => {
            await initiatingConnection?.dispose();
            const other = await openAccount('plain', { home: '-other' });
            otherHomeWrites = other.writes;
            other.materialRow('other-home-key', 'plain', sealSavedSecretResourceStoredContentV1({
                resourceId: 'other-home-key', mode: 'plain', content: { v: 1, name: 'Other Home key', kind: 'token', value: 'other-value' },
            }), 1);
            await refreshSavedSecretCatalog(other.scope);
        });
        expect(onClose).not.toHaveBeenCalled();
        expect(onSelect).not.toHaveBeenCalled();
        expect(screen.findByTestId('saved-secret-picker:saved:happier:shared-secret:v1:other-home-key')).toBeNull();
        expect(await capturedCatalog.getCurrent().personalMutations.create({ name: 'Retired draft', value: 'old-home-value' })).toBeNull();
        expect(account.writes).toEqual([]);
        expect(otherHomeWrites).toEqual([]);
        await capturedCatalog.unmount();
    });
    it('an E2EE Account can use an owned resource explicitly converted to Plain', async () => {
        const account = await openAccount('e2ee');
        account.materialRow('plain-trust-resource', 'plain', sealSavedSecretResourceStoredContentV1({
            resourceId: 'plain-trust-resource', mode: 'plain', content: { v: 1, name: 'Converted key', kind: 'token', value: 'resource-value' },
        }), 3);
        expect(await withProfileAccount(account.scope, undefined, context =>
            readSavedSecretReferenceInContext(context, 'happier:shared-secret:v1:plain-trust-resource')))
            .toEqual({ ok: true, value: 'resource-value', revision: 3 });
        expect(account.writes).toEqual([]);
    });
    it('private resource credentials remain usable without Account material for an owned Plain resource on a keyless E2EE Account', async () => {
        const account = await openAccount('plain');
        account.materialRow('keyless-plain-resource', 'plain', sealSavedSecretResourceStoredContentV1({
            resourceId: 'keyless-plain-resource', mode: 'plain', content: { v: 1, name: 'Plain key', kind: 'token', value: 'plain-resource-value' },
        }), 4);
        account.setPersistedMode('e2ee');
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        try {
            expect(await readSavedSecretReferenceInContext(context, 'happier:shared-secret:v1:keyless-plain-resource'))
                .toEqual({ ok: true, value: 'plain-resource-value', revision: 4 });
            expect(account.writes).toEqual([]);
        } finally { context.dispose(); }
    });
    it('withdraws an encrypted Saved Secret audience from a keyless E2EE Account', async () => {
        const account = await openAccount('plain');
        const resourceId = 'private-database-login';
        account.setPersistedMode('e2ee');
        account.setEffect((path, body) => {
            expect(path).toBe(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.grants.set']);
            expect(SharedSavedSecretGrantsSetInputV1Schema.parse(body)).toEqual({
                resourceId, expectedRevision: 4, accountGrants: [], teamGrants: [], groupGrants: [],
            });
            return Response.json({ resourceId, revision: 5 });
        });
        expect(await setSavedSecretResourceGrants({
            scope: account.scope, resourceId, expectedRevision: 4, encryptionMode: 'e2ee',
            accountGrants: [], teamGrants: [], groupGrants: [],
        })).toEqual({ ok: true, resourceId, revision: 5 });
    });
    it.each(['rename', 'rotate'] as const)('keyless E2EE Account never writes an owned Plain resource back as Plain (%s)', async action => {
        const account = await openAccount('plain');
        account.materialRow('keyless-update-resource', 'plain', sealSavedSecretResourceStoredContentV1({
            resourceId: 'keyless-update-resource', mode: 'plain', content: { v: 1, name: 'Plain key', kind: 'token', value: 'original-value' },
        }), 3);
        account.setPersistedMode('e2ee');
        account.setEffect(() => { throw new Error('No Plain write may be sent on an E2EE Account'); });
        const hook = await renderHook(() => useSavedSecretCatalog({ scope: account.scope, includeMaterial: true }));
        await act(async () => { await hook.getCurrent().reload(); });
        const secret = hook.getCurrent().usableSecrets[0];
        if (!secret) throw new Error('Expected the owned Plain material');
        // Account.encryptionMode is the authority: without Account material the
        // write cannot be sealed E2EE, so it is refused rather than landing Plain.
        const result = action === 'rename'
            ? await hook.getCurrent().personalMutations.rename(secret, 'Renamed key')
            : await hook.getCurrent().personalMutations.rotate(secret, 'new-value');
        expect(result).toBe(false);
        expect(account.writes).toEqual([]);
    });
    it('resource-only picker opens owned Plain material on a keyless E2EE Account', async () => {
        const account = await openAccount('plain');
        account.materialRow('keyless-picker-resource', 'plain', sealSavedSecretResourceStoredContentV1({
            resourceId: 'keyless-picker-resource', mode: 'plain', content: { v: 1, name: 'Existing key', kind: 'token', value: 'plain-resource-value' },
        }), 4);
        account.setPersistedMode('e2ee');
        const picker = await renderHook(() => useSavedSecretCatalog({ scope: account.scope, includeMaterial: true }));
        await act(async () => { await refreshSavedSecretCatalog(account.scope).catch(() => undefined); });
        expect(picker.getCurrent().usableSecrets).toMatchObject([{
            id: 'happier:shared-secret:v1:keyless-picker-resource', encryptedValue: { value: 'plain-resource-value' },
        }]);
        expect(account.writes).toEqual([]);
        await picker.unmount();
    });
    it('reference reads refuse persisted Account mode drift during material capture', async () => {
        const account = await openAccount('plain');
        account.materialRow('mode-drift-resource', 'plain', sealSavedSecretResourceStoredContentV1({
            resourceId: 'mode-drift-resource', mode: 'plain', content: { v: 1, name: 'Key', kind: 'token', value: 'private-value' },
        }), 4);
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        try {
            expect(await context.resolveAccountMode()).toBe('plain');
            account.setBeforeMaterialRead(() => {
                account.setPersistedMode('e2ee');
                // The Home announces the change; the read in flight may not disclose under the old mode.
                invalidateAccountEncryptionModeCacheForChanges([{ kind: 'account', entityId: 'self', hint: { encryptionMode: 'e2ee' } }],
                    { serverId: account.scope.serverId });
            });
            expect(await readSavedSecretReferenceInContext(context, 'happier:shared-secret:v1:mode-drift-resource'))
                .toEqual({ ok: false, reason: 'unavailable' });
            expect(account.writes).toEqual([]);
        } finally { context.dispose(); }
    });
    it('reference reads refuse E2EE material whose own envelope cannot authenticate its content', async () => {
        const account = await openAccount('e2ee');
        const contentKey = new Uint8Array(32).fill(9);
        const wrongEnvelopeKey = new Uint8Array(32).fill(8);
        const row = account.materialRow('locked-resource', 'e2ee', sealSavedSecretResourceStoredContentV1({
            resourceId: 'locked-resource', mode: 'e2ee', resourceDataKey: contentKey,
            content: { v: 1, name: 'Locked key', kind: 'token', value: 'resource-value' }, randomBytes: tweetnacl.randomBytes,
        }), 3, contentKey);
        const encryption = getSyncSingleton().encryption;
        if (!('resourceId' in row) || !row.recipientEnvelope || !encryption) throw new Error('Expected genuine E2EE material');
        account.resources.set(row.resourceId, { ...row, recipientEnvelope: { ...row.recipientEnvelope,
            encryptedDataKey: encryptDataKeyForRecipientV0(wrongEnvelopeKey, encodeBase64(encryption.contentDataKey, 'base64')),
        } });
        expect(await withProfileAccount(account.scope, undefined, context =>
            readSavedSecretReferenceInContext(context, 'happier:shared-secret:v1:locked-resource')))
            .toEqual({ ok: false, reason: 'unavailable', diagnosticCode: 'saved_secret_material_authentication_failed' });
        expect(account.writes).toEqual([]);
    });
    it('opens a Saved Secret written to the current recipient of a recovered Account', async () => {
        const rotated = createRotatedAccountFixture('secret-owner');
        const account = await openAccount('e2ee', { rotated });
        const { recipient } = createTeamSecretRecipient();
        const ownerProof = await enrollFixtureRecipient(account.homeId, account.scope.accountId, rotated.secret);
        account.setEffect(path => {
            expect(path).toBe(PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH);
            return Response.json({ contentEncryptionMode: 'e2ee', recipients: [
                { ...recipient, account: { ...recipient.account, accountId: account.scope.accountId }, ...ownerProof },
            ] });
        });
        await withProfileAccount(account.scope, undefined, async context => {
            const { encryption } = await context.resolveAccountEncryption();
            if (!encryption) throw new Error('Expected the recovered Account cipher');
            const resourceId = 'recovered-account-secret';
            const content = { v: 1 as const, name: 'Recovered Account key', kind: 'token' as const, value: 'fixture-value' };
            const dataKey = tweetnacl.randomBytes(32);
            try {
                const { encryptedDataKey, recipientContentPublicKeyFingerprint } =
                    await sealOwnerSavedSecretResourceEnvelope(context, dataKey, encryption);
                account.materialRow(resourceId, 'e2ee', sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee',
                    content, resourceDataKey: dataKey, randomBytes: tweetnacl.randomBytes }), 3, undefined, 'owner', {
                    name: content.name, kind: content.kind, recipientEnvelope: { encryptedDataKey, recipientContentPublicKeyFingerprint },
                });
            } finally { dataKey.fill(0); }
            const result = await readSavedSecretReferenceInContext(context, `happier:shared-secret:v1:${resourceId}`,
                undefined, { expectedRevision: 3, requireManage: true });
            expect(result).toEqual({ ok: true, value: content.value, revision: 3 });
        });
    });
    it.each(['mcp.servers.list', 'connected catalog', 'providers.connections.describe'] as const)(
        '%s leaves older Secrets for App opening', async actionId => {
        const { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } = await import('@happier-dev/protocol/providers/connections/connectionRowsV1');
        const older = { id: 'read-old-key', name: 'Old key', kind: 'token' as const,
            encryptedValue: { _isSecretValue: true as const, value: 'made-up-old-value' }, createdAt: 1, updatedAt: 2 };
        const account = await openAccount();
        account.raw = { ...account.raw, secrets: [older],
            mcpServersSettingsV1: { v: 1, strictMode: false, bindings: [], servers: [{ id: 'old-server', name: 'old-server', transport: 'stdio',
                stdio: { command: 'server', args: [] }, env: { TOKEN: { t: 'savedSecret', secretId: older.id } }, createdAt: 1, updatedAt: 1 }] },
            providerSettingsV1: { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [{ v: 1, id: 'work',
                source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' }, role: 'named',
                displayName: 'Work', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
                secretBindingsByConnectionId: { work: { account: { apiKey: older.id } } } },
            connectedAccountServiceConfigurationsV1: { v: 1, entries: [{ service: { pluginId: 'happier.provider.openai', localId: 'openai' },
                modeId: 'api-key', revision: '1', values: {}, secretRefs: { apiKey: older.id } }] } };
        account.setEffect((path, body) => {
            if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']) {
                throw new Error('An ordinary reader must never promote a retained Saved Secret');
            }
            account.catalogRows.set(path, { status: 'present', revision: 1, content: Reflect.get(Object(body), 'content') });
            return Response.json({ status: 'updated', revision: 1, cursor: 1 });
        });
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const read = async (context: Readonly<{ surface: 'ui'; authority: 'present_user' } | typeof agentCaller>) => {
            if (actionId === 'connected catalog') {
                const { readConnectedAccountCatalog, readConnectedAccountCatalogInContext } = await import('@/sync/api/account/apiConnectedAccountCatalog');
                return context.surface === 'ui'
                    ? readConnectedAccountCatalog(account.scope, 'configurations')
                    : withProfileAccount(account.scope, undefined, captured =>
                        readConnectedAccountCatalogInContext(captured, 'configurations'));
            }
            return createDefaultActionExecutor().execute(actionId, {},
                { ...context, serverId: account.scope.serverId, expectedAccountId: account.scope.accountId });
        };
        const moved = () => account.writes.filter(write => write.path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']).length;
        const byAgent = await read(agentCaller);
        expect(moved(), JSON.stringify(byAgent)).toBe(0);
        expect(account.raw.secrets).toEqual([older]);
        const byPerson = await read({ surface: 'ui', authority: 'present_user' });
        expect(moved(), JSON.stringify(byPerson)).toBe(0);
        expect(account.raw.secrets).toEqual([older]);
    });
    it('picker retains resource provenance but refuses stale material after a Home read failure', async () => {
        const account = await openAccount();
        account.materialRow('retained-key', 'plain', sealSavedSecretResourceStoredContentV1({
            resourceId: 'retained-key', mode: 'plain', content: { v: 1, name: 'Retained key', kind: 'token', value: 'private-value' },
        }), 4);
        const hook = await renderHook(() => useSavedSecretCatalog({ scope: account.scope, includeMaterial: true }));
        await act(async () => { await hook.getCurrent().reload(); });
        expect(hook.getCurrent().entries).toEqual([expect.objectContaining({
            ref: 'happier:shared-secret:v1:retained-key', relationship: 'owner', ownerAccountId: account.scope.accountId,
        })]);
        account.setMaterialReadStatus(503);
        await act(async () => { await hook.getCurrent().reload().catch(() => undefined); });
        await vi.waitFor(() => {
            expect(getSavedSecretCatalogSnapshot(account.scope)).toMatchObject({ status: 'error', stale: true, materializedSecrets: [] });
            expect(hook.getCurrent()).toMatchObject({ status: 'error', stale: true, usableSecrets: [], materializedSecrets: [] });
        });
        expect(hook.getCurrent().entries).toEqual([expect.objectContaining({ ref: 'happier:shared-secret:v1:retained-key' })]);
        expect(hook.getCurrent().resolveReference('happier:shared-secret:v1:retained-key')).toMatchObject({
            status: 'temporarily_unavailable', secret: null,
        });
        await hook.unmount();
    });
    it.each([false, true])('picker deletes owned corruption by its opaque retained identity (retry: %s)', async (retry) => {
        const account = await openAccount();
        await vi.waitFor(() => expect(storage.getState().settingsVersion).toBe(7));
        const ownerCorruption = { materialStatus: 'resource_corrupt' as const, relationship: 'owner' as const,
            repair: { kind: 'delete_resource' as const, resourceId: 'opaque-row-id', expectedRevision: -3 } };
        const recipientCorruption = { materialStatus: 'resource_corrupt' as const, relationship: 'recipient' as const, repair: null };
        account.resources.set('opaque-row-id', { entry: ownerCorruption });
        account.resources.set('corrupt-recipient', { entry: recipientCorruption });
        const hook = await renderHook(() => useSavedSecretCatalog({ scope: account.scope }));
        await act(async () => { await hook.getCurrent().reload(); });
        expect(hook.getCurrent()).toMatchObject({ entries: [], usableSecrets: [],
            corruptEntries: [ownerCorruption, recipientCorruption] });
        let attempts = 0;
        account.setEffect(() => {
            if (++attempts === 1 && retry) {
                account.resources.set('opaque-row-id', { entry: { ...ownerCorruption,
                    repair: { ...ownerCorruption.repair, expectedRevision: -2 } } });
                return Response.json({ error: 'resource_changed' }, { status: 409 });
            }
            account.resources.delete('opaque-row-id');
            return Response.json({ resourceId: 'opaque-row-id' });
        });
        await act(async () => {
            expect(await hook.getCurrent().deleteCorruptResource(ownerCorruption)).toEqual({ ok: true });
        });
        expect(getSavedSecretCatalogSnapshot(account.scope)?.corruptEntries).toEqual([recipientCorruption]);
        expect(account.writes).toEqual([expect.objectContaining({ body: expect.objectContaining({
            resourceId: 'opaque-row-id', expectedRevision: -3, expectedSettingsVersion: 7,
        }) }), ...(retry ? [expect.objectContaining({ body: expect.objectContaining({
            resourceId: 'opaque-row-id', expectedRevision: -2, expectedSettingsVersion: 7,
        }) })] : [])]);
        expect(hook.getCurrent().corruptEntries).toEqual([recipientCorruption]);
        await hook.unmount();
    });
    it('successful private deletion replaces a catalog read captured before the delete without remounting', async () => {
        const account = await openAccount();
        await vi.waitFor(() => expect(storage.getState().settingsVersion).toBe(7));
        const content = { t: 'plain' as const, v: { v: 1 as const, name: 'Temporary key', kind: 'token' as const, value: 'dummy' } };
        account.materialRow('deleted-key', 'plain', content);
        account.materialRow('retained-key', 'plain', content);
        const hook = await renderHook(() => useSavedSecretCatalog({ scope: account.scope, includeMaterial: true }));
        await act(async () => { await hook.getCurrent().reload(); });
        expect(hook.getCurrent().usableSecrets).toHaveLength(2);
        let deliverRead!: () => void;
        let readCaptured!: () => void;
        const captured = new Promise<void>(resolve => { readCaptured = resolve; });
        const delivery = new Promise<void>(resolve => { deliverRead = resolve; });
        account.setBeforeMaterialRead(async () => {
            account.setBeforeMaterialRead(undefined);
            readCaptured();
            await delivery;
        });
        let beforeDelete!: Promise<void>;
        await act(async () => { beforeDelete = hook.getCurrent().reload(); await captured; });
        let acknowledgeDelete!: () => void;
        const acknowledged = new Promise<void>(resolve => { acknowledgeDelete = resolve; });
        account.setEffect(() => {
            account.resources.delete('deleted-key');
            acknowledgeDelete();
            return Response.json({ resourceId: 'deleted-key' });
        });
        let deletion!: Promise<Awaited<ReturnType<typeof deleteSavedSecretResource>>>;
        try {
            await act(async () => {
                deletion = deleteSavedSecretResource({ scope: account.scope, resourceId: 'deleted-key',
                    expectedRevision: 3, expectedSettingsVersion: 7, confirmedByPresentUser: true });
                await acknowledged;
            });
            // Receipt reconciliation must publish without waiting for a held
            // pre-delete read. The same mounted consumer observes the change.
            await vi.waitFor(() => expect(getSavedSecretCatalogSnapshot(account.scope)?.data?.map(entry => entry.ref))
                .toEqual(['happier:shared-secret:v1:retained-key']));
            expect(hook.getCurrent().entries.map(entry => entry.ref)).toEqual(['happier:shared-secret:v1:retained-key']);
            deliverRead();
            await act(async () => {
                expect(await deletion).toEqual({ ok: true });
                await beforeDelete;
            });
            expect(hook.getCurrent().entries.map(entry => entry.ref)).toEqual(['happier:shared-secret:v1:retained-key']);
            expect(hook.getCurrent().usableSecrets.map(secret => secret.id)).toEqual(['happier:shared-secret:v1:retained-key']);
            await vi.waitFor(() => expect(getSavedSecretCatalogSnapshot(account.scope)).toMatchObject({ status: 'ready', stale: false }));
        } finally {
            deliverRead();
            await deletion;
            await hook.unmount();
        }
    });
    it.each(['plain', 'e2ee'] as const)('lets the owner of a Broker-backed %s Saved Secret confirm local removal from an App without the Home pin', async mode => {
        const account = await openAccount(mode);
        if (mode === 'plain') {
            vi.stubGlobal('location', new URL('http://tauri.localhost/'));
            vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
            onTestFinished(() => { vi.unstubAllGlobals(); });
        }
        const resourceId = 'retained-broker-secret';
        const expectedRevision = 3;
        const brokerId = 'private-broker';
        const wrappingKey = { keyId: 'broker-key',
            publicKey: encodeBase64((await createXWingDraft11Recipient(new Uint8Array(32).fill(10))).publicKey, 'base64url') };
        const oldEntry = await prepareInstalledBrokerEntry({
            homeId: account.homeId, accountId: account.scope.accountId, isCurrent: () => true,
            encryptionMode: mode,
            credentials: { token: createAccountTokenForTests(account.scope.accountId, { currentAccount: true }),
                ...(mode === 'e2ee' ? { secret: encodeBase64(new Uint8Array(32).fill(9), 'base64url') } : {}) },
        }, {
            brokerId, wrappingKey, secret: 'provider-credential',
            entry: { entryId: '9187942e-ac83-419e-895c-cb080e0f6131', entryVersion: 1, authenticationModeId: BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1,
                ref: { savedSecret: resourceId, revision: expectedRevision }, settings: {}, destination: null },
        });
        if (!oldEntry) throw new Error('Expected the old App to enroll a Broker entry');
        if (mode === 'plain') {
            await removeDeviceLocalStorageString(await plainInstalledBrokerSignerKey(account.homeId, account.scope.accountId));
        }
        const { signedEntry, entryDigest } = oldEntry;
        const key = new Uint8Array(32).fill(13);
        const common = { name: 'Deployment key', kind: 'token' as const, brokerEntry: { signedEntry, entryDigest } };
        account.materialRow(resourceId, mode, sealSavedSecretResourceStoredContentV1(mode === 'plain'
            ? { mode, resourceId, content: { v: 4, ...common } }
            : { mode, resourceId, content: { v: 1, ...common, value: 'provider-credential' },
                resourceDataKey: key, randomBytes: tweetnacl.randomBytes }), expectedRevision, key);
        const homeOrigin = `https://${account.homeId.replace(/^srv_/, '').replace('secret_operations_', 'saved-secret-operations-')}.test`;
        const config = appConfig.loadAppConfig();
        const pinnedConfig: appConfig.AppConfig = { ...config, happierCloudBrokerPin: {
            v: 1, homeOrigin, homeId: account.homeId, brokerId, wrappingKey, proofLifetimeMs: 55_000,
            callbackUrl: 'https://broker.example.test/oauth/callback', appCallbackUrl: 'happier://broker/callback',
        } };
        const installedPin = vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ ...config, happierCloudBrokerPin: undefined });
        const confirmDeletion = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        const options = { scope: account.scope, resourceId, expectedRevision, expectedSettingsVersion: 7, confirmDeletion };
        let refusedWithdrawals = 0;
        account.setEffect((path, body) => {
            expect(path).toBe(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.delete']);
            if (body && typeof body === 'object' && 'brokerWithdrawal' in body) {
                // The App signs with the key it has. Only the service knows whether that key took the entry over.
                refusedWithdrawals += 1;
                return Response.json({ ok: false, errorCode: 'broker_signer_unavailable', error: 'broker_signer_unavailable' }, { status: 403 });
            }
            expect(body).toMatchObject({ resourceId, expectedRevision, removeWithoutBrokerWithdrawal: true });
            expect(body).not.toHaveProperty('brokerWithdrawal');
            account.resources.delete(resourceId);
            return Response.json({ resourceId });
        });
        try {
            expect(await deleteSavedSecretResource(options)).toMatchObject({
                ok: false, failure: { code: 'approval_canceled' },
            });
            expect(confirmDeletion).toHaveBeenLastCalledWith(expect.objectContaining({ brokerWithdrawalUnavailable: true, allowedForDeployments: true }));
            expect(account.writes).toEqual([]);
            expect(account.resources.has(resourceId)).toBe(true);
            installedPin.mockReturnValue(pinnedConfig);
            if (mode === 'plain') {
                expect(await updateSavedSecretResource({ scope: account.scope, resourceId, expectedRevision,
                    nextValue: 'replacement-credential', decryptDataKeyEnvelope: async () => key.slice(),
                })).toMatchObject({ ok: false, failure: { code: 'broker_signer_unavailable' } });
                expect(account.writes).toEqual([]);
            }
            expect(await deleteSavedSecretResource(options)).toMatchObject({ ok: false });
            expect(confirmDeletion).toHaveBeenLastCalledWith(expect.objectContaining({ brokerWithdrawalUnavailable: true, allowedForDeployments: true }));
            expect(refusedWithdrawals).toBe(mode === 'plain' ? 0 : 1);
            expect(account.resources.has(resourceId)).toBe(true);
            account.writes.length = 0;
            installedPin.mockReturnValue({ ...config, happierCloudBrokerPin: undefined });
            expect(await deleteSavedSecretResource(options)).toEqual({ ok: true });
            expect(confirmDeletion).toHaveBeenLastCalledWith(expect.objectContaining({ brokerWithdrawalUnavailable: true, allowedForDeployments: true }));
            expect(account.writes).toHaveLength(1);
            expect(account.resources.has(resourceId)).toBe(false);
        } finally { installedPin.mockRestore(); }
    });
    it.each(['plain', 'e2ee'] as const)('private %s deletion checks references without rewriting retained Account settings', async mode => {
        const account = await openAccount(mode);
        // A retained source root can still need ordinary Settings normalization.
        // A reference census must leave that independent write to its owner.
        account.raw = { ...account.raw, pinnedSessionKeysV1: [] };
        const resourceId = 'unreferenced-private-key';
        const settingsVersion = account.settingsVersion;
        account.setEffect((_path, body) => {
            const input = SharedSavedSecretDeleteInputV1Schema.parse(body);
            if (input.expectedSettingsVersion !== account.settingsVersion) {
                return Response.json({ error: 'settings_conflict' }, { status: 409 });
            }
            expect(input).toMatchObject({ resourceId, expectedRevision: 1 });
            expect(input.referenceCensus.opaquePresetReferences).toEqual({ presets: [], snapshots: [] });
            return Response.json({ resourceId });
        });
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        try {
            const execute = createUiPersonalSavedSecretActionExecute(context, createHomeDomainActionExecutorForScope(account.scope));
            expect(await execute({ actionId: 'secrets.delete', input: { secretId: resourceId, expectedUpdatedAt: 1 },
                context: { surface: 'ui' } })).toEqual({ deleted: true });
            expect(account.settingsVersion).toBe(settingsVersion);
            expect(account.writes.map(write => write.path)).toEqual([SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.delete']]);
        } finally { context.dispose(); }
    });
    it('deletes an ordinary Saved Secret and publishes the receipt during a material-read outage', async () => {
        const account = await openAccount();
        account.materialRow('deleted-key', 'plain', { t: 'plain', v: { v: 1, name: 'Temporary key', kind: 'token', value: 'dummy' } });
        const release = observeSavedSecretCatalog(account.scope);
        await refreshSavedSecretCatalog(account.scope);
        expect(getSavedSecretCatalogSnapshot(account.scope)?.data).toHaveLength(1);
        account.setMaterialReadStatus(503);
        account.setEffect((path, body) => {
            expect(path).toBe(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.delete']);
            const input = SharedSavedSecretDeleteInputV1Schema.parse(body);
            expect(input).toMatchObject({ resourceId: 'deleted-key', expectedRevision: 3 });
            expect(input).not.toHaveProperty('brokerWithdrawal');
            expect(input).not.toHaveProperty('removeWithoutBrokerWithdrawal');
            account.resources.delete('deleted-key');
            return Response.json({ resourceId: 'deleted-key' });
        });
        try {
            expect(await deleteSavedSecretResource({ scope: account.scope, resourceId: 'deleted-key',
                expectedRevision: 3, expectedSettingsVersion: 7, confirmedByPresentUser: true })).toEqual({ ok: true });
            expect(getSavedSecretCatalogSnapshot(account.scope)?.data).toEqual([]);
            expect(getSavedSecretCatalogSnapshot(account.scope)?.materializedSecrets).toEqual([]);
        } finally { release(); }
    });
    it.each([true, false])('reconciles an unacknowledged private Saved Secret deletion (removed: %s)', async removed => {
        const account = await openAccount();
        const resourceId = 'private-key';
        const path = SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.delete'];
        account.materialRow(resourceId, 'plain', { t: 'plain', v: { v: 1, name: 'Temporary key', kind: 'token', value: 'dummy' } });
        const release = observeSavedSecretCatalog(account.scope);
        try {
            await refreshSavedSecretCatalog(account.scope);
            expect(getSavedSecretCatalogSnapshot(account.scope)?.data).toHaveLength(1);
            account.setEffect(() => {
                if (removed) account.resources.delete(resourceId);
                throw new TypeError('Lost deletion response');
            });
            const result = await deleteSavedSecretResource({ scope: account.scope, resourceId,
                expectedRevision: 3, expectedSettingsVersion: 7, confirmedByPresentUser: true });
            expect(account.writes.filter(write => write.path === path)).toHaveLength(1);
            if (removed) {
                expect(result).toEqual({ ok: true });
                expect(getSavedSecretCatalogSnapshot(account.scope)?.data).toEqual([]);
            } else {
                expect(result).toMatchObject({ ok: false, reason: 'outcome_unknown' });
                expect(getSavedSecretCatalogSnapshot(account.scope)?.data).toHaveLength(1);
            }
        } finally { release(); }
    });
    it('rejects a delayed committed update receipt after deletion when the displayed inventory never contained its revision', async () => {
        const account = await openAccount();
        await vi.waitFor(() => expect(storage.getState().settingsVersion).toBe(7));
        applySavedSecretCatalogPage({ scope: account.scope, entries: [], observedAt: 1 });
        account.materialRow('resource-a', 'plain', { t: 'plain', v: { v: 1, name: 'Key', kind: 'token', value: 'private-value' } });
        const committed = createDeferred<void>();
        const delivery = createDeferred<void>();
        account.setEffect(async (path, body) => {
            if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update']) {
                const input = SharedSavedSecretUpdateInputV1Schema.parse(body);
                account.materialRow(input.resourceId, 'plain', input.storedContent, 4);
                committed.resolve();
                await delivery.promise;
                return Response.json({ resourceId: input.resourceId, revision: 4 });
            }
            if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.delete']) {
                account.resources.delete('resource-a');
                account.setMaterialReadStatus(503);
                return Response.json({ resourceId: 'resource-a' });
            }
            throw new Error(`Unexpected mutation: ${path}`);
        });
        const update = updateSavedSecretResource({ scope: account.scope, resourceId: 'resource-a', expectedRevision: 3,
            nextName: 'Delayed update', decryptDataKeyEnvelope: async () => null });
        try {
            await committed.promise;
            expect(await deleteSavedSecretResource({ scope: account.scope, resourceId: 'resource-a', expectedRevision: 4,
                expectedSettingsVersion: 7, confirmedByPresentUser: true })).toEqual({ ok: true });
            expect(getSavedSecretCatalogSnapshot(account.scope)?.data).toEqual([]);
            delivery.resolve();
            expect(await update).toEqual({ ok: true });
            expect(getSavedSecretCatalogSnapshot(account.scope)?.data).toEqual([]);
            expect(getSavedSecretCatalogSnapshot(account.scope)?.materializedSecrets).toEqual([]);
        } finally {
            delivery.resolve();
            await update;
        }
    });
    it.each([{ teams: true, vault: false }, { teams: false, vault: false }, { teams: false, vault: true }])('current picker creates private resource material without recreating Settings secrets (%j)', async ({ teams, vault }) => {
        const account = await openAccount('plain', { teams });
        const storeIn = { contribution: { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' },
            account: 'vault-account', vaultId: 'vault', machineId: 'vault-machine' };
        let vaultStores = 0;
        if (vault) {
            if (!vaultSocket) throw new Error('Expected socket boundary');
            vaultRpc = async (event, raw: unknown) => {
                if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
                expect(raw).toMatchObject({ params: { operation: 'store', value: '  exact bytes\n' } });
                vaultStores += 1;
                return { ok: true, result: { ok: true, account: 'vault-account', reference: 'op://vault/new/password' } };
            };
            configureVaultRpc(vaultSocket);
        }
        await vi.waitFor(() => expect(storage.getState().settingsVersion).toBe(7));
        account.setEffect((_path, body) => {
            const input = SharedSavedSecretCreateInputV1Schema.parse(body);
            account.materialRow(input.resourceId, 'plain', input.storedContent, 1);
            return Response.json({ resourceId: input.resourceId, revision: 1 });
        });
        const hook = await renderHook(() => useSavedSecretCatalog({ scope: account.scope }));
        const draft = { name: '  Private key  ', value: '  exact bytes\n', ...(vault ? { storeIn } : {}) };
        const reference = await hook.getCurrent().personalMutations.create(draft);
        expect(reference).toMatch(/^happier:shared-secret:v1:/);
        const created = SharedSavedSecretCreateInputV1Schema.parse(account.writes[0]?.body);
        expect(openSavedSecretResourceStoredContentV1({ resourceId: created.resourceId, mode: 'plain', storedContent: created.storedContent }))
            .toMatchObject(vault ? { name: 'Private key', v: 2, source: { kind: 'external', reference: 'op://vault/new/password' } }
                : { name: 'Private key', value: '  exact bytes\n' });
        expect(vaultStores).toBe(vault ? 1 : 0);
        expect(account.raw.secrets ?? []).toEqual([]);
        expect(account.writes).toEqual([expect.objectContaining({
            path: SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'],
        })]);
        await hook.unmount();
    });
    it('private resource credentials remain selectable when Teams is disabled', async () => {
        const account = await openAccount('plain', { teams: false });
        account.materialRow('private-key', 'plain', sealSavedSecretResourceStoredContentV1({
            resourceId: 'private-key', mode: 'plain', content: { v: 1, name: 'Private key', kind: 'token', value: 'private-value' },
        }), 1);
        const hook = await renderHook(() => useSavedSecretCatalog({ scope: account.scope, includeMaterial: true }));
        await act(async () => { await hook.getCurrent().reload(); });
        expect(hook.getCurrent().usableSecrets).toEqual([expect.objectContaining({
            id: 'happier:shared-secret:v1:private-key', encryptedValue: { _isSecretValue: true, value: 'private-value' },
        })]);
        expect(hook.getCurrent().resolveReference('happier:shared-secret:v1:private-key')).toMatchObject({
            status: 'ready', revision: 1,
        });
        expect(account.writes).toEqual([]);
        await hook.unmount();
    });
    it.each([
        { label: 'exact proof map', proofs: [{ resourceId: 'new-resource', expectedRevision: 1 }] },
        { label: 'multiple domain proof map', proofs: [{ resourceId: 'new-resource', expectedRevision: 1 }, { resourceId: 'other-domain-resource', expectedRevision: 7 }] },
    ])('current connected configuration preserves supplied revisions for a resource created in its transaction ($label)', async ({ proofs }) => {
        const account = await openAccount();
        const mutation = await withProfileAccount(account.scope, undefined, context =>
            prepareConnectedAccountCatalogMutationInContext(context, {
                expectedRevision: 9,
                record: { key: 'configurations', value: { v: 1, entries: [{
                    service: { pluginId: 'happier.provider.openai', localId: 'openai' }, modeId: 'api-key',
                    revision: '1', values: {}, secretRefs: { apiKey: 'happier:shared-secret:v1:new-resource' },
                }] } },
                savedSecretRevisions: proofs,
            }));
        expect(mutation).toMatchObject({ referencedSavedSecretIds: ['happier:shared-secret:v1:new-resource'],
            savedSecretRevisions: [{ resourceId: 'new-resource', expectedRevision: 1 }] });
        expect(account.writes).toEqual([]);
    });
    it('current connected configuration refuses an omitted reference declaration', async () => {
        const account = await openAccount();
        await expect(withProfileAccount(account.scope, undefined, context =>
            prepareConnectedAccountCatalogMutationInContext(context, {
                expectedRevision: 9,
                record: { key: 'configurations', value: { v: 1, entries: [{
                    service: { pluginId: 'happier.provider.openai', localId: 'openai' }, modeId: 'api-key',
                    revision: '1', values: {}, secretRefs: { apiKey: 'happier:shared-secret:v1:new-resource' },
                }] } },
                referencedSavedSecretIds: [], savedSecretRevisions: [],
            }))).rejects.toThrow('saved-secret-unavailable');
        expect(account.writes).toEqual([]);
    });
    it('refuses deletion when a current connected configuration references the resource', async () => {
        const account = await openAccount();
        account.catalogRows.set('/v1/account/entity-rows/connected-accounts/configurations', {
            status: 'present', revision: 9, content: { t: 'plain', v: {
                key: 'configurations', value: { v: 1, entries: [{
                    service: { pluginId: 'happier.provider.openai', localId: 'openai' }, modeId: 'api-key',
                    revision: '1', values: {}, secretRefs: { apiKey: 'happier:shared-secret:v1:referenced-resource' },
                }] },
            } },
        });
        account.setEffect(() => Response.json({ error: 'resource_in_use' }, { status: 400 }));
        account.catalogReadPaths.length = 0;
        const result = await deleteSavedSecretResource({ scope: account.scope, resourceId: 'referenced-resource',
            expectedRevision: 3, expectedSettingsVersion: account.settingsVersion });
        expect([...new Set(account.catalogReadPaths)].sort()).toEqual([
            '/v1/account/entity-rows/acp',
            '/v1/account/entity-rows/connected-accounts/configurations',
            '/v1/account/entity-rows/connected-accounts/purposes',
            '/v1/account/entity-rows/mcp',
            '/v1/account/entity-rows/provider-connections',
            '/v1/account/entity-rows/prompt-library/registry-sources',
            NOTIFICATION_CHANNELS_ROUTE_V1,
        ].sort());
        expect(result).toMatchObject({ ok: false, reason: 'in_use', references: [
            { owner: 'connectedAccountConfiguration' },
        ] });
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        const execute = createUiPersonalSavedSecretActionExecute(context, createHomeDomainActionExecutorForScope(account.scope));
        await expect(execute({ actionId: 'secrets.delete', input: { secretId: 'referenced-resource', expectedUpdatedAt: 3 },
            context: { surface: 'ui' } })).resolves.toMatchObject({ ok: false, errorCode: 'resource_in_use',
            details: { references: [{ owner: 'connectedAccountConfiguration' }] } });
        expect(account.writes.filter(write => write.path.endsWith('/delete'))).toHaveLength(2);
    });
    it.each([{ status: 'present', mode: 'plain' }, { status: 'present', mode: 'e2ee' },
        { status: 'absent', mode: 'plain' }, { status: 'deleted', mode: 'plain' }] as const)(
        'full reference capture retains the actual notification channel authority ($status, $mode)', async ({ status, mode }) => {
        const account = await openAccount(mode);
        const ref = 'happier:shared-secret:v1:notification-signing-resource';
        const record = NotificationChannelCatalogRecordV1Schema.parse({ v: 1, channels: [{
            v: 1, id: 'notification-webhook', kind: 'webhook', url: 'https://notifications.example.test/hook',
            topics: {}, signingSecretRef: ref,
        }] });
        const content = await withProfileAccount(account.scope, undefined, async (_context, accountMode, material) =>
            sealNotificationChannelCatalogContentV1({ writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, record, mode: accountMode, material }));
        account.catalogRows.set(NOTIFICATION_CHANNELS_ROUTE_V1, status === 'present'
            ? { status, revision: 12, content }
            : status === 'deleted' ? { status, revision: 12 } : { status });
        if (status === 'present') {
            account.setEffect(() => Response.json({ error: 'resource_in_use' }, { status: 400 }));
            expect(await deleteSavedSecretResource({ scope: account.scope, resourceId: 'notification-signing-resource',
                expectedRevision: 4, expectedSettingsVersion: 7 })).toMatchObject({ ok: false, reason: 'in_use',
                references: [{ owner: 'notificationChannel', path: 'notificationChannelsCatalog.channels[0].signingSecretRef' }] });
        }
        const captured = await withProfileAccount(account.scope, undefined, (context, mode) =>
            captureSavedSecretReferenceStateInContext(context, mode));
        expect(captured).toMatchObject({ ok: true });
        if (!captured.ok) throw new Error('Expected complete captured notification authority');
        expect(captured.catalogs.notificationChannels).toEqual(status === 'present' ? record : status === 'deleted' ? null : undefined);
        expect(captured.referenceCensus.notificationChannels).toEqual({ revision: status === 'absent' ? 'absent' : 12,
            resourceRefs: status === 'present' ? [ref] : [] });
        expect(account.writes.filter(write => write.path.endsWith('/delete'))).toHaveLength(status === 'present' && mode === 'plain' ? 1 : 0);
    });
    it.each(['plain', 'e2ee'] as const)('reports the registry binding from the owner that can open it in %s', async mode => {
        const account = await openAccount(mode);
        const resourceId = 'registry-captured-token';
        const ref = `happier:shared-secret:v1:${resourceId}`;
        const record = RegistrySourcesRecordV1Schema.parse({ v: 2, disabledSourceIds: [], sources: [{
            id: 'registry:private', title: 'Private', format: 'git', kinds: ['skill'], url: 'https://github.com/acme/private',
            enabled: false, addedAt: 1, token: { secretRef: ref } }] });
        const content = await withProfileAccount(account.scope, undefined, async (_context, accountMode, material) =>
            sealPromptLibraryContentV1({ writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, record: { key: 'registry-sources', value: record }, mode: accountMode, material }));
        account.catalogRows.set('/v1/account/entity-rows/prompt-library/registry-sources', { status: 'present', revision: 12, content });
        const captured = await withProfileAccount(account.scope, undefined, (context, accountMode) =>
            captureSavedSecretReferenceStateInContext(context, accountMode));
        expect(captured).toMatchObject({ ok: true, catalogs: { registrySources: record },
            referenceCensus: { catalogs: { registrySources: 12 } } });
        account.setEffect(() => Response.json({ error: 'resource_in_use' }, { status: 400 }));
        expect(await deleteSavedSecretResource({ scope: account.scope, resourceId, expectedRevision: 1,
            expectedSettingsVersion: account.settingsVersion })).toMatchObject({ ok: false, reason: 'in_use',
            references: [{ owner: 'registrySource', path: 'registrySourcesCatalog.sources[0].token.secretRef' }] });
        expect(account.writes.filter(write => write.path.endsWith('/delete'))).toHaveLength(mode === 'plain' ? 1 : 0);
    });

    // Admission proves the Account mode once; Home's encryption-transition fence decides it again at every
    // catalog and resource write. The reference capture between them re-reads nothing.
    it.each(['plain', 'e2ee'] as const)('captures the complete %s reference state on its admitted Account mode', async mode => {
        const account = await openAccount(mode);
        const trustReads: string[] = [];
        const captured = await withProfileAccount(account.scope, undefined, async (context, accountMode) => {
            account.setTrustReadObserver(path => { trustReads.push(path); });
            try { return await captureSavedSecretReferenceStateInContext(context, accountMode); }
            finally { account.setTrustReadObserver(undefined); }
        });
        expect(captured).toMatchObject({ ok: true, referenceCensus: { accountMode: mode } });
        // Measured 9 before. The 4 left are apiProfileCatalog's genuine Settings/profile baseline
        // admissions (transaction baselines, a shared owner); the Saved Secret captures add none.
        expect(trustReads).toEqual(Array(4).fill('/v1/account/encryption/currentness'));
    });

    it.each([
        { mode: 'plain', linked: false }, { mode: 'plain', linked: true },
        { mode: 'e2ee', linked: false }, { mode: 'e2ee', linked: true },
    ] as const)('uses the $mode Home credential reference over the profile projection (linked: $linked)', async ({ mode, linked }) => {
        const account = await openAccount(mode);
        const resourceId = 'anthropic-key';
        const connected = { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'work' };
        const credential = {
            ref: connected, status: 'connected', authenticationModeId: 'api-key', revisionSemantics: 'revisioned',
            credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationReady: true, configurationRevision: null, scopes: [],
            savedSecretResourceIds: [resourceId] } satisfies (typeof profileDefaults.connectedAccountsV4)[number];
        storage.getState().applyProfileForScope(account.scope, {
            ...profileDefaults, id: account.scope.accountId, connectedAccountsV4: [credential],
        });
        account.setEffect(() => linked
            ? Response.json({ error: 'resource_in_use' }, { status: 400 })
            : Response.json({ resourceId }));
        const result = await deleteSavedSecretResource({ scope: account.scope, resourceId, expectedRevision: 1 });
        expect(account.writes.filter(write => write.path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.delete'])).toHaveLength(1);
        expect(result).toMatchObject(linked
            ? { ok: false, reason: 'in_use', failure: { code: 'resource_in_use' } }
            : { ok: true });
    });

    it('full reference capture refuses an incomplete notification channel before deletion dispatch', async () => {
        const account = await openAccount('plain');
        const record = NotificationChannelCatalogRecordV1Schema.parse({ v: 1, channels: [{
            v: 1, id: 'notification-webhook', kind: 'webhook', url: 'https://notifications.example.test/hook',
            topics: {}, signingSecretRef: null,
        }] });
        account.catalogRows.set(NOTIFICATION_CHANNELS_ROUTE_V1, { status: 'present', revision: 12,
            content: { t: 'plain', v: { ...record, channels: [{ ...record.channels[0],
                futureReference: { t: 'savedSecret', secretId: 'happier:shared-secret:v1:notification-signing-resource' },
            }] } } });
        account.setEffect(() => Response.json({ resourceId: 'notification-signing-resource' }));
        expect(await deleteSavedSecretResource({ scope: account.scope, resourceId: 'notification-signing-resource',
            expectedRevision: 4, expectedSettingsVersion: 7 })).toEqual({ ok: false, reason: 'unavailable' });
        expect(await withProfileAccount(account.scope, undefined, (context, mode) =>
            captureSavedSecretReferenceStateInContext(context, mode))).toEqual({ ok: false, reason: 'unavailable' });
        expect(account.writes).toEqual([]);
    });
    it.each([{ status: 'present', mode: 'plain' }, { status: 'present', mode: 'e2ee' },
        { status: 'absent', mode: 'plain' }, { status: 'deleted', mode: 'plain' }] as const)(
        'full reference capture retains the actual RemoteHost authority ($status, $mode)', async ({ status, mode }) => {
        const account = await openAccount(mode);
        const ref = 'happier:shared-secret:v1:remote-host-password';
        const record = RemoteHostCatalogRecordV1Schema.parse({ v: 1, hosts: [{
            id: 'captured-host', name: 'Captured host', createdAt: 1, updatedAt: 2, lastUsedAt: null,
            ssh: { target: 'user@host.example.test', authMode: 'password', passwordSecretRef: ref },
        }] });
        const content = await withProfileAccount(account.scope, undefined, async (_context, accountMode, material) =>
            sealRemoteHostCatalogContentV1({ writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, record, mode: accountMode, material }));
        account.catalogRows.set(REMOTE_HOST_ROWS_ROUTE_V1, status === 'present'
            ? { status, revision: 14, content }
            : status === 'deleted' ? { status, revision: 14 } : { status });
        if (status === 'present') {
            account.setEffect(() => Response.json({ error: 'resource_in_use' }, { status: 400 }));
            expect(await deleteSavedSecretResource({ scope: account.scope, resourceId: 'remote-host-password',
                expectedRevision: 4, expectedSettingsVersion: 7 })).toMatchObject({ ok: false, reason: 'in_use',
                references: [{ owner: 'remoteHost' }] });
        }
        const captured = await withProfileAccount(account.scope, undefined, (context, mode) =>
            captureSavedSecretReferenceStateInContext(context, mode));
        expect(captured).toMatchObject({ ok: true });
        if (!captured.ok) throw new Error('Expected complete captured RemoteHost authority');
        expect(captured.catalogs.remoteHostRecords).toEqual(status === 'present' ? record.hosts : status === 'deleted' ? null : undefined);
        expect(captured.referenceCensus.remoteHosts).toEqual({ revision: status === 'absent' ? 'absent' : 14,
            resourceRefs: status === 'present' ? [ref] : [] });
        expect(account.writes.filter(write => write.path.endsWith('/delete'))).toHaveLength(status === 'present' && mode === 'plain' ? 1 : 0);
    });
    it('full reference capture refuses a partial RemoteHost before deletion dispatch', async () => {
        const account = await openAccount();
        const record = RemoteHostCatalogRecordV1Schema.parse({ v: 1, hosts: [{
            id: 'captured-host', name: 'Captured host', createdAt: 1, updatedAt: 2, lastUsedAt: null,
            ssh: { target: 'user@host.example.test', authMode: 'agent' },
        }] });
        account.catalogRows.set(REMOTE_HOST_ROWS_ROUTE_V1, { status: 'present', revision: 14,
            content: { t: 'plain', v: { ...record, hosts: [{ ...record.hosts[0],
                futureReference: { t: 'savedSecret', secretId: 'happier:shared-secret:v1:remote-host-password' },
            }] } } });
        account.setEffect(() => Response.json({ resourceId: 'remote-host-password' }));
        expect(await deleteSavedSecretResource({ scope: account.scope, resourceId: 'remote-host-password',
            expectedRevision: 4, expectedSettingsVersion: 7 })).toEqual({ ok: false, reason: 'unavailable' });
        expect(await withProfileAccount(account.scope, undefined, (context, mode) =>
            captureSavedSecretReferenceStateInContext(context, mode))).toEqual({ ok: false, reason: 'unavailable' });
        expect(account.writes).toEqual([]);
    });
    it('refuses a full reference capture when a reached Profile Artifact cannot be opened', async () => {
        const account = await openAccount();
        const record = ProfileRecordV1Schema.parse({ v: 1, id: 'artifact-profile', enabled: true, promptStack: [],
            definition: { kind: 'artifact', artifactId: 'missing-profile-artifact' }, secretBindings: {} });
        account.rows.push({ id: record.id, revision: 2, content: { t: 'plain', v: record } });
        // The real Artifact transport receives the fixture's HTTP 404; internal readers stay real.
        const capture = await withProfileAccount(account.scope, undefined, (context, mode) =>
            captureSavedSecretReferenceStateInContext(context, mode));
        expect(capture).toMatchObject({ ok: false, reason: 'unavailable' });
        expect(account.writes).toEqual([]);
    });
    it('refuses deletion before dispatch when a reference catalog cannot be opened', async () => {
        const account = await openAccount();
        account.catalogRows.set('/v1/account/entity-rows/connected-accounts/configurations', {
            status: 'present', revision: 9, content: { t: 'plain', v: {
                key: 'configurations', value: { v: 9, entries: [] },
            } },
        });
        account.setEffect(() => Response.json({ resourceId: 'resource-a' }));
        expect(await deleteSavedSecretResource({ scope: account.scope, resourceId: 'resource-a',
            expectedRevision: 3, expectedSettingsVersion: account.settingsVersion })).toMatchObject({ ok: false });
        expect(account.writes).toEqual([]);
    });
    it('Settings Secrets offers recovery while its first read never settles', async () => {
        const account = await openAccount();
        let releaseResponse!: () => void;
        const responsePending = new Promise<void>(resolve => { releaseResponse = resolve; });
        let readPending = false;
        account.setBeforeMetadataRead(async () => { readPending = true; await responsePending; });
        const { SecretsSettingsScreen } = await import('@/components/settings/secrets/SecretsSettingsScreen');
        const screen = await renderScreen(React.createElement(SecretsSettingsScreen));
        try {
            await vi.waitFor(() => expect(readPending).toBe(true));
            expect(screen.findByTestId('saved-secret-catalog-loading')).not.toBeNull();
            expect(screen.findByTestId('saved-secret-catalog-retry-button')).not.toBeNull();
            expect(screen.findByTestId('saved-secret:empty')).toBeNull();
        } finally {
            account.setBeforeMetadataRead(undefined);
            releaseResponse();
            await act(async () => { await refreshSavedSecretCatalog(account.scope).catch(() => undefined); });
        }
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret:empty')).not.toBeNull());
        expect(screen.findByTestId('saved-secret-catalog-loading')).toBeNull();
    });

    it('Settings Secrets retries a failed initial first read without presenting an empty catalog', async () => {
        const account = await openAccount();
        account.setMetadataReadStatus(503);
        const { SecretsSettingsScreen } = await import('@/components/settings/secrets/SecretsSettingsScreen');
        const screen = await renderScreen(React.createElement(SecretsSettingsScreen));
        await vi.waitFor(() => expect(getSavedSecretCatalogSnapshot(account.scope)?.status).toBe('error'));
        expect(screen.findByTestId('saved-secret:empty')).toBeNull();
        expect(screen.findByTestId('saved-secret-catalog-retry-button')).not.toBeNull();
        account.setMetadataReadStatus(200);
        await screen.pressByTestIdAsync('saved-secret-catalog-retry-button');
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret:empty')).not.toBeNull());
        expect(getSavedSecretCatalogSnapshot(account.scope)?.status).toBe('ready');
    });

    it.each(['plain', 'e2ee'] as const)('adopts a created %s secret when reload overlaps a pre-create catalog read', async mode => {
        const account = await openAccount(mode);
        let releaseResponse!: () => void;
        const responsePending = new Promise<void>(resolve => { releaseResponse = resolve; });
        let oldCatalogPending = false;
        account.setBeforeMaterialRead(async () => {
            // Hold the actual foreground publication read captured before creation.
            account.setBeforeMaterialRead(undefined);
            oldCatalogPending = true;
            await responsePending;
        });
        account.setEffect((path, body) => {
            if (path.endsWith('/envelope-census')) return Response.json({ resourceId: [...account.resources.keys()][0],
                revision: 1, recipients: [], nextCursor: null });
            const input = SharedSavedSecretCreateInputV1Schema.parse(body);
            const ownerEnvelope = input.keyEnvelopes?.find(envelope => envelope.recipientAccountId === account.scope.accountId);
            // The HTTP server stores submitted ciphertext and the exact owner
            // envelope; it never opens them through the active client's keys.
            account.materialRow(input.resourceId, mode, input.storedContent, 1, undefined, 'owner', {
                name: input.displayName ?? null, kind: input.kind,
                recipientEnvelope: ownerEnvelope ? { encryptedDataKey: ownerEnvelope.encryptedDataKey,
                    recipientContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint } : null,
            });
            return Response.json({ resourceId: input.resourceId, revision: 1 });
        });
        const initialRead = refreshSavedSecretCatalog(account.scope);
        try {
            await vi.waitFor(() => expect(oldCatalogPending).toBe(true));
            const created = await createSavedSecretResource({ scope: account.scope, name: 'New key', kind: 'token', value: 'private-value',
                accountGrants: [], teamGrants: [], groupGrants: [] });
            expect(created, JSON.stringify(created)).toMatchObject({ ok: true, revision: 1 });
            if (!created.ok) throw new Error('Expected the real create owner to accept the resource');
            const reload = refreshSavedSecretCatalog(account.scope);
            releaseResponse();
            await Promise.all([initialRead, reload]);
            expect(getSavedSecretCatalogSnapshot(account.scope)).toMatchObject({
                status: 'ready', stale: false,
                data: [expect.objectContaining({ ref: created.resourceRef, materialStatus: 'ready' })],
                materializedSecrets: [expect.objectContaining({ id: created.resourceRef, name: 'New key',
                    encryptedValue: { _isSecretValue: true, value: 'private-value' } })],
            });
        } finally {
            releaseResponse();
            await initialRead;
        }
    });

    it.each(['plain', 'e2ee'] as const)('imports a passkey through the private %s Action and incumbent resource writer', async mode => {
        const account = await openAccount(mode);
        const source = { kind: 'passkey' as const, rpId: 'example.com', credentialId: 'AQID', userHandle: 'BAUG',
            privateKey: 'cHJpdmF0ZS1wYXNza2V5LWtleS1tYXRlcmlhbA==', algorithm: -7 as const, signCount: 0,
            backupEligibility: true, backupState: true };
        account.setEffect((_path, body) => Response.json({ resourceId: SharedSavedSecretCreateInputV1Schema.parse(body).resourceId, revision: 1 }));
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        const execute = createUiPersonalSavedSecretActionExecute(context, createHomeDomainActionExecutorForScope(account.scope));
        const result = await execute({ actionId: 'secrets.create', input: { name: 'Passkey', source }, context: { surface: 'ui' } });
        expect(result).toMatchObject({ secretId: expect.any(String), secretRef: expect.any(String) });
        expect(account.writes).toHaveLength(1);
        const input = SharedSavedSecretCreateInputV1Schema.parse(account.writes[0]!.body);
        const key = mode === 'e2ee' ? await getSyncSingleton().encryption!.decryptEncryptionKey(input.keyEnvelopes![0]!.encryptedDataKey, { ...account.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive' }) : null;
        const opened = mode === 'plain'
            ? openSavedSecretResourceStoredContentV1({ resourceId: input.resourceId, mode, storedContent: input.storedContent })
            : key ? openSavedSecretResourceStoredContentV1({ resourceId: input.resourceId, mode, storedContent: input.storedContent, resourceDataKey: key }) : null;
        expect(opened).toEqual({ v: 2, name: 'Passkey', kind: 'other', source });
        if (mode === 'e2ee') expect(JSON.stringify(input)).not.toContain(source.privateKey);
        else expect(input.keyEnvelopes ?? []).toEqual([]);
        key?.fill(0);
    });

    it.each(['plain', 'e2ee'] as const)('shares a value-free vault reference through the %s mutation owner', async mode => {
        const account = await openAccount(mode);
        const source = { kind: 'external' as const, contribution: { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' }, account: 'account', reference: 'op://vault/item/token' };
        account.setEffect((_path, body) => Response.json({ resourceId: SharedSavedSecretCreateInputV1Schema.parse(body).resourceId, revision: 1 }));
        const shared = await createSavedSecretResource({ scope: account.scope, name: 'Key', kind: 'token', source,
            accountGrants: ['account-b'], teamGrants: [], groupGrants: [] });
        expect(shared).toMatchObject({ ok: true });
        expect(account.writes).toHaveLength(1);
        const input = SharedSavedSecretCreateInputV1Schema.parse(account.writes[0]!.body);
        const key = mode === 'e2ee' ? await getSyncSingleton().encryption!.decryptEncryptionKey(input.keyEnvelopes![0]!.encryptedDataKey, { ...account.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive' }) : null;
        const opened = mode === 'plain'
            ? openSavedSecretResourceStoredContentV1({ resourceId: input.resourceId, mode, storedContent: input.storedContent })
            : key ? openSavedSecretResourceStoredContentV1({ resourceId: input.resourceId, mode, storedContent: input.storedContent, resourceDataKey: key }) : null;
        expect(opened).toEqual({ v: 2, name: 'Key', kind: 'token', source });
        account.materialRow(input.resourceId, mode, input.storedContent, 1, key ?? undefined);
        account.setEffect((path, body) => path.endsWith('/envelope-census')
            ? Response.json({ resourceId: input.resourceId, revision: 2, recipients: [], nextCursor: null })
            : Response.json({ resourceId: Reflect.get(body as object, 'resourceId'), revision: 2 }));
        if (mode === 'e2ee') expect(await setSavedSecretResourceGrants({ scope: account.scope, resourceId: input.resourceId, expectedRevision: 1,
            encryptionMode: mode, accountGrants: [], teamGrants: ['team-a'], groupGrants: [] })).toEqual({ ok: true, resourceId: input.resourceId, revision: 2 });
        expect(account.writes.filter(write => write.path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.grants.set'])).toHaveLength(mode === 'e2ee' ? 1 : 0);
        const resource = account.resources.get(input.resourceId);
        if (!resource || !('resourceId' in resource)) throw new Error('Expected the created external Resource');
        account.resources.set(input.resourceId, { ...resource, entry: { ...resource.entry, audience: {
            accounts: [{ kind: 'account', accountId: account.scope.accountId, name: null, firstName: null,
                lastName: null, username: null, avatarUrl: null }], teams: [], groups: [],
        } } });
        account.setEffect((_path, body) => Response.json({ resourceId: SharedSavedSecretUpdateInputV1Schema.parse(body).resourceId, revision: 2 }));
        expect(await updateSavedSecretResource({ scope: account.scope, resourceId: input.resourceId, expectedRevision: 1,
            nextName: 'Renamed external source', decryptDataKeyEnvelope: async () => key?.slice() ?? null })).toEqual({ ok: true });
    });

    it.each(['shared', 'private'] as const)('preserves a safe Home refusal through the %s update transport', async entry => {
        const account = await openAccount('plain');
        const row = account.materialRow('resource-a', 'plain', { t: 'plain', v: { v: 1, name: 'Key', kind: 'token', value: 'fixture-old' } }, 3);
        if (entry === 'private') account.resources.set('resource-a', { ...row, entry: { ...row.entry,
            audience: { accounts: [], teams: [], groups: [] } } });
        account.setEffect(() => Response.json({ error: 'forbidden' }, { status: 403 }));
        await refreshSavedSecretCatalog(account.scope);
        const hook = entry === 'private' ? await renderHook(() => useSavedSecretCatalog({ scope: account.scope })) : null;
        try {
            if (hook) await vi.waitFor(() => expect(hook.getCurrent().entries).toHaveLength(1));
            const input = { resourceId: 'resource-a', expectedRevision: 3, nextValue: 'fixture-new', decryptDataKeyEnvelope: async () => null };
            const result = hook ? await hook.getCurrent().updateResource(input)
                : await updateSavedSecretResource({ ...input, scope: account.scope });
            expect(result).toEqual({ ok: false, reason: 'failed', failure: {
                code: 'forbidden', context: { kind: 'forbidden', httpStatus: 403 },
                actionFailure: { ok: false, errorCode: 'forbidden', error: 'forbidden',
                    details: { httpStatus: 403 }, requestId: expect.any(String), ...(entry === 'private' ? {
                        failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: 'forbidden', httpStatus: null },
                    } : { effectAttempted: false }) },
            } });
            expect(account.resources.get('resource-a')).toMatchObject({ entry: { revision: 3 } });
        } finally { await hook?.unmount(); }
    });

    it.each(['shared', 'private'] as const)('retains a pre-dispatch encryption refusal through the %s update transport', async entry => {
        const account = await openAccount('plain');
        const row = account.materialRow('resource-a', 'plain', { t: 'plain', v: { v: 1, name: 'Key', kind: 'token', value: 'fixture-old' } }, 3);
        if (entry === 'private') account.resources.set('resource-a', { ...row, entry: { ...row.entry,
            audience: { accounts: [], teams: [], groups: [] } } });
        await refreshSavedSecretCatalog(account.scope);
        const hook = entry === 'private' ? await renderHook(() => useSavedSecretCatalog({ scope: account.scope })) : null;
        try {
            if (hook) await vi.waitFor(() => expect(hook.getCurrent().entries).toHaveLength(1));
            account.setEncryptionReadResponse(path => path === '/v1/account/encryption'
                ? Response.json({ error: 'private-response-marker' }, { status: 503 }) : undefined);
            const input = { resourceId: 'resource-a', expectedRevision: 3, nextValue: 'fixture-new', decryptDataKeyEnvelope: async () => null };
            const result = hook ? await hook.getCurrent().updateResource(input)
                : await updateSavedSecretResource({ ...input, scope: account.scope });
            expect(result).toEqual({ ok: false, reason: 'failed', failure: {
                code: 'account-encryption-mode-unavailable', context: { kind: 'unknown', httpStatus: 503 },
                actionFailure: { ok: false, errorCode: 'account-encryption-mode-unavailable',
                    error: 'account-encryption-mode-unavailable', details: { httpStatus: 503 }, ...(entry === 'private' ? {
                        requestId: expect.any(String), failureCause: { phase: 'dispatch', errorClass: 'Error',
                            errorCode: 'account-encryption-mode-unavailable', httpStatus: null },
                    } : {}) },
            } });
            expect(account.writes).toHaveLength(0);
            expect(account.resources.get('resource-a')).toMatchObject({ entry: { revision: 3 } });
        } finally { await hook?.unmount(); }
    });

    it.each(['shared', 'private'] as const)('keeps ordinary pre-dispatch exceptions opaque through the %s update transport', async entry => {
        const account = await openAccount('plain');
        const row = account.materialRow('resource-a', 'plain', { t: 'plain', v: { v: 1, name: 'Key', kind: 'token', value: 'fixture-old' } }, 3);
        if (entry === 'private') account.resources.set('resource-a', { ...row, entry: { ...row.entry,
            audience: { accounts: [], teams: [], groups: [] } } });
        await refreshSavedSecretCatalog(account.scope);
        const hook = entry === 'private' ? await renderHook(() => useSavedSecretCatalog({ scope: account.scope })) : null;
        try {
            if (hook) await vi.waitFor(() => expect(hook.getCurrent().entries).toHaveLength(1));
            account.setEncryptionReadResponse(path => {
                if (path === '/v1/account/encryption') throw Object.assign(new Error('private-message-marker'), {
                    code: 'private_code_marker', details: { reason: 'private_reason_marker' },
                });
                return undefined;
            });
            const input = { resourceId: 'resource-a', expectedRevision: 3, nextValue: 'fixture-new', decryptDataKeyEnvelope: async () => null };
            const result = hook ? await hook.getCurrent().updateResource(input)
                : await updateSavedSecretResource({ ...input, scope: account.scope });
            expect(result).toMatchObject({ ok: false, reason: 'failed' });
            expect(JSON.stringify(result)).not.toContain('private-message-marker');
            expect(JSON.stringify(result)).not.toContain('private_code_marker');
            expect(JSON.stringify(result)).not.toContain('private_reason_marker');
            expect(account.writes).toHaveLength(0);
            expect(account.resources.get('resource-a')).toMatchObject({ entry: { revision: 3 } });
        } finally { await hook?.unmount(); }
    });

    it.each(['shared', 'private'] as const)('retains a materials preflight refusal and permits retry through the %s update transport', async entry => {
        const account = await openAccount('plain');
        const row = account.materialRow('resource-a', 'plain', { t: 'plain', v: { v: 1, name: 'Key', kind: 'token', value: 'fixture-old' } }, 3);
        if (entry === 'private') account.resources.set('resource-a', { ...row, entry: { ...row.entry,
            audience: { accounts: [], teams: [], groups: [] } } });
        await refreshSavedSecretCatalog(account.scope);
        const hook = entry === 'private' ? await renderHook(() => useSavedSecretCatalog({ scope: account.scope })) : null;
        try {
            if (hook) await vi.waitFor(() => expect(hook.getCurrent().entries).toHaveLength(1));
            account.setMaterialReadStatus(500, 'internal');
            const input = { resourceId: 'resource-a', expectedRevision: 3, nextValue: 'fixture-new', decryptDataKeyEnvelope: async () => null };
            const update = () => hook ? hook.getCurrent().updateResource(input)
                : updateSavedSecretResource({ ...input, scope: account.scope });
            expect(await update()).toEqual({ ok: false, reason: 'failed', failure: {
                code: 'internal', context: { kind: 'unknown', httpStatus: 500 },
                actionFailure: { ok: false, errorCode: 'internal', error: 'internal', details: { httpStatus: 500 },
                    ...(entry === 'private' ? { requestId: expect.any(String), failureCause: {
                        phase: 'dispatch', errorClass: 'Error', errorCode: 'internal', httpStatus: null,
                    } } : {}) },
            } });
            expect(account.writes).toHaveLength(0);
            expect(account.resources.get('resource-a')).toMatchObject({ entry: { revision: 3 } });
            account.setMaterialReadStatus(200);
            account.setEffect(() => Response.json({ resourceId: 'resource-a', revision: 4 }));
            expect(await update()).toEqual({ ok: true });
            expect(account.writes.filter(write => write.path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update'])).toHaveLength(1);
        } finally { await hook?.unmount(); }
    });

    it('projects only safe update refusal reasons while retaining the Home classification', () => {
        expect(projectSavedSecretResourceUpdateFailure({ kind: 'forbidden', code: 'forbidden', retryable: false,
            httpStatus: 403, details: { reason: 'recipient_envelope_missing', retryable: false, kind: 'private_transport',
                message: 'private-detail-marker', token: 'private-token-marker', status: '/private/path',
                reasonCode: { token: 'private-nested-marker' } } })).toEqual({
            ok: false, reason: 'failed', failure: { code: 'forbidden', context: {
                reason: 'recipient_envelope_missing', retryable: false, kind: 'forbidden', httpStatus: 403,
            }, actionFailure: { ok: false, errorCode: 'forbidden', error: 'forbidden', details: {
                reason: 'recipient_envelope_missing', retryable: false, kind: 'private_transport', httpStatus: 403,
            } } },
        });
    });

    it.each(['shared', 'private'] as const)('preserves backup re-key recovery through the %s replacement transport', async entry => {
        const account = await openAccount('plain');
        const row = account.materialRow('resource-a', 'plain', { t: 'plain', v: { v: 1, name: 'Key', kind: 'token', value: 'fixture-old' } }, 3);
        if (entry === 'private') account.resources.set('resource-a', { ...row, entry: { ...row.entry,
            audience: { accounts: [], teams: [], groups: [] } } });
        const details = { error: 'backup_rekey_required', backups: [{ environmentId: 'environment-a', role: 'repositoryPassword' }],
            hasOtherBackups: true };
        account.setEffect(() => Response.json(details, { status: 409 }));
        await refreshSavedSecretCatalog(account.scope);
        const hook = entry === 'private' ? await renderHook(() => useSavedSecretCatalog({ scope: account.scope })) : null;
        try {
            if (hook) await vi.waitFor(() => expect(hook.getCurrent().entries).toHaveLength(1));
            const input = { resourceId: 'resource-a', expectedRevision: 3, nextValue: 'fixture-new', decryptDataKeyEnvelope: async () => null };
            const result = hook ? await hook.getCurrent().updateResource(input)
                : await updateSavedSecretResource({ ...input, scope: account.scope });
            expect(result).toEqual({ ok: false, reason: 'backup_rekey_required', details,
                failure: { code: 'backup_rekey_required', context: { kind: 'conflict', ...(entry === 'shared' ? { httpStatus: 409 } : {}) },
                    actionFailure: { ok: false, errorCode: 'backup_rekey_required', requestId: expect.any(String),
                        error: 'backup_rekey_required', details: entry === 'shared' ? { httpStatus: 409 } : {},
                        ...(entry === 'private' ? { failureCause: { phase: 'dispatch', errorClass: 'Error',
                            errorCode: 'backup_rekey_required', httpStatus: null } } : {}) } } });
            expect(account.resources.get('resource-a')).toMatchObject({ entry: { revision: 3 } });
        } finally { await hook?.unmount(); }
    });

    it('changes Team-shared E2EE inline material to a reference without sharing its acquired value', async () => {
        const account = await openAccount('e2ee');
        const key = new Uint8Array(32).fill(9);
        const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId: 'resource-a', mode: 'e2ee', resourceDataKey: key,
            content: { v: 1, name: 'Key', kind: 'token', value: 'inline' }, randomBytes: tweetnacl.randomBytes });
        const row = account.materialRow('resource-a', 'e2ee', storedContent, 3, key);
        if (!('resourceId' in row)) throw new Error('Expected healthy fixture');
        account.resources.set('resource-a', { ...row, entry: { ...row.entry, audience: { accounts: [], groups: [],
            teams: [{ kind: 'team', teamId: 'team-a', name: 'Team' }] } } });
        const source = { kind: 'external' as const, contribution: { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' }, account: 'account', reference: 'op://vault/item/token' };
        account.setEffect((_path, body) => {
            const input = SharedSavedSecretUpdateInputV1Schema.parse(body);
            expect(openSavedSecretResourceStoredContentV1({ resourceId: input.resourceId, mode: 'e2ee',
                storedContent: input.storedContent!, resourceDataKey: key })).toEqual({ v: 2, name: 'Key', kind: 'token', source });
            return Response.json({ resourceId: input.resourceId, revision: 4 });
        });
        expect(await updateSavedSecretResource({ scope: account.scope, resourceId: 'resource-a', expectedRevision: 3,
            nextSource: source, decryptDataKeyEnvelope: async () => key.slice() })).toEqual({ ok: true });
        expect(account.writes).toHaveLength(1);
    });

    it.each(['plain', 'e2ee'] as const)('creates %s material with exact initial grants and a usable owner envelope', async mode => {
        const account = await openAccount(mode);
        account.setEffect((_path, body) => {
            const input = SharedSavedSecretCreateInputV1Schema.parse(body);
            return Response.json({ resourceId: input.resourceId, revision: 1 });
        });
        const result = await createSavedSecretResource({ scope: account.scope, name: 'Key', kind: 'token', value: 'private-value',
            accountGrants: ['account-b'], teamGrants: ['team-a'], groupGrants: ['group-a'] });
        expect(result).toMatchObject({ ok: true, revision: 1 });
        expect(account.writes.filter(write => write.path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'])).toHaveLength(1);
        const input = SharedSavedSecretCreateInputV1Schema.parse(account.writes[0]!.body);
        expect(input).toMatchObject({ encryptionMode: mode, accountGrants: ['account-b'], teamGrants: ['team-a'], groupGrants: ['group-a'] });
        const key = mode === 'e2ee' ? await getSyncSingleton().encryption!.decryptEncryptionKey(input.keyEnvelopes![0]!.encryptedDataKey, { ...account.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive' }) : null;
        const opened = mode === 'plain'
            ? openSavedSecretResourceStoredContentV1({ resourceId: input.resourceId, mode, storedContent: input.storedContent })
            : key ? openSavedSecretResourceStoredContentV1({ resourceId: input.resourceId, mode, storedContent: input.storedContent, resourceDataKey: key }) : null;
        expect(opened).toMatchObject({ value: 'private-value' });
        if (mode === 'plain') expect(input.keyEnvelopes).toBeUndefined();
        else { expect(input.keyEnvelopes![0]!.recipientAccountId).toBe(account.scope.accountId); expect(JSON.stringify(input)).not.toContain('private-value'); }
    });

    it.each(['missing', 'exact', 'wrong-audience', 'wrong-content', 'cancelled-readback'] as const)('proves a lost create response only from its exact ready owned intent (%s)', async scenario => {
        const account = await openAccount();
        const controller = new AbortController();
        if (scenario === 'cancelled-readback') account.setBeforeMaterialRead(() => controller.abort());
        account.setEffect((_path, body) => {
            const input = SharedSavedSecretCreateInputV1Schema.parse(body);
            if (scenario !== 'missing') {
                const content = scenario === 'wrong-content' ? sealSavedSecretResourceStoredContentV1({ resourceId: input.resourceId,
                    mode: 'plain', content: { v: 1, name: 'Key', kind: 'token', value: 'different-private-value' } }) : input.storedContent;
                const row = account.materialRow(input.resourceId, 'plain', content, 1);
                if (!('resourceId' in row)) throw new Error('Expected a resource material identity');
                account.resources.set(input.resourceId, { ...row, entry: { ...row.entry, audience: { accounts: [], groups: [],
                    teams: [{ kind: 'team', teamId: scenario === 'wrong-audience' ? 'different-team' : 'reviewed-team', name: 'Team' }] } } });
            }
            throw new TypeError('Network connection lost after commit');
        });
        expect(await createSavedSecretResource({ scope: account.scope, name: 'Key', kind: 'token', value: 'private-value',
            accountGrants: [], teamGrants: ['reviewed-team'], groupGrants: [], signal: controller.signal })).toMatchObject(scenario === 'exact'
                ? { ok: true, revision: 1 } : { ok: false, reason: 'outcome_unknown' });
        expect(account.writes).toHaveLength(1);
        expect(account.materialReadPaths).toHaveLength(1);
        expect(account.materialReadPaths[0]).toContain('resourceId=');
    });

    it('recovers a lost reply when a plain Account saves Home cloud permission', async () => {
        const account = await openAccount('plain');
        const source = { kind: 'qualified-connected-account', ref: {
            service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }, accountId: 'work',
        } } as const;
        const hostedWorkerConsents = [{ service: 'always_on', purpose: 'cloud_session' }] as const;
        account.setEffect((path, body) => {
            expect(path).toBe(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create']);
            const input = SharedSavedSecretCreateInputV1Schema.parse(body);
            account.resources.set(input.resourceId, account.materialRow(input.resourceId, 'plain', input.storedContent, 1));
            throw new TypeError('Connection lost after the Home saved permission');
        });
        const result = await createSavedSecretResource({ scope: account.scope, name: 'Cloud Sessions', kind: 'token',
            source, accountGrants: [], teamGrants: [], groupGrants: [], hostedWorkerConsents });
        expect(result).toMatchObject({ ok: true, revision: 1 });
        expect(account.writes).toHaveLength(1);
        expect(account.materialReadPaths).toHaveLength(1);
    });

    it('deletes only the selected unreadable older secret and keeps other sealed Settings intact', async () => {
        const makeOlder = (id: string, updatedAt: number) => ({
            id, name: id, kind: 'token' as const, updatedAt, createdAt: 1,
            encryptedValue: { _isSecretValue: true as const, encryptedValue: encryptSecretStringV1('synthetic-value',
                deriveSettingsSecretsKeyV1(new Uint8Array(32).fill(109)), tweetnacl.randomBytes) },
        });
        const removed = makeOlder('old-to-remove', 2);
        const retained = makeOlder('old-to-retain', 3);
        const account = await openAccount('e2ee', { rotated: createRotatedAccountFixture('secret-owner'),
            raw: { secrets: [removed, retained], preferredLanguage: 'fr' } });
        const { deleteUnreadableOlderSecret } = await import('./savedSecretDeletion');
        await deleteUnreadableOlderSecret(account.scope, { secretId: removed.id, name: removed.name, updatedAt: removed.updatedAt });
        expect(account.raw.secrets).toEqual([retained]);
        expect(account.raw.preferredLanguage).toBe('fr');
        await deleteUnreadableOlderSecret(account.scope, { secretId: retained.id, name: retained.name, updatedAt: 2 });
        expect(account.raw.secrets).toEqual([retained]);
    });

    it.each(['create', 'update'] as const)('publishes vault storage in the acknowledged %s before the catalog reloads', async operation => {
        const account = await openAccount('plain');
        if (operation === 'update') account.materialRow('receipt-secret', 'plain', {
            t: 'plain', v: { v: 1, name: 'Receipt key', kind: 'token', value: 'synthetic-value' },
        }, 3);
        await refreshSavedSecretCatalog(account.scope);
        const contribution = { pluginId: 'happier.secret-source.onepassword', localId: 'onepassword' };
        const source = { kind: 'external' as const, contribution, account: 'work', reference: 'op://private/item/password' };
        let committed = false;
        const revalidation = createDeferred<void>();
        account.setBeforeMaterialRead(async () => { if (committed) await revalidation.promise; });
        account.setBeforeCatalogRead(async () => { if (committed) await revalidation.promise; });
        account.setEffect((_path, body) => {
            const input = operation === 'create' ? SharedSavedSecretCreateInputV1Schema.parse(body)
                : SharedSavedSecretUpdateInputV1Schema.parse(body);
            committed = true;
            return Response.json({ resourceId: input.resourceId, revision: operation === 'create' ? 1 : 4 });
        });
        try {
            const result = operation === 'create' ? await createSavedSecretResource({ scope: account.scope,
                name: 'Receipt key', kind: 'token', source, accountGrants: [], teamGrants: [], groupGrants: [] })
                : await updateSavedSecretResource({ scope: account.scope, resourceId: 'receipt-secret', expectedRevision: 3,
                    nextSource: source, decryptDataKeyEnvelope: async () => null });
            expect(result.ok).toBe(true);
            const entry = getSavedSecretCatalogSnapshot(account.scope)?.data?.find(candidate => candidate.name === 'Receipt key');
            expect(entry?.storage).toEqual({ kind: 'external', provider: contribution });
        } finally { revalidation.resolve(); }
    });

    it.each(['create', 'update'] as const)('publishes acknowledged %s metadata without authorizing stale secret material', async operation => {
        const account = await openAccount('plain');
        if (operation === 'update') account.materialRow('resource-a', 'plain', {
            t: 'plain', v: { v: 1, name: 'Previous name', kind: 'token', value: 'private-value' },
        }, 3);
        await refreshSavedSecretCatalog(account.scope);
        let committed = false;
        const revalidation = createDeferred<void>();
        account.setBeforeMaterialRead(async () => { if (committed) await revalidation.promise; });
        account.setEffect((_path, body) => {
            const input = operation === 'create' ? SharedSavedSecretCreateInputV1Schema.parse(body)
                : SharedSavedSecretUpdateInputV1Schema.parse(body);
            account.materialRow(input.resourceId, 'plain', input.storedContent, operation === 'create' ? 1 : 4);
            committed = true;
            return Response.json({ resourceId: input.resourceId, revision: operation === 'create' ? 1 : 4 });
        });
        try {
        const result = operation === 'create' ? await createSavedSecretResource({ scope: account.scope,
            name: 'Acknowledged name', kind: 'token', value: 'private-value', accountGrants: [], teamGrants: [], groupGrants: [] })
            : await updateSavedSecretResource({ scope: account.scope, resourceId: 'resource-a', expectedRevision: 3,
                nextName: 'Acknowledged name', decryptDataKeyEnvelope: async () => null });
        expect(result.ok).toBe(true);
        const snapshot = getSavedSecretCatalogSnapshot(account.scope);
        expect(snapshot?.data?.some(entry => entry.name === 'Acknowledged name')).toBe(true);
        expect(snapshot?.stale).toBe(true);
        expect(snapshot?.materializedSecrets).toEqual([]);
        } finally { revalidation.resolve(); }
    });

    it('promotes an admitted Connected Account key through its captured Home without asking for a second approval', async () => {
        const account = await openAccount('plain', { ask: true });
        account.materialRow('first-connected-key', 'plain', { t: 'plain', v: { v: 1, name: 'Cloud key', kind: 'apiKey', value: 'first-cloud-key' } }, 1);
        const resourceId = 'admitted-connected-key';
        const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
        account.setEffect((_path, body) => {
            const input = SharedSavedSecretPromoteInputV1Schema.parse(body);
            account.materialRow(input.resourceId, 'plain', input.storedContent, 1);
            return Response.json({ resourceId: input.resourceId, settingsVersion: 7,
                connectedAccountCredential: { credentialRevision, configurationRevision: null } });
        });
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        try {
            const result = await createSavedSecretResourcesWithConnectedAccountCredentialInContext(context, {
                scope: account.scope, secrets: [{ resourceId, displayName: 'Cloud key', kind: 'apiKey', value: 'entered-cloud-key' }],
                credential: QualifiedConnectedAccountCredentialMutationV4Schema.parse({
                    ref: { service: { pluginId: 'happier.fixture', localId: 'cloud' }, accountId: 'cloud-account' },
                    authenticationModeId: 'api-key', expectedCredentialRevision: null, metadata: { scopes: [] },
                    savedSecretResourceIds: [resourceId], content: { t: 'plain', v: { v: 1, values: {},
                        secretRefs: { token: `happier:shared-secret:v1:${resourceId}` } } },
                }),
            });
            expect(result).toEqual({ status: 'applied', credential: { success: true, credentialRevision, configurationRevision: null } });
            const promotions = account.writes.filter(write => write.path.endsWith('/promote'));
            expect(promotions).toHaveLength(1);
            // The product names this key, not the person: a second one doesn't take the first one's name.
            expect(promotions[0]!.body).toMatchObject({ displayName: 'Cloud key 2', storedContent: { v: { name: 'Cloud key 2' } } });
            context.assertCurrent();
        } finally { context.dispose(); }
    });

    it.each(['personal-action', 'captured-account'] as const)('on an E2EE Account, re-seals a rotation of a Plain resource to E2EE instead of writing Plain through %s', async entry => {
        const account = await openAccount('e2ee', { ask: entry === 'captured-account' });
        const content = { v: 1 as const, name: 'Key', kind: 'token' as const, value: 'old-value' };
        account.materialRow('resource-a', 'plain', sealSavedSecretResourceStoredContentV1({ resourceId: 'resource-a', mode: 'plain', content }), 3);
        account.setEffect((path, body) => path.endsWith('/envelope-census') ? Response.json({ resourceId: 'resource-a', revision: 4, nextCursor: null, recipients: [] })
            : Response.json({ resourceId: SharedSavedSecretUpdateInputV1Schema.parse(body).resourceId, revision: 4 }));
        if (entry === 'captured-account') {
            const context = await captureLazyActionAccountContext(account.scope.serverId);
            try {
                expect(await updateSavedSecretResourceInContext(context, { resourceId: 'resource-a', nextValue: 'rotated-value' })).toEqual({ ok: true });
                context.assertCurrent(); // Borrowing the admitted context must not dispose its lifetime.
            } finally { context.dispose(); }
        } else {
            expect(await updateSavedSecretResource({ scope: account.scope, resourceId: 'resource-a', expectedRevision: 3,
                nextValue: 'rotated-value', decryptDataKeyEnvelope: async () => null })).toEqual({ ok: true });
        }
        const input = SharedSavedSecretUpdateInputV1Schema.parse(account.writes[0]!.body);
        expect(input).toMatchObject({ resourceId: 'resource-a', expectedRevision: 3, toMode: 'e2ee', storedContent: { t: 'encrypted' } });
        expect(input).not.toHaveProperty('accountGrants');
        expect(input).not.toHaveProperty('teamGrants');
        expect(input).not.toHaveProperty('groupGrants');
        expect(JSON.stringify(input)).not.toContain('rotated-value');
        const sealingKey = await getSyncSingleton().encryption!.decryptEncryptionKey(input.keyEnvelopes![0]!.encryptedDataKey, { ...account.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive' });
        expect(openSavedSecretResourceStoredContentV1({ resourceId: 'resource-a', mode: 'e2ee', storedContent: input.storedContent, resourceDataKey: sealingKey! }))
            .toMatchObject({ value: 'rotated-value' });
    });

    it('on an E2EE Account, the update Action keeps the form on a rename and asks for it with a new value', async () => {
        const account = await openAccount('e2ee');
        const content = { v: 1 as const, name: 'Key', kind: 'token' as const, value: 'old-value' };
        account.materialRow('resource-a', 'plain', sealSavedSecretResourceStoredContentV1({ resourceId: 'resource-a', mode: 'plain', content }), 3);
        account.setEffect((path, body) => path.endsWith('/envelope-census') ? Response.json({ resourceId: 'resource-a', revision: 4, nextCursor: null, recipients: [] })
            : Response.json({ resourceId: SharedSavedSecretUpdateInputV1Schema.parse(body).resourceId, revision: 4 }));
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        try {
            const execute = createUiPersonalSavedSecretActionExecute(context, createHomeDomainActionExecutorForScope(account.scope));
            const update = (input: object) => execute({ actionId: 'secrets.update',
                input: { secretId: 'resource-a', expectedUpdatedAt: 3, ...input }, context: { surface: 'ui' } });
            const refused = await update({ value: 'new-value' });
            expect(refused).toMatchObject({ ok: false, errorCode: 'saved_secret_storage_choice_required', effectAttempted: false });
            expect(refused).toHaveProperty('error', expect.stringMatching(/home_managed.*encrypted/));
            expect(account.writes).toHaveLength(0);
            await update({ name: 'Renamed' });
            await update({ value: 'new-value', storage: 'home_managed' });
            await update({ value: 'new-value', storage: 'encrypted' });
        } finally { context.dispose(); }
        expect(account.writes.filter(write => write.path.endsWith('/update')).map(write => write.body)).toMatchObject([
            { toMode: 'plain', storedContent: { t: 'plain', v: { name: 'Renamed', value: 'old-value' } } },
            { toMode: 'plain', storedContent: { t: 'plain', v: { name: 'Key', value: 'new-value' } } },
            { toMode: 'e2ee', storedContent: { t: 'encrypted' } },
        ]);
    });

    it.each([{ value: 'new-value' }, { name: 'Renamed' }])('the update Action keeps the name in the encrypted content (%o)', async change => {
        const account = await openAccount('e2ee');
        const key = new Uint8Array(32).fill(9);
        const content = { v: 1 as const, name: 'Key', kind: 'token' as const, value: 'old-value' };
        account.materialRow('resource-a', 'e2ee', sealSavedSecretResourceStoredContentV1({ resourceId: 'resource-a', mode: 'e2ee',
            resourceDataKey: key, content, randomBytes: tweetnacl.randomBytes }), 3, key);
        account.setEffect(() => Response.json({ resourceId: 'resource-a', revision: 4 }));
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        try {
            const execute = createUiPersonalSavedSecretActionExecute(context, createHomeDomainActionExecutorForScope(account.scope));
            const refused = await execute({ actionId: 'secrets.update', input: { secretId: 'resource-a', expectedUpdatedAt: 3,
                storage: 'home_managed', ...change }, context: { surface: 'ui' } });
            expect(refused).toMatchObject({ ok: false, errorCode: 'saved_secret_encrypted', effectAttempted: false });
            expect(refused).toHaveProperty('error', expect.stringContaining('Only its owner can make it Home-managed'));
            expect(account.writes).toHaveLength(0);
            const saved = await execute({ actionId: 'secrets.update', input: { secretId: 'resource-a', expectedUpdatedAt: 3,
                ...change }, context: { surface: 'ui' } });
            expect(saved).toMatchObject({ secretId: 'resource-a', updatedAt: 4 });
        } finally { context.dispose(); }
        expect(account.writes).toHaveLength(1);
        const body = account.writes[0]!.body;
        expect(body).not.toHaveProperty('displayName');
        const update = SharedSavedSecretUpdateInputV1Schema.parse(body);
        expect(openSavedSecretResourceStoredContentV1({ resourceId: 'resource-a', mode: 'e2ee',
            storedContent: update.storedContent, resourceDataKey: key })).toEqual({ ...content, ...change });
    });

    it('rejects unsigned content for an owned ID and can replace a keyless plain write', async () => {
        const account = await openAccount('e2ee');
        const ownerKeys = [deriveSavedSecretOwnerKeyV1(deriveAccountContentRootV2(new Uint8Array(32).fill(24)))];
        const resourceId = makeOwnedSavedSecretIdV1(ownerKeys[0]!, tweetnacl.randomBytes);
        const ref = `happier:shared-secret:v1:${resourceId}`;
        const key = new Uint8Array(32).fill(9);
        const content = { v: 1 as const, name: 'Key', kind: 'token' as const, value: 'original' };
        const read = () => withProfileAccount(account.scope, undefined, context => readSavedSecretReferenceInContext(context, ref));
        const sealEncrypted = (keys?: readonly Uint8Array[]) => sealSavedSecretResourceStoredContentV1({
            resourceId, mode: 'e2ee', resourceDataKey: key, randomBytes: tweetnacl.randomBytes, content, ownerKeys: keys,
        });
        account.materialRow(resourceId, 'e2ee', sealEncrypted(), 1, key);
        expect(await read()).toMatchObject({ ok: false, reason: 'unavailable' });
        account.materialRow(resourceId, 'e2ee', sealEncrypted(ownerKeys), 2, key);
        expect(await read()).toMatchObject({ ok: true, value: 'original' });
        account.materialRow(resourceId, 'plain',
            sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content: { ...content, value: 'keyless edit' } }), 3);
        expect(await read()).toMatchObject({ ok: false, reason: 'unavailable' });

        account.setEffect((_path, body) => {
            const update = SharedSavedSecretUpdateInputV1Schema.parse(body);
            account.materialRow(resourceId, 'plain', update.storedContent, 4);
            return Response.json({ resourceId, revision: 4 });
        });
        expect(await updateSavedSecretResource({ scope: account.scope, resourceId, expectedRevision: 3, toMode: 'plain',
            nextValue: 'replacement', decryptDataKeyEnvelope: async () => null })).toEqual({ ok: true });
        expect(await read()).toMatchObject({ ok: true, value: 'replacement', revision: 4 });
    });

    it('on an E2EE Account, "Keep Home-managed" sends the confirmed Plain directive for a resource that is already Plain', async () => {
        const account = await openAccount('e2ee');
        const content = { v: 1 as const, name: 'Key', kind: 'token' as const, value: 'old-value' };
        account.materialRow('resource-a', 'plain', sealSavedSecretResourceStoredContentV1({ resourceId: 'resource-a', mode: 'plain', content }), 3);
        account.setEffect((_path, body) => Response.json({ resourceId: SharedSavedSecretUpdateInputV1Schema.parse(body).resourceId, revision: 4 }));
        expect(await updateSavedSecretResource({ scope: account.scope, resourceId: 'resource-a', expectedRevision: 3, toMode: 'plain',
            nextValue: 'rotated-value', decryptDataKeyEnvelope: async () => null })).toEqual({ ok: true });
        const input = SharedSavedSecretUpdateInputV1Schema.parse(account.writes[0]!.body);
        expect(input).toMatchObject({ toMode: 'plain', storedContent: { t: 'plain', v: { value: 'rotated-value' } } });
        expect(input.keyEnvelopes).toBeUndefined();
    });

    it.each(['rename', 'to-plain', 'to-e2ee'] as const)('reopens and reseals resource content for %s without retaining the opened key', async transition => {
        const account = await openAccount('e2ee');
        const resourceMode = transition === 'to-e2ee' ? 'plain' : 'e2ee';
        const openedKey = new Uint8Array(32).fill(9);
        const content = { v: 1 as const, name: 'Key', kind: 'token' as const, value: 'private-value' };
        const storedContent = resourceMode === 'plain'
            ? sealSavedSecretResourceStoredContentV1({ resourceId: 'resource-a', mode: resourceMode, content })
            : sealSavedSecretResourceStoredContentV1({ resourceId: 'resource-a', mode: resourceMode, content, resourceDataKey: openedKey, randomBytes: tweetnacl.randomBytes });
        account.materialRow('resource-a', resourceMode, storedContent, 3,
            resourceMode === 'e2ee' ? openedKey : undefined);
        account.setEffect((path, body) => {
            if (path.endsWith('/envelope-census')) return Response.json({ resourceId: 'resource-a', revision: 4, nextCursor: null, recipients: [] });
            const input = SharedSavedSecretUpdateInputV1Schema.parse(body);
            return Response.json({ resourceId: input.resourceId, revision: 4 });
        });
        expect(await updateSavedSecretResource({ scope: account.scope, resourceId: 'resource-a', expectedRevision: 3,
            nextName: 'Renamed', ...(transition === 'rename' ? {} : { toMode: transition === 'to-plain' ? 'plain' : 'e2ee' }),
            decryptDataKeyEnvelope: async () => openedKey })).toEqual({ ok: true });
        const input = SharedSavedSecretUpdateInputV1Schema.parse(account.writes[0]!.body);
        const mode = transition === 'to-plain' ? 'plain' : 'e2ee';
        const sealingKey = transition === 'to-e2ee'
            ? await getSyncSingleton().encryption!.decryptEncryptionKey(input.keyEnvelopes![0]!.encryptedDataKey, { ...account.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive' })
            : new Uint8Array(32).fill(9);
        const opened = mode === 'plain'
            ? openSavedSecretResourceStoredContentV1({ resourceId: 'resource-a', mode, storedContent: input.storedContent })
            : sealingKey ? openSavedSecretResourceStoredContentV1({ resourceId: 'resource-a', mode, storedContent: input.storedContent, resourceDataKey: sealingKey }) : null;
        expect(opened).toMatchObject({ name: 'Renamed', value: 'private-value' });
        if (resourceMode === 'e2ee') expect(openedKey).toEqual(new Uint8Array(32));
        if (transition === 'to-e2ee') expect(input.keyEnvelopes![0]!.recipientAccountId).toBe(account.scope.accountId);
    });

    it.each([false, true])('deletes only after the real owner reference census (in use: %s)', async inUse => {
        const account = await openAccount('plain', { raw: inUse ? { mcpServersSettingsV1: { v: 1, strictMode: false,
            servers: [{ id: 'server-a', env: { TOKEN: { t: 'savedSecret', secretId: 'happier:shared-secret:v1:resource-a' } } }], bindings: [] } } : {} });
        account.setEffect(() => inUse
            ? Response.json({ error: 'resource_in_use' }, { status: 400 })
            : Response.json({ resourceId: 'resource-a' }));
        expect(await deleteSavedSecretResource({ scope: account.scope, resourceId: 'resource-a',
            expectedRevision: 3, expectedSettingsVersion: 7 })).toMatchObject(inUse ? { ok: false, reason: 'in_use' } : { ok: true });
        expect(account.writes.filter(write => write.path.endsWith('/delete'))).toHaveLength(1);
        expect(account.writes[0]!.body).toMatchObject({ resourceId: 'resource-a', expectedRevision: 3,
            expectedSettingsVersion: 7, referenceCensus: { accountMode: 'plain', profiles: { referenceGuardRevision: 3, rows: [] } } });
    });

    it('removes a pasted token resource through the Home action despite a stale credential profile', async () => {
        const account = await openAccount('plain');
        const { createUiConnectedServiceAction } = await import('@/sync/ops/actions/connectedServiceActionDeps');
        const ref = { service: { pluginId: 'happier.machine.vercel', localId: 'vercel' }, accountId: 'vercel-fixture' };
        const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
        const resourceId = 'connection-created';
        const independentId = 'independent';
        const snapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
            ref, authenticationModeId: 'token', revisionSemantics: 'revisioned', credentialRevision,
            configurationRevision: 'fixture-configuration', metadata: { scopes: [] },
            content: { t: 'plain', v: { v: 1, values: {} } }, createdSavedSecretResourceIds: [resourceId],
        });
        const content = { v: 1 as const, name: 'Key', kind: 'token' as const, value: 'synthetic-token' };
        for (const id of [resourceId, independentId]) {
            account.materialRow(id, 'plain', sealSavedSecretResourceStoredContentV1({ resourceId: id, mode: 'plain', content }));
        }
        storage.getState().applyProfile(AccountProfileSchema.parse({ ...storage.getState().profile, connectedAccountsV4: [{
            ref, authenticationModeId: 'token', status: 'connected', revisionSemantics: 'revisioned', credentialRevision,
            configurationReady: true, configurationRevision: 'fixture-configuration', savedSecretResourceIds: [resourceId],
        }] }));
        let revoked = false;
        account.setCredentialRequest((url, method) => {
            if (method === 'DELETE') {
                expect(url.searchParams.get('expectedCredentialRevision')).toBe(credentialRevision);
                revoked = true;
                return Response.json({ success: true });
            }
            expect(revoked).toBe(false);
            return Response.json(snapshot);
        });
        account.setEffect((path, body) => {
            expect(path).toBe(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.delete']);
            const input = SharedSavedSecretDeleteInputV1Schema.parse(body);
            expect(revoked).toBe(true);
            expect(input).toMatchObject({ resourceId, onlyIfUnshared: true });
            account.resources.delete(input.resourceId);
            return Response.json({ resourceId: input.resourceId });
        });
        const context = await captureLazyActionAccountContext(account.scope.serverId);
        try {
            const result = await createUiConnectedServiceAction(context)({ actionId: 'connectedServices.accounts.revoke',
                input: { account: ref, expectedCredentialRevision: credentialRevision, cleanupGroupReferences: false },
                context: { surface: 'ui', authority: 'present_user' } });
            expect(result).toMatchObject({ status: 'revoked', account: ref });
            expect([...account.resources.keys()]).toEqual([independentId]);
        } finally { context.dispose(); }
    });

    it('keeps uncertain audience replacement visible for read-back recovery', async () => {
        const account = await openAccount();
        account.setEffect(() => { throw new TypeError('Network connection lost after commit'); });
        expect(await setSavedSecretResourceGrants({ scope: account.scope, resourceId: 'resource-a', expectedRevision: 3,
            encryptionMode: 'plain', accountGrants: ['account-b'], teamGrants: ['team-a'], groupGrants: ['group-a'] })).toEqual({ ok: false, reason: 'outcome_unknown', failure: {
                code: 'outcome_unknown', context: { kind: 'outcome_unknown' }, actionFailure: {
                    ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', requestId: expect.any(String),
                },
            } });
        expect(account.writes).toHaveLength(1);
        expect(SharedSavedSecretGrantsSetInputV1Schema.parse(account.writes[0]!.body)).toMatchObject({
            accountGrants: ['account-b'], teamGrants: ['team-a'], groupGrants: ['group-a'] });
    });

    /** The signed-in person's own record, through the real Account owners. */
    async function withShareRecord<T>(scope: ServerAccountScope, use: (store: Extract<Awaited<ReturnType<typeof openItemShareRecord>>, { mode: 'e2ee' }>['store']) => Promise<T>): Promise<T> {
        const context = await captureLazyActionAccountContext(scope.serverId);
        try {
            const host = await openItemShareRecord(context, 'saved_secret');
            if (host.mode !== 'e2ee') throw new Error(`Unexpected record host: ${host.mode}`);
            return await use(host.store);
        } finally { context.dispose(); }
    }

    it.each(['grants', 'cli-grants-approved', 'custody', 'custody-unrecorded', 'custody-other-person', 'explicit-agent-unrecorded', 'already-prepared', 'explicit-ui', 'explicit-agent', 'explicit-agent-complete', 'explicit-agent-approved', 'explicit-agent-rejected'] as const)('prepares only owed ready E2EE recipient envelopes (%s)', async phase => {
        const changesGrants = phase === 'grants' || phase === 'cli-grants-approved';
        const needsApproval = phase === 'explicit-agent-approved' || phase === 'explicit-agent-rejected' || phase === 'cli-grants-approved';
        const account = await openAccount('e2ee', { ask: needsApproval });
        if (needsApproval) {
            const sealCurrentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({
                secret: new Uint8Array(32).fill(24), homeId: account.homeId, accountId: account.scope.accountId,
            });
            account.setEncryptionReadResponse((path, search) => path + search === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1
                ? Response.json({ ...sealCurrentness, settingsVersion: account.settingsVersion })
                : undefined);
        }
        const key = new Uint8Array(32).fill(9);
        const content = sealSavedSecretResourceStoredContentV1({ resourceId: 'resource-a', mode: 'e2ee', resourceDataKey: key,
            content: { v: 1, name: 'Key', kind: 'token', value: 'private-value' }, randomBytes: tweetnacl.randomBytes });
        const owned = account.materialRow('resource-a', 'e2ee', content, changesGrants ? 3 : 4, key);
        account.materialRow('received-a', 'e2ee', sealSavedSecretResourceStoredContentV1({ resourceId: 'received-a', mode: 'e2ee', resourceDataKey: key,
            content: { v: 1, name: 'Received', kind: 'token', value: 'received-private' }, randomBytes: tweetnacl.randomBytes }), 4, key, 'recipient');
        account.materialRow('plain-a', 'plain', { t: 'plain', v: { v: 1, name: 'Plain', kind: 'token', value: 'plain' } });
        const recipientRecovery = new Uint8Array(32).fill(17);
        const readyProof = await enrollFixtureRecipient(account.homeId, 'ready-recipient', recipientRecovery);
        if (!readyProof.signedXWingRecipient) throw new Error('Expected ready recipient enrollment');
        const readyBinding = projectVerifiedOtherResourceRecipientV1(readyProof.signedXWingRecipient.binding);
        // Whom the Home lists is not enough: these passes run without the person choosing anybody.
        const unrecorded = phase === 'custody-unrecorded' || phase === 'custody-other-person' || phase === 'explicit-agent-unrecorded';
        if (phase === 'custody-other-person') await withShareRecord(account.scope, store => store.set([{ id: 'resource-a',
            audience: { accountIds: ['chosen-person'], teamIds: [], groupIds: [] } }]));
        else if (!unrecorded && !changesGrants && phase !== 'explicit-ui') await withShareRecord(account.scope, store => store.set([{ id: 'resource-a',
            audience: { accountIds: ['plain-recipient', 'ready-recipient'], teamIds: [], groupIds: [] } }]));
        const predecessorPublicKey = tweetnacl.box.keyPair.fromSecretKey(recipientRecovery).publicKey;
        const readyRecipient = (envelopeStatus: 'prepared' | 'missing') => ({ account: { kind: 'account', accountId: 'ready-recipient', firstName: null, lastName: null, username: null, avatarUrl: null },
            readiness: { status: 'available', contentPublicKey: encodeBase64(predecessorPublicKey, 'base64'),
                contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(predecessorPublicKey) }, envelopeStatus, ...readyProof });
        account.setEffect((path, body) => {
            // The custodian-wide census lists only owed recipients of resources that owe something.
            if (path.endsWith('/envelope-census/owed')) return Response.json({ resources: phase === 'already-prepared' ? []
                : [{ resourceId: 'resource-a', revision: 4, recipients: [readyRecipient('missing')] }] });
            if (path.endsWith('/envelope-census')) return Response.json({ resourceId: 'resource-a', revision: 4, nextCursor: null,
                recipients: [
                    ...(phase === 'explicit-agent-complete' ? [] : [{ account: { kind: 'account', accountId: 'plain-recipient', firstName: null, lastName: null, username: null, avatarUrl: null }, readiness: { status: 'unavailable', reason: 'plain_account' }, envelopeStatus: 'missing' }]),
                    readyRecipient(phase === 'already-prepared' || account.writes.some(write => write.path.endsWith('/envelopes/repair')) ? 'prepared' : 'missing'),
                ] });
            if (path.endsWith('/grants')) {
                SharedSavedSecretGrantsSetInputV1Schema.parse(body);
                owned.entry = { ...owned.entry, revision: 4 };
                return Response.json({ resourceId: 'resource-a', revision: 4 });
            }
            const repair = SavedSecretResourceEnvelopeRepairInputV1Schema.parse(body);
            return Response.json({ resourceId: repair.resourceId, revision: 4 });
        });
        if (phase === 'grants') expect(await setSavedSecretResourceGrants({ scope: account.scope, resourceId: 'resource-a', expectedRevision: 3,
            encryptionMode: 'e2ee', accountGrants: ['plain-recipient', 'ready-recipient'], teamGrants: [], groupGrants: [],
        })).toEqual({ ok: true, resourceId: 'resource-a', revision: 4, preparation: { status: 'pending', skippedRecipientAccountIds: ['plain-recipient'] } });
        else if (phase === 'cli-grants-approved') {
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const executor = createDefaultActionExecutor();
            const context = { surface: 'cli', authority: 'account_automation', serverId: account.scope.serverId,
                runtimeAccountId: account.scope.accountId, actionCaller: { kind: 'host' } } as const;
            const request = await executor.execute('secrets.shared.grants.set',
                { resourceId: 'resource-a', expectedRevision: 3, accountGrants: ['plain-recipient', 'ready-recipient'], teamGrants: [], groupGrants: [] },
                { ...context, actionRequestId: 'cli-grants-approved' });
            expect(request, request.ok ? undefined : request.errorCode).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
            const artifactId = request.ok && request.result && typeof request.result === 'object' ? Reflect.get(request.result, 'artifactId') : null;
            if (typeof artifactId !== 'string') throw new Error('Expected real grant approval Artifact');
            expect(account.writes).toEqual([]);
            const approved = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
                { ...context, surface: 'ui', authority: 'present_user' });
            expect(approved).toMatchObject({ ok: true, result: { status: 'executed' } });
        } else if (phase === 'explicit-ui') {
            // The real Home catalog publishes the resource mode; old partial
            // material fixtures omit it and decode to an unavailable editor.
            const summary = (accountId: string) => ({ kind: 'account' as const, accountId, name: null, firstName: null, lastName: null, username: null, avatarUrl: null });
            owned.entry = { ...owned.entry, encryptionMode: 'e2ee',
                audience: { accounts: [summary('plain-recipient'), summary('ready-recipient')], teams: [], groups: [] } };
            await refreshSavedSecretCatalog(account.scope);
            const entry = getSavedSecretCatalogSnapshot(account.scope)?.data?.find(row => row.ref === owned.entry.ref);
            if (!entry) throw new Error('Expected decoded Saved Secret catalog row');
            const { SavedSecretAccessEditor } = await import('@/components/secrets/SavedSecretAccessEditor');
            const screen = await renderScreen(React.createElement(SavedSecretAccessEditor, {
                scope: account.scope, target: { kind: 'shared', entry }, onClose: () => {}, onSaved: async () => {},
            }));
            await vi.waitFor(() => expect(screen.findByTestId('saved-secret-recipient-finish-sharing')).toBeTruthy());
            // The open editor keeps the list it shows. A newer list of the same revision is not what the person confirms.
            owned.entry = { ...owned.entry, audience: { accounts: [summary('plain-recipient'), summary('ready-recipient'), summary('late-recipient')], teams: [], groups: [] } };
            await refreshSavedSecretCatalog(account.scope);
            await screen.pressByTestIdAsync('saved-secret-recipient-finish-sharing');
            await vi.waitFor(() => expect(account.writes.some(write => write.path.endsWith('/envelopes/repair'))).toBe(true));
            // The ready recipient recovers; the unavailable recipient stays visible.
            await vi.waitFor(() => expect(screen.findByTestId('saved-secret-recipient-finish-sharing')).toBeNull());
            expect(screen.findByTestId('saved-secret-recipient:ready-recipient')).toBeTruthy();
            expect(screen.findByTestId('saved-secret-recipient:plain-recipient')).toBeTruthy();
            expect(screen.findByTestId('saved-secret-access-failure')).toBeNull();
        } else if (phase.startsWith('explicit-agent')) {
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const executor = createDefaultActionExecutor();
            const input = { resourceId: 'resource-a', expectedRevision: 4 };
            const context = { surface: 'agent', authority: 'account_automation', serverId: account.scope.serverId,
                runtimeAccountId: account.scope.accountId, actionCaller: { kind: 'host' } } as const;
            let result = await executor.execute('secrets.shared.repair', input, { ...context, actionRequestId: `repair-${phase}-1` });
            const failureSummary = (response: typeof result): string | undefined => {
                if (response.ok) return undefined;
                const reason = AccountRecipientEnvelopeUnavailableReasonSchema.safeParse(
                    response.details && typeof response.details === 'object' ? Reflect.get(response.details, 'reason') : undefined);
                return JSON.stringify({ errorCode: response.errorCode, phase: response.failureCause?.phase,
                    ...(reason.success ? { reason: reason.data } : {}) });
            };
            if (needsApproval) {
                const artifactIdFrom = (request: typeof result): string => {
                    expect(request, failureSummary(request)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
                    const artifactId = request.ok && request.result && typeof request.result === 'object' ? Reflect.get(request.result, 'artifactId') : null;
                    if (typeof artifactId !== 'string') throw new Error('Expected real repair approval Artifact');
                    return artifactId;
                };
                let artifactId = artifactIdFrom(result);
                // Ask holds before census, material acquisition or a repair write.
                expect(account.censusReads).toEqual([]);
                expect(account.materialReadPaths).toEqual([]);
                expect(account.writes).toEqual([]);
                const person = { ...context, surface: 'ui', authority: 'present_user' } as const;
                if (phase === 'explicit-agent-rejected') {
                    const rejected = await executor.execute('approval.request.decide', { artifactId, decision: 'reject' }, person);
                    expect(rejected, failureSummary(rejected)).toMatchObject({ ok: true, result: { status: 'rejected' } });
                    expect(account.writes).toEqual([]);
                    result = await executor.execute('secrets.shared.repair', input, { ...context, actionRequestId: `repair-${phase}-2` });
                    artifactId = artifactIdFrom(result);
                }
                result = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, person);
                expect(result, failureSummary(result)).toMatchObject({ ok: true, result: { status: 'executed' } });
                expect(JSON.stringify(result)).not.toContain('private-value');
                expect(JSON.stringify(result)).not.toContain('encryptedDataKey');
            } else expect(result, failureSummary(result)).toEqual({ ok: true, result: { resourceId: 'resource-a', revision: 4,
                status: phase === 'explicit-agent-complete' ? 'complete' : 'incomplete' } });
        } else await repairCustodiedSavedSecretResourceEnvelopesBestEffort({
            scope: account.scope, encryption: { decryptEncryptionKey: async () => key },
        });
        if (phase.startsWith('custody') || (phase === 'already-prepared')) {
            // The surface sweep asks once, custodian-wide, and never per resource.
            expect(account.owedCensusReads).toHaveLength(1);
            expect(account.censusReads).toHaveLength(0);
        } else {
            if (phase !== 'explicit-ui') expect(account.censusReads).toHaveLength(1);
            expect(new URL(account.censusReads[0]!).searchParams.get('resourceId')).toBe('resource-a');
        }
        const repairs = account.writes.filter(write => write.path.endsWith('/envelopes/repair'));
        expect(repairs).toHaveLength(phase === 'already-prepared' || unrecorded ? 0 : 1);
        if (changesGrants || phase === 'explicit-ui') {
            expect((await withShareRecord(account.scope, store => store.read())).items).toEqual([{ id: 'resource-a',
                audience: { accountIds: ['plain-recipient', 'ready-recipient'], teamIds: [], groupIds: [] } }]);
        }
        if (repairs.length) {
            const repair = SavedSecretResourceEnvelopeRepairInputV1Schema.parse(repairs[0]!.body);
            expect(repair).toMatchObject({ resourceId: 'resource-a', expectedRevision: 4,
                keyEnvelopes: [{ recipientAccountId: 'ready-recipient', recipientContentPublicKeyFingerprint: readyBinding.bindingFingerprint }] });
            expect(openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(repair.keyEnvelopes[0]!.encryptedDataKey, 'base64'),
                purpose: 'saved-secret', recipient: await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(recipientRecovery))),
                kem: await loadXWingDraft11() })).toEqual(new Uint8Array(32).fill(9));
        }
        if (phase.startsWith('explicit-')) {
            // Explicit recovery never replaces the already-approved audience.
            expect(account.writes).toHaveLength(unrecorded ? 0 : 1);
        } else if (phase === 'already-prepared' || changesGrants) {
            // Grant opening owns a decoded key. The custody sweep skips the opener when nothing is owed.
            expect(key).toEqual(new Uint8Array(32).fill(9));
        } else expect(key).toEqual(new Uint8Array(32));
    });

    /** One owned secret and a Home that names one ready person who still waits for a key. */
    async function openOwedRecipient(resourceMode: 'plain' | 'e2ee', storedContentOf = 'resource-a') {
        const account = await openAccount('e2ee');
        const key = new Uint8Array(32).fill(9);
        const content = { v: 1 as const, name: 'Key', kind: 'token' as const, value: 'private-value' };
        const owned = account.materialRow('resource-a', resourceMode, resourceMode === 'plain'
            ? sealSavedSecretResourceStoredContentV1({ resourceId: 'resource-a', mode: 'plain', content })
            : sealSavedSecretResourceStoredContentV1({ resourceId: storedContentOf, mode: 'e2ee', resourceDataKey: key, content, randomBytes: tweetnacl.randomBytes }), 3, resourceMode === 'plain' ? undefined : key);
        const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(17)).publicKey;
        const waiting = { account: { kind: 'account', accountId: 'ready-recipient', firstName: null, lastName: null, username: null, avatarUrl: null },
            readiness: { status: 'available', contentPublicKey: encodeBase64(recipientPublicKey, 'base64'),
                contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(recipientPublicKey) }, envelopeStatus: 'missing',
            ...await enrollFixtureRecipient(account.homeId, 'ready-recipient', new Uint8Array(32).fill(17)) };
        account.setEffect((path, body) => {
            if (path.endsWith('/envelope-census')) return Response.json({ resourceId: 'resource-a', revision: 4, nextCursor: null, recipients: [waiting] });
            if (path.endsWith(SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update'])) {
                const update = SharedSavedSecretUpdateInputV1Schema.parse(body);
                const envelope = update.keyEnvelopes?.[0];
                account.resources.set('resource-a', { ...owned, encryptionMode: 'e2ee', storedContent: update.storedContent,
                    recipientEnvelope: envelope ? { encryptedDataKey: envelope.encryptedDataKey,
                        recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint } : null,
                    entry: { ...owned.entry, encryptionMode: 'e2ee', revision: 4 } });
            }
            return Response.json({ resourceId: 'resource-a', revision: 4 });
        });
        return { account, owned, repairs: () => account.writes.filter(write => write.path.endsWith('/envelopes/repair')) };
    }

    it.each([false, true])('delivers a Home-managed secret that becomes encrypted only to recorded people (recorded: %s)', async recorded => {
        const { account, repairs } = await openOwedRecipient('plain');
        if (recorded) await withShareRecord(account.scope, store => store.set([{ id: 'resource-a',
            audience: { accountIds: ['ready-recipient'], teamIds: [], groupIds: [] } }]));
        expect(await updateSavedSecretResource({ scope: account.scope, resourceId: 'resource-a', expectedRevision: 3,
            nextValue: 'rotated-value', decryptDataKeyEnvelope: async () => null }))
            .toEqual({ ok: true, ...(recorded ? {} : { preparation: { status: 'pending' } }) });
        expect(repairs()).toHaveLength(recorded ? 1 : 0);
    });

    it('says after an approval, too, that a recipient of the changed secret still waits', async () => {
        const { account } = await openOwedRecipient('plain');
        const approved = vi.fn();
        await updateSavedSecretResource({ scope: account.scope, resourceId: 'resource-a', expectedRevision: 3, nextValue: 'rotated-value',
            onApprovalSucceeded: approved, executeAdmittedMutation: async mutation => {
                const outcome = await runTeamAction(mutation);
                if (outcome.kind === 'succeeded') await mutation.onApprovalSucceeded?.(outcome.value);
                return outcome;
            } });
        expect(approved).toHaveBeenCalledExactlyOnceWith({ resourceId: 'resource-a', revision: 4, preparation: { status: 'pending' } });
    });

    it('opens who can use a secret when replacing it leaves a recipient waiting', async () => {
        const { account, owned } = await openOwedRecipient('plain');
        owned.entry = { ...owned.entry, encryptionMode: 'plain', audience: { accounts: [{ kind: 'account', accountId: 'ready-recipient',
            name: null, firstName: null, lastName: null, username: null, avatarUrl: null }], teams: [], groups: [] } };
        const ref = 'happier:shared-secret:v1:resource-a';
        const { router } = await import('expo-router');
        const { Modal } = await import('@/modal');
        // This Home keeps no readable secrets, so the person agrees to the encryption first.
        vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        const { SecretsSettingsScreen } = await import('@/components/settings/secrets/SecretsSettingsScreen');
        const screen = await renderScreen(React.createElement(SecretsSettingsScreen));
        try {
            await act(async () => { router.setParams({ secret: ref }); });
            await vi.waitFor(() => expect(screen.findByTestId(`saved-secret:${ref}:rotate`)).not.toBeNull());
            await screen.pressByTestIdAsync(`saved-secret:${ref}:rotate`);
            await act(async () => screen.changeTextByTestId(`saved-secret:${ref}:edit-input`, 'replacement-value'));
            await screen.pressByTestIdAsync(`saved-secret:${ref}:edit-save`);
            await vi.waitFor(() => expect(screen.findByTestId('saved-secret-recipient-finish-sharing')).not.toBeNull());
        } finally { await act(async () => { router.setParams({ secret: undefined }); }); }
    });

    it.each(['resource-a', 'resource-b'])('delivers a key only when it opens the shared secret itself (content of %s)', async storedContentOf => {
        const { account, repairs } = await openOwedRecipient('e2ee', storedContentOf);
        const own = storedContentOf === 'resource-a';
        expect(await setSavedSecretResourceGrants({ scope: account.scope, resourceId: 'resource-a', expectedRevision: 3,
            encryptionMode: 'e2ee', accountGrants: ['ready-recipient'], teamGrants: [], groupGrants: [],
        })).toEqual({ ok: true, resourceId: 'resource-a', revision: 4, ...(own ? {} : { preparation: { status: 'pending' } }) });
        expect(repairs()).toHaveLength(own ? 1 : 0);
    });

    it('says when Finish sharing cannot save what it shows', async () => {
        const { account, owned, repairs } = await openOwedRecipient('e2ee');
        owned.entry = { ...owned.entry, encryptionMode: 'e2ee', audience: { accounts: [{ kind: 'account', accountId: 'ready-recipient',
            name: null, firstName: null, lastName: null, username: null, avatarUrl: null }], teams: [], groups: [] } };
        await refreshSavedSecretCatalog(account.scope);
        const entry = getSavedSecretCatalogSnapshot(account.scope)?.data?.find(row => row.ref === owned.entry.ref);
        if (!entry) throw new Error('Expected decoded Saved Secret catalog row');
        account.kvRows.set(buildItemSharesKvKeyV1('saved_secret'), { key: buildItemSharesKvKeyV1('saved_secret'), version: 0, value: 'damaged' });
        const { SavedSecretAccessEditor } = await import('@/components/secrets/SavedSecretAccessEditor');
        const screen = await renderScreen(React.createElement(SavedSecretAccessEditor, {
            scope: account.scope, target: { kind: 'shared', entry }, onClose: () => {}, onSaved: async () => {},
        }));
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret-recipient-finish-sharing')).toBeTruthy());
        await screen.pressByTestIdAsync('saved-secret-recipient-finish-sharing');
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret-access-failure')).toBeTruthy());
        expect(repairs()).toHaveLength(0);
    });

    // Agent parity (owner rule): the screen's value-free reads are Actions answered by the same readers.
    it('answers Agent disclosure-history and recipient reads through the screen readers without values or keys', async () => {
        const account = await openAccount('e2ee');
        const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(17)).publicKey;
        const contentPublicKey = encodeBase64(recipientPublicKey, 'base64');
        const fingerprint = computeContentPublicKeyFingerprint(recipientPublicKey);
        const person = (accountId: string) => ({ kind: 'account', accountId, firstName: null, lastName: null, username: null, avatarUrl: null });
        const entry = { id: 'event-1', ref: 'happier:shared-secret:v1:resource-a', resourceRevision: 4, actorDisplayName: 'Ada',
            deviceId: 'device-1', createdAt: '2026-11-20T00:00:00.000Z', actorIsSelf: false, outcome: 'displayed',
            copyOutcome: 'succeeded', copyRequestedAt: '2026-11-20T00:00:01.000Z' };
        const historyBodies: unknown[] = [];
        let refusal: string | null = null;
        account.setEffect((path, body) => {
            if (refusal) return Response.json({ error: refusal }, { status: 403 });
            if (path.endsWith('/activity/read')) {
                historyBodies.push(body);
                return Response.json({ items: [entry], nextCursor: 'cursor-2' });
            }
            if (path.endsWith('/envelope-census')) return Response.json({ resourceId: 'resource-a', revision: 4, nextCursor: null, recipients: [
                { account: person('ready-recipient'), readiness: { status: 'available', contentPublicKey, contentPublicKeyFingerprint: fingerprint },
                    envelopeStatus: 'prepared' },
                { account: person('plain-recipient'), readiness: { status: 'unavailable', reason: 'plain_account' }, envelopeStatus: 'missing' },
            ] });
            throw new Error(`Unexpected Saved Secret request ${path}`);
        });
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const agent = { surface: 'agent', authority: 'account_automation', serverId: account.scope.serverId,
            runtimeAccountId: account.scope.accountId, actionCaller: { kind: 'host' } } as const;
        const history = await executor.execute('secrets.shared.disclosures.list', { resourceId: 'resource-a', cursor: 'cursor-1' },
            { ...agent, actionRequestId: 'history-1' });
        expect(history).toEqual({ ok: true, result: { items: [entry], nextCursor: 'cursor-2' } });
        // The Home's own activity reader keeps its cursor and page size.
        expect(historyBodies).toEqual([{ resourceId: 'resource-a', cursor: 'cursor-1' }]);
        const recipients = await executor.execute('secrets.shared.recipients.list', { resourceId: 'resource-a' },
            { ...agent, actionRequestId: 'recipients-1' });
        expect(recipients).toMatchObject({ ok: true, result: { resourceId: 'resource-a', revision: 4, recipients: [
            { account: { accountId: 'ready-recipient' }, readiness: { status: 'available' }, envelopeStatus: 'prepared' },
            { account: { accountId: 'plain-recipient' }, readiness: { status: 'unavailable', reason: 'plain_account' }, envelopeStatus: 'missing' },
        ] } });
        expect(JSON.stringify(recipients)).not.toContain(contentPublicKey);
        expect(JSON.stringify(recipients)).not.toContain(fingerprint);
        expect(account.censusReads).toHaveLength(1);
        expect(account.writes).toEqual([]);
        // The Home's owner-only refusal retains the actual HTTP status in each Action answer.
        refusal = 'forbidden';
        const recipientsRefusal = await executor.execute('secrets.shared.recipients.list', { resourceId: 'resource-a' },
            { ...agent, actionRequestId: 'recipients-2' });
        const historyRefusal = await executor.execute('secrets.shared.disclosures.list', { resourceId: 'resource-a' },
            { ...agent, actionRequestId: 'history-2' });
        for (const result of [recipientsRefusal, historyRefusal]) {
            expect.soft(result).toMatchObject({ ok: false, errorCode: 'forbidden', details: { httpStatus: 403 } });
        }
    });

    // Opening Saved Secrets used to read one census per owned E2EE resource. The sweep asks once for everything owed,
    // and leaving the surface stops it before any further read or write.
    it.each(['present', 'left'] as const)('sweeps every owned E2EE resource with one census read (%s)', async presence => {
        const account = await openAccount('e2ee');
        const key = new Uint8Array(32).fill(9);
        for (let index = 0; index < 6; index++) {
            const resourceId = `owned-${index}`;
            account.materialRow(resourceId, 'e2ee', sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', resourceDataKey: key,
                content: { v: 1, name: `Key ${index}`, kind: 'token', value: `private-${index}` }, randomBytes: tweetnacl.randomBytes }), 4, key);
        }
        const readyProof = await enrollFixtureRecipient(account.homeId, 'ready-recipient', new Uint8Array(32).fill(17));
        const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(17)).publicKey;
        const recipientFingerprint = computeContentPublicKeyFingerprint(recipientPublicKey);
        const leave = new AbortController();
        account.setEffect((path, body) => {
            if (path.endsWith('/envelope-census/owed')) {
                if (presence === 'left') leave.abort();
                return Response.json({ resources: [{ resourceId: 'owned-3', revision: 4, recipients: [{
                    account: { kind: 'account', accountId: 'ready-recipient', firstName: null, lastName: null, username: null, avatarUrl: null },
                    readiness: { status: 'available', contentPublicKey: encodeBase64(recipientPublicKey, 'base64'), contentPublicKeyFingerprint: recipientFingerprint },
                    envelopeStatus: 'missing', ...readyProof }] }] });
            }
            if (path.endsWith('/envelope-census')) throw new Error('No per-resource census');
            const repair = SavedSecretResourceEnvelopeRepairInputV1Schema.parse(body);
            return Response.json({ resourceId: repair.resourceId, revision: 4 });
        });
        await withShareRecord(account.scope, store => store.set([{ id: 'owned-3', audience: { accountIds: ['ready-recipient'], teamIds: [], groupIds: [] } }]));
        await repairCustodiedSavedSecretResourceEnvelopesBestEffort({
            scope: account.scope, encryption: { decryptEncryptionKey: async () => new Uint8Array(key) },
            signal: leave.signal });
        expect(account.owedCensusReads).toHaveLength(1);
        expect(account.censusReads).toHaveLength(0);
        const repairs = account.writes.filter(write => write.path.endsWith('/envelopes/repair'));
        if (presence === 'left') {
            expect(repairs).toHaveLength(0);
            expect(account.materialReadPaths).toHaveLength(0);
        } else {
            expect(repairs.map(write => SavedSecretResourceEnvelopeRepairInputV1Schema.parse(write.body).resourceId)).toEqual(['owned-3']);
        }
    });

    it.each(['update', 'delete'] as const)('settles an Inbox-refused %s with its retained typed cause', async operation => {
        const account = await openAccount('plain', { ask: true });
        account.materialRow('resource-a', 'plain', { t: 'plain', v: { v: 1, name: 'Key', kind: 'token', value: 'fixture-old' } }, 3);
        account.setEffect(() => Response.json({ error: 'forbidden' }, { status: 403 }));
        const failed = vi.fn();
        const parameters = { scope: account.scope, resourceId: 'resource-a', expectedRevision: 3, onApprovalFailed: failed,
            executeAdmittedMutation: ((mutation) => runTeamAction({ ...mutation, actionContext: {
                surface: 'agent', authority: 'account_automation',
                actionCaller: { kind: 'host' },
            } })) satisfies typeof runTeamAction,
        };
        const pending = await (operation === 'update'
            ? updateSavedSecretResource({ ...parameters, nextName: 'Renamed', decryptDataKeyEnvelope: async () => null })
            : deleteSavedSecretResource({ ...parameters, expectedSettingsVersion: 7 })).catch((error: unknown) => error);
        if (!(pending instanceof TeamActionApprovalPendingError) || typeof pending.registration === 'string') throw new Error('Expected result-bearing approval');
        expect(account.writes).toEqual([]);
        const artifactId = pending.registration.artifactId;
        await decideApprovalAsInbox(account.scope.serverId, artifactId, 'approve');
        const artifact = account.artifacts.find(candidate => candidate.id === artifactId);
        if (!artifact?.body) throw new Error('Expected stored settlement');
        const body = decodePlainArtifactStoredContent(artifact.body);
        if (!body || typeof body !== 'object' || typeof Reflect.get(body, 'body') !== 'string') throw new Error('Expected Plain settlement');
        const settled = ApprovalRequestV2Schema.parse(JSON.parse(Reflect.get(body, 'body')));
        expect(settled.status).toBe('failed');
        const header = buildApprovalRequestArtifactHeaderV1(settled);
        const observation: DecryptedArtifact = { id: artifact.id, header, title: header.title,
            body: JSON.stringify(settled), headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion,
            seq: artifact.seq, createdAt: artifact.createdAt, updatedAt: artifact.updatedAt, isDecrypted: true };
        pending.registration.onTerminal?.('failed', observation);
        const { readApprovalExecutionFailure } = await import('@happier-dev/protocol/approvals/approvalExecutionFailure');
        const refusal = readApprovalExecutionFailure(settled);
        expect(refusal?.requestId).toEqual(expect.any(String));
        expect(failed).toHaveBeenCalledWith('forbidden', expect.objectContaining({ ok: false, reason: 'failed',
            failure: expect.objectContaining({ actionFailure: expect.objectContaining(refusal!) }),
        }));
        expect(account.writes).toHaveLength(1);
        expect(account.resources.get('resource-a')).toMatchObject({ entry: { revision: 3 } });
    });

    it('grants on an Ask-on-UI row ask the person in place and write nothing when declined (87d625db617)', async () => {
        const account = await openAccount('plain', { ask: true });
        account.materialRow('resource-a', 'plain', { t: 'plain', v: { v: 1, name: 'Key', kind: 'token', value: 'private-value' } });
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
        try {
            const result = await setSavedSecretResourceGrants({ scope: account.scope, resourceId: 'resource-a', expectedRevision: 3,
                encryptionMode: 'plain', accountGrants: ['account-b'], teamGrants: [], groupGrants: [] });
            expect(confirm).toHaveBeenCalled();
            expect(result).toMatchObject({ ok: false });
            expect(account.artifacts).toEqual([]);
            expect(account.writes).toEqual([]);
        } finally { confirm.mockRestore(); }
    });

    it.each(['create', 'update', 'delete'] as const)('settles the exact approved %s result without redispatching the mutation', async operation => {
        const account = await openAccount('plain', { ask: true });
        account.materialRow('resource-a', 'plain', { t: 'plain', v: { v: 1, name: 'Key', kind: 'token', value: 'private-value' } });
        if (operation === 'delete') await refreshSavedSecretCatalog(account.scope);
        const succeeded = vi.fn();
        const failed = vi.fn();
        const common = { scope: account.scope, onApprovalSucceeded: succeeded, onApprovalFailed: failed, executeAdmittedMutation: agentMutation };
        const execution = operation === 'create' ? createSavedSecretResource({ ...common, name: 'Key', kind: 'token', value: 'private-value', accountGrants: [], teamGrants: [], groupGrants: [] })
            : operation === 'update' ? updateSavedSecretResource({ ...common, resourceId: 'resource-a', expectedRevision: 3, nextName: 'New', decryptDataKeyEnvelope: async () => null })
            : deleteSavedSecretResource({ ...common, resourceId: 'resource-a', expectedRevision: 3, expectedSettingsVersion: 7 });
        const pending = await execution.catch((error: unknown) => error);
        expect(pending).toBeInstanceOf(TeamActionApprovalPendingError);
        if (!(pending instanceof TeamActionApprovalPendingError) || typeof pending.registration === 'string') throw new Error('Expected result-bearing approval');
        expect(account.artifacts).toHaveLength(1);
        const artifact = account.artifacts[0]!;
        const body = decodePlainArtifactStoredContent(artifact.body!);
        if (!body || typeof body !== 'object' || typeof Reflect.get(body, 'body') !== 'string') throw new Error('Expected Plain Artifact body');
        const request = StoredApprovalRequestSchema.parse(JSON.parse(Reflect.get(body, 'body')));
        if (request.v !== 2) throw new Error('Expected canonical immutable approval origin');
        const resourceId = operation === 'create' && request.actionArgs && typeof request.actionArgs === 'object'
            ? Reflect.get(request.actionArgs, 'resourceId') : 'resource-a';
        const result = operation === 'delete' ? { resourceId } : { resourceId, revision: 4 };
        const settledAt = request.createdAtMs + 1;
        const decision = { kind: 'approve' as const, decidedAtMs: settledAt };
        // 8393ed9528c: a terminal observation includes the checks settled by automaticApproval.admit.
        expect(request.automaticChecks?.selected ?? []).toEqual([]);
        const settled = ApprovalRequestV2Schema.parse({ ...request, status: 'executed', updatedAtMs: settledAt,
            decision, ...(request.automaticChecks ? { automaticChecks: { ...request.automaticChecks,
                phase: 'passed', humanDecision: decision } } : {}), execution: { ok: true, executedAtMs: settledAt, result } });
        const observation: DecryptedArtifact = { id: artifact.id, header: buildApprovalRequestArtifactHeaderV1(settled),
            title: buildApprovalRequestArtifactHeaderV1(settled).title,
            body: JSON.stringify(settled), headerVersion: 2, bodyVersion: 2, seq: 2, createdAt: 1, updatedAt: 2, isDecrypted: true };
        if (operation === 'delete') {
            account.resources.delete('resource-a');
            account.setMaterialReadStatus(503);
        }
        expect(await pending.registration.onExecuted(observation)).toBe('consumed');
        if (operation === 'delete') expect(getSavedSecretCatalogSnapshot(account.scope)?.data).toEqual([]);
        expect(succeeded).toHaveBeenCalledWith(operation === 'create'
            ? { ok: true, resourceRef: `happier:shared-secret:v1:${String(resourceId)}`, revision: 4 } : result);
        expect(failed).not.toHaveBeenCalled();
        expect(account.writes).toEqual([]);
    });
});
// Native filesystem classes are an OS boundary, not part of this source-driven UI journey.
vi.mock('expo-file-system', async () =>
    (await import('@/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock().module);
