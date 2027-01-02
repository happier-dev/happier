import 'fake-indexeddb/auto';
// Register the web transport and route presentation mocks before App imports.
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { getAccountSettingsRouteRouterMockRef, installAccountSettingsRouteModuleMocks } from '@/__tests__/routes/(app)/settings/accountSettingsRouteTestHelpers';
import { AccountEncryptionMigrateBlockersResponseSchema } from '@happier-dev/protocol/account/encryptionMigrate';
import { CHANNEL_DELIVERIES_COLLECTION_ID, CONVERSATION_CORE_PLUGIN_ID_V1 } from '@happier-dev/protocol/actions/channelManagementActionIdsV1';
import { readAccountEncryptionOffAtMsV1 } from '@happier-dev/protocol/account/encryptionOffStatementV1';
import React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, beforeAll, expect, it, onTestFinished, vi, type MockInstance } from 'vitest';
import nacl from 'tweetnacl';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1, ConnectedAccountCatalogRowReadResponseV1Schema, CONNECTED_PURPOSE_ACCOUNT_CIPHER_KIND_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { buildItemSharesKvKeyV1, emptyItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { admitAccountWritePolicy, openAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectVerifiedOtherResourceRecipientV1, readResourceBirthRecipientStateV1, resolveResourceBirthEnvelopeV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { openSessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { decryptSecretValueForAccount, SecretStringV1Schema } from '@happier-dev/protocol/crypto/settingsSecretStringsV1';
import { ACCOUNT_SCOPED_BLOB_V2_PREFIX } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema, ACP_CATALOG_ACCOUNT_CIPHER_KIND_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogV1Schema, MCP_SERVER_CATALOG_ACCOUNT_CIPHER_KIND_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, PROVIDER_CONNECTIONS_ACCOUNT_CIPHER_KIND_V1, ProviderConnectionsCatalogV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { NOTIFICATION_CHANNELS_ROUTE_V1, NotificationChannelCatalogRecordV1Schema, NOTIFICATION_CHANNELS_CIPHER_KIND_V1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { deriveSavedSecretImportResourceIdV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { ListSessionFollowRulesResponseV1Schema, SESSION_FOLLOW_RULES_ROUTE_V1, SESSION_FOLLOW_RULE_CIPHER_KIND_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { AUTHORING_MEMORY_ROUTE_V1 } from '@happier-dev/protocol/account/authoringMemory';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { WORKSPACE_EXECUTION_CONFIG_ROUTE_V1 } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigRowV1';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import {
    ACCOUNT_RECOVERY_ROTATION_PATH_V1,
    AccountRecoveryRotationResponseV1Schema,
} from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { KeyChallengeV2IssueResponseSchema } from '@happier-dev/protocol/auth/keyChallenge';
import { formatRecoveryKey, parseRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { withPasswordRecoveryEnvelope } from '@/auth/password/recoverPasswordEnvelopeSecret';
import { normalizeVerifiedEmail } from '@happier-dev/protocol/auth/verifiedEmail';
import { sealAutomationStoredActionDefinitionTemplateV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { resolveValidatedAutomationAccountEncryptionV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1 } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationSourceSelectorIdV1Schema, buildAutomationPluginEventOccurrenceEvidenceV1,
    deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { MACHINE_ACCESS_GRANT_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machine/accessActionIdsV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { createAccountScopedCryptoMaterialSnapshotV1, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealWorkflowCheckpointStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, sealWorkflowRunAcceptedEnvelopesV1,
    serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createHash, randomUUID } from 'node:crypto';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { createActionExecutor, RPC_METHODS } from '@happier-dev/protocol';
import * as cryptoRandom from '@/platform/cryptoRandom';
import { parseTokenPayload } from '@/utils/auth/parseToken';
import type { Encryption } from '@/sync/encryption/encryption';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { installPasswordKdfWorkerBoundary } from '@/dev/testkit/mocks/passwordKdfWorker';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { normalizePluginAccountCollectionContractV1,
    type PluginAccountCollectionContributionV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { createAccountPluginDataStorageHost } from '../../../../../cli/src/plugins/runtime/context/accountPluginDataStorage';
import { decodeStoredCredentials } from '../../../../../cli/src/persistence';
import { pluginDataRoutes } from '../../../../../server/sources/app/api/routes/plugins/data/pluginDataRoutes';
import { materializePluginCollectionContractsFromManifestTx } from '../../../../../server/sources/app/plugins/data/collections/contracts';
import { createResourceDataKey } from '../../../../../cli/src/api/encryption/resourceDataKey';
import { createClientActionReverseDispatcher } from '../../../../../cli/src/session/actions/clientActionReverseDispatch';
import { buildSessionMetadataEnvelopeCreateFields } from '../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { type LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { createDatabaseIntegrationHarness } from '../../../../../server/sources/testkit/databaseIntegrationHarness';
import { authRoutes } from '../../../../../server/sources/app/api/routes/auth/authRoutes';
import { accountRoutes } from '../../../../../server/sources/app/api/routes/account/accountRoutes';
import { automationRoutes } from '../../../../../server/sources/app/api/routes/automations/automationRoutes';
import { connectRoutes } from '../../../../../server/sources/app/api/routes/connect/connectRoutes';
import { artifactsRoutes } from '../../../../../server/sources/app/api/routes/artifacts/artifactsRoutes';
import { changesRoutes } from '../../../../../server/sources/app/api/routes/changes/changesRoutes';
import { featuresRoutes } from '../../../../../server/sources/app/api/routes/features/featuresRoutes';
import { kvRoutes } from '../../../../../server/sources/app/api/routes/kv/kvRoutes';
import { machinesRoutes } from '../../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { sessionRoutes } from '../../../../../server/sources/app/api/routes/session/sessionRoutes';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { auth as serverAuth } from '../../../../../server/sources/app/auth/auth';
import { upsertVerifiedMailboxEvidenceInTx } from '../../../../../server/sources/app/auth/verifiedMailboxEvidence';
import { inTx } from '../../../../../server/sources/storage/inTx';
import { portableQueryChunks } from '../../../../../server/sources/storage/portableQueryChunks';
import { captureSqlTelemetry } from '../../../../../server/sources/utils/sqlTelemetry';
import { mutatePluginAccountStorage } from '../../../../../server/sources/app/kv/pluginAccountStorage';
import { admitAutomationRunTx } from '../../../../../server/sources/app/automations/automationRunAdmissionService';
import { createHostedChannelsDeliveryCollection } from '../../../../../server/sources/app/automations/hostedChannelsDeliveryStorage';
import { createAutomationWorkflowRecipeFixture } from '../../../../../server/sources/testkit/automationWorkflowRecipe';
import { materializeWorkflowAcceptedSnapshotFixture } from '../../../../../server/sources/testkit/workflowAcceptedSnapshot';
import { encodeAutomationRunCause } from '../../../../../server/sources/app/automations/automationRunCauseCodec';
import { claimAutomationRun } from '../../../../../server/sources/app/automations/automationClaimService';
import { runAutomationScheduleWorkerPass } from '../../../../../server/sources/app/automations/automationScheduleWorker';
import { issueHostedPresetControllerJobCapabilityInTx } from '../../../../../server/sources/app/machines/managed/hostedPresetController';
import { runAutomationNow } from '../../../../../server/sources/app/automations/automationCrudService';
import { createSessionMessage } from '../../../../../server/sources/app/session/sessionWriteService';
import { encodeStoredText } from '../../../../../server/sources/storage/storedContent';
import { artifactBlobConversionUploadPrefix } from '../../../../../server/sources/storage/privateFiles/accountPrivateFileCustody';
import { encryptLegacy } from '../../../../../cli/src/api/encryption';
import { db } from '../../../../../server/sources/storage/db';
import { readDatabaseTransactionTimeoutsFromEnv } from '../../../../../server/sources/config/databaseTransactions';
import { SERVER_IDENTITY_CACHE_KEY } from '../../../../../server/sources/app/serverIdentity/serverIdentity';
import { createSignedAccountContentBinding } from '../../../../../server/sources/testkit/accountEncryption';
import { createRotatedE2eeAccount } from '../../../../../server/sources/testkit/rotatedAccount';
import { makeShareEligibleForTest } from '../../../../../server/sources/testkit/shareEligibility.testkit';
import { setEligibleMachineAccessGrantInTx } from '../../../../../server/sources/testkit/machineAccessGrant.testkit';
import { scopedPluginSettingsStorageAdapterForTests } from '@/sync/domains/plugins/settings/scopedPluginSettingsRuntime';
import { CLAUDE_AGENT_SETTINGS_CONTRIBUTION } from '../../../../../../packages/plugins/claude/src/agentSettings/definition';
import { CODEX_AGENT_SETTINGS_CONTRIBUTION } from '../../../../../../packages/plugins/codex/src/agentSettings/definition';
import { OPENCODE_AGENT_SETTINGS_CONTRIBUTION } from '../../../../../../packages/plugins/opencode/src/agentSettings/definition';

installTokenStorageWebPlatformMocks();
installAccountSettingsRouteModuleMocks();
/** The rented computer's own answer to a download: the transport to its daemon, which this file has none of. */
const guestDownloads = vi.hoisted(() => [] as Array<Readonly<{ machineId: string; rootPath: string; path: string; asZip: boolean;
    signal: AbortSignal | null | undefined; settle: (failure?: Readonly<{ error: string; errorCode?: string }>) => void }>>);
vi.mock('@/sync/domains/transfers/runtime/transferRuntime', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/domains/transfers/runtime/transferRuntime')>(),
    downloadDaemonWorkspaceFileToDestination: (async params => {
        const answer = createDeferred<Readonly<{ error: string; errorCode?: string }> | undefined>();
        params.signal?.addEventListener('abort', () => answer.resolve({ error: 'aborted' }), { once: true });
        guestDownloads.push({ machineId: params.machineId, rootPath: params.rootPath, ...params.request, signal: params.signal, settle: answer.resolve });
        const failure = await answer.promise;
        if (failure) return { ok: false, ...failure };
        const file = { name: 'field-guide.zip', sizeBytes: 3 };
        await params.onInit?.(file);
        await params.destination.writeBytes(new Uint8Array([1, 2, 3]));
        await params.destination.close?.();
        return { ok: true, ...file };
    }) satisfies typeof import('@/sync/domains/transfers/runtime/transferRuntime').downloadDaemonWorkspaceFileToDestination,
}));
const browser = await (await import('@/dev/testkit/harness/browserRuntimeHarness')).installBrowserRuntimeForTests({
    url: 'https://encryption-settings.test', onNavigate: () => {},
});
await (await import('@/dev/testkit/harness/authRouteRuntimeHarness')).initializeAuthRouteRuntimeForTests();
const { configureConnectedServerSocketBoundaryWithoutInitialCurrentness, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
installDisconnectedServerSocketBoundary();
const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
const { authGetTokenAtEndpoint } = await import('@/auth/flows/getToken');
const { enrollCreatedAccountPq } = await import('@/auth/flows/enrollCreatedAccountPq');
const { AuthProvider, getCurrentAuth, setCurrentAuth } = await import('@/auth/context/AuthContext');
const { deriveRecoveryContentKey, isDataKeyAuthCredentials, isLegacyAuthCredentials, readAccountE2eeCustody, TokenStorage, withAccountE2eeCustody } = await import('@/auth/storage/tokenStorage');
const { refreshStoredCredentialsForServer } = await import('@/auth/storage/refreshStoredCredentials');
const {
    ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1, ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1,
} = await import('@happier-dev/protocol/auth/refreshCredential');
const { resolveAuthCredentialsScopeKey } = await import('@/auth/storage/resolveAuthCredentialsScopeKey');
const { readOriginalRecoveryContentKey } = await import('@/auth/encryption/readOriginalRecoveryContentKey');
const { prepareAccountRecoveryKeyRotation } = await import('./prepareAccountRecoveryKeyRotation');
const { createServerFetchAtEndpoint } = await import('@/sync/http/client');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { fetchAccountEncryptionCurrentness } = await import('@/sync/api/account/apiAccountEncryptionMode');
const { readConnectedAccountCatalog, writeConnectedAccountCatalogRecord } = await import('@/sync/api/account/apiConnectedAccountCatalog');
const { writeAcpCatalogRecord } = await import('@/sync/api/account/apiAcpCatalog');
const { writeMcpServerCatalog } = await import('@/sync/api/account/apiMcpServerCatalog');
const { writeProviderCatalog } = await import('@/sync/api/account/apiProviderCatalog');
const { writeNotificationChannelCatalogInContext } = await import('@/sync/api/account/apiNotificationChannelCatalog');
const { readSavedSecretReferenceInContext } = await import('@/sync/api/account/apiSavedSecretCatalog');
const { executeSessionFollowAction } = await import('@/sync/api/session/sessionFollowApi');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { useAccountSecurityProjection } = await import('./useAccountSecurityProjection');
const { readEncryptionOffSignInWarning } = await import('./accountSecurityProjectionStore');
const { AccountEncryptionSettingsSection } = await import('./AccountEncryptionSettingsSection');
const { renderScreen, renderSettingsView } = await import('@/dev/testkit');
const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { getActiveServerAccountScope: readActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
const { holdNativeConfirmation } = await import('@/dev/testkit/harness/nativeConfirmation');
const { Modal, ModalProvider } = await import('@/modal');
const { storage } = await import('@/sync/domains/state/storage');
const { updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { finishLaunchCurtain } = await import('@/boot/launchCurtain');
const { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } = await import('@happier-dev/protocol/auth/accountRecoveryRotation');
const { resolveAccountScopedCryptoMaterialFromCredentials } = await import('@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials');
const { resolveAccountScopedStorageContext } = await import('@/sync/encryption/accountStorageContext');
const { convertAccountEncryptionMode } = await import('@/sync/ops/account/convertAccountEncryptionMode');
const { fetchAccountEncryptionMigrationSessionInventory } = await import('@/sync/ops/account/fetchAccountEncryptionMigrationSessionInventory');
const { enrollAccountPassword, prepareE2eeAccountPasswordEnroll, preparePlainAccountPasswordEnroll } = await import('@/sync/api/auth/accountSecurity');
const { resolveHomeKeyChallengeExpectedAudience } = await import('@/auth/flows/resolveHomeAuthenticationTarget');
const { createActivePluginCollectionClient } = await import('@/sync/api/plugins/data/activePluginCollectionClient');
const { loginEmailPassword } = await import('@/auth/password/loginEmailPassword');
const { createAutomationDefinition, getAutomationDefinition } = await import('@/sync/api/automations/apiAutomations');
const { createUiConnectedAccountContent } = await import('@/sync/ops/connectedAccounts/connectedAccountContent');
const { getQualifiedConnectedAccountCredentialV4 } = await import('@/sync/api/account/apiQualifiedConnectedAccountsV4');
const { sync } = await import('@/sync/sync');
const { executeMachineAccessHttpAction } = await import('@/sync/api/machines/machineAccessApi');
const { sessionDraftPhysicalKey } = await import('../../../../../server/sources/app/account/sessionDrafts/sessionDraftPhysicalKey');
const { decodeSessionDraftContentFromKv } = await import('../../../../../server/sources/app/account/sessionDrafts/sessionDraftService');
const { AES256Encryption } = await import('@/sync/encryption/encryptor');
const { EncryptionCache } = await import('@/sync/encryption/encryptionCache');
const { SessionEncryption } = await import('@/sync/encryption/sessionEncryption');
const { listAccountDraftsForEncryptionConversion } = await import('@/sync/api/account/apiSessionDrafts');
const { createSessionDraftCipher } = await import('@/sync/encryption/sessionDraftEncryption');
const { createSessionDraftRepository, ensureSessionDraftRepositoryHydrated, flushSessionDraft, getSessionDraftSnapshot,
    writeNewSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
const { fetchAndApplyProfile } = await import('@/sync/engine/account/syncAccount');
const { createUiClientActionReverseHandler } = await import('@/sync/ops/actions/clientActionReverseDispatch');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { deleteServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { createVoiceToolHandlers } = await import('@/voice/tools/handlers');
const { createVoiceSpokenDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
const { t } = await import('@/text');
const { createSavedSecretResource } = await import('@/sync/ops/settings/savedSecretResourceOperations');
const { deleteSavedSecretResource } = await import('@/sync/ops/settings/savedSecretDeletion');
const { encodeQualifiedConnectedAccountV4StructuredQueryValue } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec');
const { QualifiedConnectedAccountRefSchema } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence');
const { readHostedWorkerSecretChoices } = await import('@/sync/api/account/apiSavedSecretCatalog');
const { parseSavedSecretRefV1 } = await import('@happier-dev/protocol/account/settings/savedSecretReferenceV1');
const { resetVoiceSessionStoreForTests, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');

const homeUrl = 'https://encryption-settings.test';
const homeId = 'srv_encryption_settings_conversion';
let database: Pick<LightSqliteHarness, 'close' | 'resetEnv'>;
const measure = process.env.HAPPIER_MEASURE_WORKFLOW_SWITCH === '1';
const measureOnPostgres = measure && process.env.HAPPIER_DB_PROVIDER === 'postgres' && !!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID;
let observeHome: ((event: { method: string; path: string; requestBytes: number; responseBytes: number; ms: number; status: number; sqlCount?: number; replay?: { ms: number; status: number; sqlCount?: number } }) => void) | undefined;

let app: ReturnType<typeof createAuthenticatedTestApp>;
let terminalHomeUrl: string | undefined;
let restoreExecutor: (() => void) | undefined;
const migrations: number[] = [];
const homeRequests: string[] = [];
const migrationRootExposure: boolean[] = [];
let sourceRoot: Uint8Array | undefined;
/** The Home answers this path with a refusal while it is set. */
let refusedPath: string | undefined;

beforeAll(async () => {
    restoreExecutor = await installRealActionExecutorModuleLoader();
    finishLaunchCurtain();
    const env = { AUTH_REQUIRED_LOGIN_PROVIDERS: '',
            HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1',
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee', HAPPIER_PUBLIC_SERVER_URL: homeUrl, HAPPIER_SERVER_IDENTITY_ID: homeId };
    database = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-encryption-settings-', initAuth: true, initEncrypt: true, initFiles: true, env });
    if (measureOnPostgres) {
        await db.simpleCache.create({ data: { key: SERVER_IDENTITY_CACHE_KEY, value: homeId } });
    }
    app = createAuthenticatedTestApp({ authentication: 'real', bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 });
    authRoutes(app);
    featuresRoutes(app);
    accountRoutes(app);
    automationRoutes(app);
    connectRoutes(app);
    artifactsRoutes(app);
    changesRoutes(app);
    kvRoutes(app);
    pluginDataRoutes(app);
    machinesRoutes(app);
    sessionRoutes(app);
    await app.ready();
});
afterAll(async () => { restoreExecutor?.(); await app?.close(); await database?.close(); browser.restore(); });

async function homeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = new URL(String(input));
    const method = (init?.method ?? 'GET') as 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    if (url.pathname === refusedPath) {
        homeRequests.push(`${method} ${url.pathname} 409`);
        return new Response(JSON.stringify({ code: 'credential_unavailable' }), { status: 409, headers: { 'Content-Type': 'application/json' } });
    }
    const start = observeHome ? performance.now() : 0;
    const payload = init?.body instanceof Blob ? Buffer.from(await init.body.arrayBuffer()) : init?.body?.toString();
    const send = () => app.inject({ method, url: url.pathname + url.search, headers: Object.fromEntries(new Headers(init?.headers)),
        ...(payload === undefined ? {} : { payload }) });
    const measured = observeHome && method === 'POST' && url.pathname === '/v1/account/encryption/migrate'
        ? await captureSqlTelemetry(send)
        : undefined;
    const result = measured ? measured.result : await send();
    const ms = performance.now() - start;
    let replay: { ms: number; status: number; sqlCount?: number } | undefined;
    if (measured && result.statusCode === 200) {
        const startedAt = performance.now();
        const retry = await captureSqlTelemetry(send);
        replay = { ms: performance.now() - startedAt, status: retry.result.statusCode, sqlCount: retry.summary?.sqlCount };
    }
    observeHome?.({ method, path: url.pathname, requestBytes: Buffer.byteLength(String(init?.body ?? '')),
        responseBytes: result.rawPayload.byteLength, ms, status: result.statusCode, sqlCount: measured?.summary?.sqlCount, replay });
    homeRequests.push(`${method} ${url.pathname} ${result.statusCode}`);
    if (method === 'POST' && url.pathname === '/v1/account/encryption/migrate') {
        migrations.push(result.statusCode);
        if (sourceRoot) {
            const body = String(init?.body);
            migrationRootExposure.push(body.includes(encodeBase64(sourceRoot, 'base64'))
                || body.includes(encodeBase64(sourceRoot, 'base64url'))
                || body.includes(JSON.stringify(Array.from(sourceRoot))));
        }
    }
    const contentType = result.headers['content-type'];
    return new Response([204, 205, 304].includes(result.statusCode) ? null : new Uint8Array(result.rawPayload),
        { status: result.statusCode, headers: typeof contentType === 'string' ? { 'Content-Type': contentType } : undefined });
}

async function withCurrentAccount(run: (fixture: Readonly<{
    scope: { serverId: string; accountId: string };
    credentials: AuthCredentials;
    request: ReturnType<typeof createServerFetchAtEndpoint>;
}>, recoveryBackup?: string) => Promise<void>,
    signIn: 'recovery' | 'reopened-recovery' | 'unenrolled-recovery' | 'rotated' | 'rotated-linked-device' | 'data-key' | 'linked-device' | 'plain-created' = 'recovery',
    beforeRotation?: (fixture: CurrentAccount) => Promise<void | { email: string; password: string }>,
    secret = nacl.randomBytes(32), accountHomeUrl = homeUrl) {
    browser.activate();
    setRuntimeFetch(homeFetch);
    migrations.length = 0;
    migrationRootExposure.length = 0;
    homeRequests.length = 0;
    refusedPath = undefined;
    // A Home whose default is Plain creates the Account through its ordinary sign-up with no PQ enrollment.
    const homeDefaultMode = process.env.HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE;
    if (signIn === 'plain-created') process.env.HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE = 'plain';
    let token: string;
    try {
        ({ token } = await authGetTokenAtEndpoint({ endpointUrl: homeUrl, serverId: homeId,
            serverIdentityId: homeId, secret }));
    } finally {
        if (homeDefaultMode === undefined) delete process.env.HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE;
        else process.env.HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE = homeDefaultMode;
    }
    const principal = await serverAuth.verifyToken(token);
    if (!principal) throw new Error('Home did not create an Account');
    const accountId = principal.userId;
    let credentials: AuthCredentials = signIn === 'plain-created'
        ? { token, secret: encodeBase64(secret, 'base64url'), custody: 'historical' }
        : { token, secret: encodeBase64(secret, 'base64url') };
    const restore = (credentials: AuthCredentials) => restoreServerAccountForTest({ serverUrl: accountHomeUrl, serverIdentityId: homeId,
        accountId, credentials, request: homeFetch, configureSocket: configureConnectedServerSocketBoundaryWithoutInitialCurrentness });
    let account = await restore(credentials);
    const requestFor = (credentials: AuthCredentials) => createServerFetchAtEndpoint({ endpointUrl: accountHomeUrl, serverId: account.serverId, credentials });
    try {
        storage.setState({ isDataReady: true });
        if (signIn !== 'plain-created' && signIn !== 'unenrolled-recovery') {
            expect(await enrollCreatedAccountPq({ endpointUrl: accountHomeUrl, canonicalServerUrl: accountHomeUrl,
                serverId: account.serverId, serverIdentityId: homeId }, token)).toBe(true);
        }
        if (signIn === 'reopened-recovery') {
            // This fixture suppresses socket updates. Restore to read the completed enrollment.
            await account.dispose();
            account = await restore(credentials);
        }
        if (signIn === 'data-key' || signIn === 'linked-device') {
            const scope = { serverId: account.serverId, accountId };
            expect(await readConnectedAccountCatalog(scope, 'purposes')).toMatchObject({ status: 'ready' });
            const context = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
            try { await context.mutateRawSettings(withFixtureSettingsSecret); } finally { context.dispose(); }
            await account.dispose();
            // A linked device receives the Account content root with its data key; the plain data-key fixture omits it.
            credentials = { token, encryption: { ...deriveRecoveryContentKey(secret),
                ...(signIn === 'linked-device' ? { contentRoot: encodeBase64(deriveAccountContentRootV2(secret)) } : {}) } };
            account = await restore(credentials);
        }
        let recoveryBackup: string | undefined;
        if (signIn === 'rotated' || signIn === 'rotated-linked-device') {
            const request = requestFor(credentials);
            const passwordSignIn = await beforeRotation?.({
                scope: { serverId: account.serverId, accountId }, credentials, request,
            });
            const prepare = (currentBackup: string, password: Parameters<typeof prepareAccountRecoveryKeyRotation>[0]['password']) =>
                prepareAccountRecoveryKeyRotation({ request, accountId, homeId, homeOrigin: accountHomeUrl, currentBackup, password });
            const prepared = passwordSignIn
                ? await withPasswordRecoveryEnvelope({
                    ...passwordSignIn, request, readAddress: () => ({ serverUrl: accountHomeUrl, runtimeOrigin: accountHomeUrl, serverIdentityId: homeId }),
                }, unlocked => prepare(formatRecoveryKey(unlocked.secret, unlocked.locator), unlocked))
                : await prepare(formatRecoveryKey(secret), null);
            expect(await prepared.commit()).toBe(true);
            recoveryBackup = prepared.backup;
            const recovery = parseRecoveryKey(prepared.backup);
            if (!recovery.ok || !recovery.locator) throw new Error('Expected tagged recovery key');
            const { bytes, locator } = recovery;
            try {
                const bearer = await authGetTokenAtEndpoint({ endpointUrl: accountHomeUrl, serverId: homeId, serverIdentityId: homeId,
                    secret: bytes, locator, expectedAccountId: accountId, requireExistingAccount: true });
                if (signIn === 'rotated-linked-device') {
                    const contentRoot = deriveAccountContentRootV2(bytes);
                    try {
                        credentials = { token: bearer.token, rotatedContent: {
                            contentRoot: encodeBase64(contentRoot), recoveryLocator: encodeBase64(locator),
                        } };
                    } finally { contentRoot.fill(0); }
                } else {
                    const legacyContentKey = await readOriginalRecoveryContentKey({ request: requestFor(bearer), homeId, accountId,
                        locator, secret: bytes, assertCurrent: () => {} });
                    credentials = withAccountE2eeCustody({ ...bearer, secret: encodeBase64(bytes, 'base64url'),
                        recoveryLocator: encodeBase64(locator, 'base64url'), legacyContentKey }, 'active');
                }
            } finally { bytes.fill(0); }
            await account.dispose();
            account = await restore(credentials);
        }
        storage.setState({ isDataReady: true });
        const request = requestFor(credentials);
        const currentness = await fetchAccountEncryptionCurrentness(credentials, { request });
        if (signIn === 'plain-created') {
            expect(currentness.mode).toBe('plain');
            await run({ scope: { serverId: account.serverId, accountId }, credentials, request });
            return;
        }
        expect(currentness.mode).toBe('e2ee');
        if (signIn !== 'unenrolled-recovery') {
            expect(currentness).toMatchObject({ signedXWingRecipient: expect.any(Object), accountScopedWriteV2At: expect.any(Number) });
        }
        if (signIn === 'rotated' || signIn === 'rotated-linked-device') {
            expect(currentness.rotatedContentKeyFingerprint).toEqual(expect.any(String));
        }
        await run({ scope: { serverId: account.serverId, accountId }, credentials, request }, recoveryBackup);
    } finally {
        sourceRoot?.fill(0);
        sourceRoot = undefined;
        secret.fill(0);
        await account.dispose();
    }
}

it.each(['common alphabet', 'URL-specific alphabet after replacement'] as const)(
    'renews the same stored recovery sign-in with the %s',
    async input => {
        const originalSecret = new Uint8Array(32).fill(42);
        const replacementSecret = originalSecret.slice();
        replacementSecret[0] = 251;
        const rotated = input === 'URL-specific alphabet after replacement';
        const rotationRandom = vi.spyOn(cryptoRandom, 'getRandomBytes');
        try {
            await withCurrentAccount(async ({ scope }) => {
                const target = { serverUrl: homeUrl, serverId: scope.serverId, serverIdentityId: homeId };
                const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: scope.serverId });
                if (!stored || !isLegacyAuthCredentials(stored)) throw new Error('Expected stored recovery credentials');
                expect(/[-_]/.test(stored.secret)).toBe(rotated);
                expect(Boolean(stored.recoveryLocator && /[-_]/.test(stored.recoveryLocator))).toBe(rotated);
                const authRequests = () => homeRequests.filter(line =>
                    line.startsWith('POST /v1/auth/challenge ') || line.startsWith('POST /v1/auth '));
                const redeemed = ['POST /v1/auth/challenge 200', 'POST /v1/auth 200'];

                homeRequests.length = 0;
                const control = await authGetTokenAtEndpoint({
                    endpointUrl: homeUrl, serverId: scope.serverId, serverIdentityId: homeId,
                    secret: decodeBase64(stored.secret, 'base64url'),
                    ...(stored.recoveryLocator ? { locator: decodeBase64(stored.recoveryLocator, 'base64url') } : {}),
                    expectedAccountId: scope.accountId, requireExistingAccount: true,
                    proofSuite: 'discover',
                });
                expect((await serverAuth.verifyToken(control.token))?.userId === scope.accountId).toBe(true);
                expect(authRequests()).toEqual(redeemed);

                homeRequests.length = 0;
                const renewal = await refreshStoredCredentialsForServer({ ...target, credentials: stored, force: true })
                    .then(credentials => ({ credentials, failure: undefined }), (error: unknown) => ({
                        credentials: null, failure: error instanceof Error ? error.name : 'unknown',
                    }));
                expect({ changed: Boolean(renewal.credentials && renewal.credentials.token !== stored.token),
                    failure: renewal.failure, requests: authRequests() }).toEqual({
                    changed: true, failure: undefined, requests: redeemed,
                });
                const renewed = renewal.credentials;
                if (!renewed) throw new Error('Expected a renewed sign-in');
                const reopened = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: scope.serverId });
                expect(reopened?.token === renewed.token).toBe(true);
                expect(Boolean(reopened && isLegacyAuthCredentials(reopened) && reopened.secret === stored.secret
                    && reopened.recoveryLocator === stored.recoveryLocator)).toBe(true);
                const signInId = parseTokenPayload(stored.token).sid;
                expect(typeof signInId).toBe('string');
                expect(parseTokenPayload(renewed.token).sid === signInId).toBe(true);
                expect((await serverAuth.verifyToken(renewed.token))?.userId === scope.accountId).toBe(true);
            }, rotated ? 'rotated' : 'recovery', rotated ? async () => {
                rotationRandom.mockReturnValueOnce(replacementSecret);
            } : undefined, rotated ? new Uint8Array(32).fill(43) : originalSecret);
        } finally {
            rotationRandom.mockRestore();
            replacementSecret.fill(0);
        }
    },
);

async function writePurposes(scope: Parameters<typeof readConnectedAccountCatalog>[0]) {
    const empty = await readConnectedAccountCatalog(scope, 'purposes');
    if (empty.status !== 'ready' || empty.revision !== 'absent') throw new Error('Expected no purposes row yet');
    expect(await writeConnectedAccountCatalogRecord(scope, { record: empty.record, expectedRevision: 'absent' })).toMatchObject({ status: 'updated' });
    return empty;
}

it.each([false, true])('converts an enrolled Account with a purposes row present: %s', async present => {
    await withCurrentAccount(async ({ scope, credentials, request }) => {
        if (present) {
            await writePurposes(scope);
        }
        for (const key of ['configurations', 'purposes'] as const) {
            const response = await request(`${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/${key}`);
            expect(ConnectedAccountCatalogRowReadResponseV1Schema.parse(await response.json())).toMatchObject({
                status: present && key === 'purposes' ? 'present' : 'absent',
            });
        }
        const migration = convertAccountEncryptionMode({
            credentials, profile: { connectedServicesV2: [], connectedAccountsV4: [], linkedProviders: [] },
            settingsScope: scope, accountEncryptionMode: 'e2ee', toMode: 'plain', admitSettings: async () => {},
            persistCredentials: async next => {
                const written = await TokenStorage.setCredentialsForServerUrlWithRollback(homeUrl, { serverId: scope.serverId }, next);
                if (!written) throw new Error('Could not persist the fixture credentials');
                return { kind: 'completed' };
            },
        });
        await expect(migration).resolves.toEqual({ mode: 'plain' });
        expect(migrations).toEqual([200]);
    });
});

it.each(['converting device', 'second device'] as const)(
    'opens original Account content after encryption is re-enabled on the %s',
    async device => {
        const original = nacl.randomBytes(32);
        await withCurrentAccount(async (fixture, backup) => {
            const { scope } = fixture;
            const kind = 'account_settings';
            const payload = { fixture: 'written before replacing the Recovery Key' };
            const ciphertext = sealAccountScopedBlobCiphertext({
                kind, payload, material: { type: 'legacy', secret: original },
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                randomBytes: nacl.randomBytes,
            });
            await withEncryptionSettings(fixture, async (toggle, alert) => {
                await toggle(false);
                expect(alert).not.toHaveBeenCalled();
                expect(migrations).toEqual([200]);
            });
            const recovery = parseRecoveryKey(backup!);
            if (!recovery.ok || !recovery.locator) throw new Error('Expected a replacement Recovery Key');
            const { bytes, locator } = recovery;
            const target = { serverUrl: homeUrl, serverId: scope.serverId };
            let historyUnavailable = true;
            const restore = (credentials: AuthCredentials, fromStorage?: true, retainFailedColdRestore?: true) => restoreServerAccountForTest({
                serverUrl: homeUrl, serverIdentityId: homeId, accountId: scope.accountId, credentials,
                credentialsFromStorage: fromStorage, retainFailedColdRestore,
                request: async (input, init) => historyUnavailable && new URL(String(input)).pathname === ACCOUNT_RECOVERY_HISTORY_PATH_V1
                    ? Response.json({ error: 'invalid_token' }, { status: 401 })
                    : homeFetch(input, init),
                configureSocket: configureConnectedServerSocketBoundaryWithoutInitialCurrentness,
            });
            const readStored = async () => {
                const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, target);
                if (!stored) throw new Error('Expected a stored sign-in');
                return stored;
            };
            const expectOriginalContent = async () => {
                const stored = await readStored();
                expect(readAccountE2eeCustody(stored)).toBe('active');
                expect(Boolean(isLegacyAuthCredentials(stored) && stored.legacyContentKey)).toBe(true);
                expect(openAccountScopedBlobCiphertext({ kind, ciphertext,
                    material: resolveAccountScopedCryptoMaterialFromCredentials(stored) })?.value).toEqual(payload);
            };
            try {
                const bearer = await authGetTokenAtEndpoint({ endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId,
                    secret: bytes, locator, expectedAccountId: scope.accountId, requireExistingAccount: true });
                // This is the stored sign-in produced by Recovery Key login while the Account is Plain.
                const credentials = withAccountE2eeCustody({ token: bearer.token, secret: encodeBase64(bytes, 'base64url'),
                    recoveryLocator: encodeBase64(locator, 'base64url') }, 'historical');
                let account = await restore(credentials);
                let stored: AuthCredentials;
                try {
                    const initial = await readStored();
                    expect(Boolean(isLegacyAuthCredentials(initial) && !initial.legacyContentKey)).toBe(true);
                    historyUnavailable = false;
                    if (device === 'second device') {
                        const kept = fixture.credentials;
                        if (!isLegacyAuthCredentials(kept)) throw new Error('Expected the retained Recovery Key');
                        const complete = await restore(withAccountE2eeCustody(kept, 'historical'));
                        try {
                            storage.setState({ isDataReady: true });
                            await withEncryptionSettings({ ...fixture, credentials: complete.credentials }, async (toggle, alert) => {
                                await toggle(true);
                                expect(alert).not.toHaveBeenCalled();
                                expect(migrations).toEqual([200, 200]);
                            });
                        } finally { await complete.dispose(); }
                        stored = initial;
                    } else {
                        storage.setState({ isDataReady: true });
                        const request = createServerFetchAtEndpoint({ endpointUrl: homeUrl, serverId: scope.serverId, credentials });
                        await withEncryptionSettings({ scope, credentials, request }, async (toggle, alert) => {
                            await toggle(true);
                            expect(alert).not.toHaveBeenCalled();
                            expect(migrations).toEqual([200, 200]);
                        });
                        await expectOriginalContent();
                        stored = await readStored();
                    }
                } finally { await account.dispose(); }
                // Restore exactly what that device had saved, including after an App reload.
                expect(await TokenStorage.setCredentialsForServerUrl(homeUrl, target, stored)).toBe(true);
                historyUnavailable = device === 'second device';
                account = await restore(await readStored(), true, historyUnavailable ? true : undefined);
                try {
                    if (historyUnavailable) {
                        await vi.waitFor(() => expect(storage.getState().homeAdmission?.verdict)
                            .toMatchObject({ kind: 'failed', retryable: true }), { timeout: 10_000 });
                        expect((await readStored()).token === stored.token).toBe(true);
                        historyUnavailable = false;
                        const { retryActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
                        await retryActiveServerConnection();
                    }
                    await vi.waitFor(expectOriginalContent, { timeout: 10_000 });
                } finally { await account.dispose(); }
            } finally { bytes.fill(0); }
        }, 'rotated', undefined, original);
    },
);

type CurrentAccount = Parameters<Parameters<typeof withCurrentAccount>[0]>[0];

function ReadAccountSecurityForEncryptionReview() {
    useAccountSecurityProjection();
    return null;
}

async function withEncryptionSettings({ scope, credentials }: CurrentAccount,
    run: (toggle: (enable: boolean, options?: Readonly<{ approve?: boolean; inspectReview?: (summary: string | undefined, confirmLabel: unknown) => void | Promise<void>; closeRecovery?: () => void; enterRecovery?: Uint8Array; recoveryLocator?: Uint8Array;
        /** The switch refuses before it asks anything. */ refusesFirst?: true;
        /** Takes the switch's own work and goes on while it runs. */ running?: (work: Promise<void>) => void }>) => Promise<void>,
        alert: MockInstance<typeof Modal.alertAsync>, screen: Awaited<ReturnType<typeof renderSettingsView>>) => Promise<void>, readAccountSecurity = false) {
    storage.getState().applySettingsLocal({ experiments: true, featureToggles: { 'encryption.accountOptOut': true },
        clientEncryptionRequirementV1: 'follow_account', clientEncryptionRequirementLocalV1: 'follow_account' });
    await updateEffectiveHomeViewState(current => ({ ...current, activeTargetKind: 'server', activeTargetId: scope.serverId }), { scope: 'tab' });
    const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
    const alert = vi.spyOn(Modal, 'alertAsync').mockResolvedValue();
    const screen = await renderSettingsView(<AuthProvider initialCredentials={credentials}><ModalProvider>{readAccountSecurity && <ReadAccountSecurityForEncryptionReview />}<AccountEncryptionSettingsSection /></ModalProvider></AuthProvider>);
    try {
        const switchControl = () => screen.findAllByTestId('settings-account-encryption-mode-switch')
            .find(node => typeof node.props.onValueChange === 'function');
        await run(async (enable, options) => {
            await vi.waitFor(() => expect(switchControl()?.props).toMatchObject({ disabled: false, value: !enable }), { timeout: 5000 });
            const approval = holdNativeConfirmation();
            const show = vi.mocked(Modal.show);
            if (options?.enterRecovery) {
                const present = show.getMockImplementation();
                show.mockImplementation(config => {
                    const props = config.props;
                    if (props && typeof props === 'object' && 'onEntered' in props && typeof props.onEntered === 'function') {
                        const entered = props.onEntered;
                        queueMicrotask(() => entered({ secret: options.enterRecovery?.slice(), locator: options.recoveryLocator?.slice() }));
                        return 'recovery-entered';
                    }
                    return present?.(config) ?? 'confirmation';
                });
            }
            if (options?.closeRecovery) {
                const present = show.getMockImplementation();
                show.mockImplementation(config => {
                    if (config.props && typeof config.props === 'object' && 'onEntered' in config.props) {
                        options.closeRecovery?.();
                        const dismiss = config.onHostUnmount;
                        if (dismiss) queueMicrotask(dismiss);
                        return 'recovery-dismissed';
                    }
                    return present?.(config) ?? 'confirmation';
                });
            }
            let action: Promise<void> | undefined;
            await act(async () => { action = switchControl()?.props.onValueChange(enable); });
            try {
                if (!action) throw new Error('The encryption switch did not start a conversion');
                const outcome = await Promise.race([
                    action.then(() => 'settled'),
                    vi.waitFor(() => {
                        expect(approval.presented).toContain('review');
                        return 'reviewed';
                    }, { timeout: 15000 }),
                ]);
                expect(outcome, JSON.stringify({ migrations })).toBe(options?.refusesFirst ? 'settled' : 'reviewed');
                const review = show.mock.calls.filter(([config]) => config.chrome?.testID === 'actions.confirmation-review.modal').at(-1);
                const chrome = review?.[0].chrome;
                const subtitle = chrome?.kind === 'card' ? chrome.subtitle : undefined;
                if (options?.inspectReview) {
                    if (subtitle !== undefined && typeof subtitle !== 'string') throw new Error('Expected a text review subtitle');
                    await options.inspectReview(subtitle, (review?.[0].props as { confirmLabel?: unknown } | undefined)?.confirmLabel);
                }
            } finally {
                await act(async () => { approval.settle(options?.approve ?? true); if (options?.running && action) options.running(action); else await action; });
            }
            expect(approval.presented).toEqual(options?.refusesFirst ? [] : ['review']);
            // A refused switch asked nothing. Take its unused answer, or it would answer the next review.
            if (options?.refusesFirst) await Modal.confirm('');
        }, alert, screen);
    } finally {
        await screen.unmount();
        await disconnectActiveServerConnection();
        confirm.mockRestore();
        alert.mockRestore();
    }
}

it.each(['last company sign-in', 'another sign-in remains', 'unreadable', 'pending'] as const)(
    'reviews turning encryption off with %s', async accountSecurity => {
        await withCurrentAccount(async fixture => {
            let securityReadCompleted = false;
            let securityReadStarted = false;
            let release = () => {};
            const pending = new Promise<void>(resolve => { release = resolve; });
            setRuntimeFetch(async (input, init) => {
                if (new URL(String(input)).pathname !== '/v1/account/security' || securityReadStarted) return homeFetch(input, init);
                securityReadStarted = true;
                if (accountSecurity === 'pending') await pending;
                if (accountSecurity === 'unreadable' || accountSecurity === 'pending') {
                    securityReadCompleted = true;
                    return new Response(null, { status: 503 });
                }
                const response = await homeFetch(input, init);
                const body = await response.json() as object;
                securityReadCompleted = true;
                return Response.json({
                    ...body,
                    ...(accountSecurity === 'last company sign-in' ? { encryptionOffSignInWarning: 'Company sign-in' } : {}),
                }, { status: response.status });
            });
            try {
                await withEncryptionSettings(fixture, async toggle => {
                    await vi.waitFor(() => expect(securityReadStarted).toBe(true));
                    if (accountSecurity !== 'pending') await vi.waitFor(() => expect(securityReadCompleted).toBe(true));
                    await toggle(false, { inspectReview: summary => {
                        if (accountSecurity === 'last company sign-in') {
                            expect(summary).toContain('settingsAccount.encryptionOffSignInWarning(provider=Company sign-in)');
                        } else {
                            expect(summary).not.toContain('settingsAccount.encryptionOffSignInWarning');
                        }
                    } });
                    expect(migrations).toEqual([200]);
                }, true);
            } finally {
                release();
                setRuntimeFetch(homeFetch);
            }
        });
    },
);

const alternateHomeUrl = 'https://encryption-settings-alternate.test';

it.each(['same Home', 'another Home'] as const)('handles a Recovery Key replacement challenge at another address from the %s', async issuer => {
    await withCurrentAccount(async ({ scope, credentials, request }, recoveryBackup) => {
        if (!recoveryBackup) throw new Error('Expected the signed-in Recovery Key');
        database.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: alternateHomeUrl });
        try {
            const operations: string[] = [];
            const candidate = await prepareAccountRecoveryKeyRotation({
                async request(path, init, options) {
                    const response = await request(path, init, options);
                    if (path !== ACCOUNT_RECOVERY_ROTATION_PATH_V1) return response;
                    const { operation } = JSON.parse(String(init?.body)) as { operation: string };
                    operations.push(operation);
                    if (operation !== 'challenge' || !response.ok) return response;
                    const issued = AccountRecoveryRotationResponseV1Schema.parse(await response.json());
                    if (issued.status !== 'challenge') throw new Error('Expected a replacement challenge');
                    expect(issued.challenge.audience).toEqual({ origin: alternateHomeUrl, serverIdentityId: homeId });
                    const audience = issuer === 'same Home' ? issued.challenge.audience
                        : { ...issued.challenge.audience, serverIdentityId: 'srv_other_encryption_home' };
                    return Response.json({ ...issued, challenge: { ...issued.challenge, audience } });
                },
                accountId: scope.accountId, homeId, homeOrigin: homeUrl, currentBackup: recoveryBackup, password: null,
            });
            if (issuer === 'same Home') {
                await expect(candidate.commit()).resolves.toBe(true);
                expect(operations).toEqual(['read', 'challenge', 'commit']);
                expect(await serverAuth.verifyToken(credentials.token)).toBeNull();
            } else {
                await expect(candidate.commit()).rejects.toMatchObject({ code: 'home-identity-mismatch' });
                expect(operations).toEqual(['read', 'challenge']);
                expect((await serverAuth.verifyToken(credentials.token))?.userId).toBe(scope.accountId);
            }
        } finally {
            database.resetEnv();
        }
    }, 'rotated');
});

it.each(['same Home', 'another Home'] as const)('handles an encryption-on challenge at another address from the %s', async issuer => {
    await withCurrentAccount(async fixture => {
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            await toggle(false);
            expect(migrations).toEqual([200]);
            database.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: alternateHomeUrl });
            let challenges = 0;
            setRuntimeFetch(async (input, init) => {
                const response = await homeFetch(input, init);
                const path = new URL(String(input)).pathname;
                if (path !== '/v1/auth/challenge' || init?.method !== 'POST' || !response.ok) return response;
                const issued = KeyChallengeV2IssueResponseSchema.parse(await response.json());
                expect(issued.audience).toEqual({ origin: alternateHomeUrl, serverIdentityId: homeId });
                challenges += 1;
                const audience = issuer === 'same Home' ? issued.audience
                    : { ...issued.audience, serverIdentityId: 'srv_other_encryption_home' };
                return Response.json({ ...issued, audience });
            });
            try {
                await toggle(true, { closeRecovery() {} });
                expect(challenges).toBe(1);
                const stored = await db.account.findUniqueOrThrow({
                    where: { id: fixture.scope.accountId }, select: { encryptionMode: true },
                });
                if (issuer === 'same Home') {
                    expect(migrations).toEqual([200, 200]);
                    expect(stored.encryptionMode).toBe('e2ee');
                    expect(alert).not.toHaveBeenCalled();
                } else {
                    expect(migrations).toEqual([200]);
                    expect(stored.encryptionMode).toBe('plain');
                    expect(alert).toHaveBeenCalledOnce();
                }
            } finally {
                setRuntimeFetch(homeFetch);
                database.resetEnv();
            }
        });
    }, 'rotated');
});

it.each([
    ['a busy Home', 503, { error: 'key_challenge_v2_unavailable' }],
    ['an older Home', 400, { error: 'Bad Request' }],
] as const)('names why %s gave no challenge and turns encryption on at the next try', async (home, status, body) => {
    await withCurrentAccount(async fixture => {
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            await toggle(false);
            setRuntimeFetch(async (input, init) => new URL(String(input)).pathname === '/v1/auth/challenge' && init?.method === 'POST'
                ? Response.json(body, { status }) : await homeFetch(input, init));
            try {
                await toggle(true, { closeRecovery() {} });
            } finally {
                setRuntimeFetch(homeFetch);
            }
            expect(alert).toHaveBeenCalledOnce();
            const message = alert.mock.calls[0]?.[1];
            if (home === 'a busy Home') expect(message).toBe(t('errors.serverError'));
            else expect(message).not.toBe(t('errors.serverError'));
            expect(migrations).toEqual([200]);
            await toggle(true, { closeRecovery() {} });
            expect(migrations).toEqual([200, 200]);
            expect(alert).toHaveBeenCalledOnce();
        });
    }, 'rotated');
});

it('explains an unreachable Home when turning encryption off cannot read Account currentness', async () => {
    await withCurrentAccount(async fixture => {
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            setRuntimeFetch(async (input, init) => {
                if (new URL(String(input)).pathname === '/v1/account/encryption/currentness') {
                    throw new TypeError('Failed to fetch');
                }
                return homeFetch(input, init);
            });
            try {
                await toggle(false, { refusesFirst: true });
            } finally {
                setRuntimeFetch(homeFetch);
            }
            expect(alert).toHaveBeenCalledWith(t('common.error'), t('settingsPlugins.targetSelection.unreachableThisHome'));
            expect(migrations).toEqual([]);
            await expect(fetchAccountEncryptionCurrentness(fixture.credentials, { request: fixture.request }))
                .resolves.toMatchObject({ mode: 'e2ee' });
        });
    });
});

it.each([
    ['Task inventory', 'todos', 403, 'present_user_required', 'askSomebody.needsPerson.action'],
    ['Discussion inventory', 'discussions', 403, 'present_user_required', 'askSomebody.needsPerson.action'],
    ['managed Preset inventory', 'managed-machine-presets', 403, 'present_user_required', 'askSomebody.needsPerson.action'],
    ['Review Comment inventory', 'review-comments', 500, 'internal', 'settingsAccount.encryptionUpdateFailed'],
    ['plugin storage inventory', 'plugin-records', 403, 'present_user_required', 'askSomebody.needsPerson.action'],
] as const)('shows the Home refusal for %s when turning encryption off', async (_label, inventory, status, code, messageKey) => {
    await withCurrentAccount(async fixture => {
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            const path = `/v1/account/encryption/migrate/${inventory}/inventory`;
            const requestId = `conversion-${inventory}`;
            setRuntimeFetch(async (input, init) => {
                if (new URL(String(input)).pathname !== path) return homeFetch(input, init);
                return Response.json({ error: code }, { status, headers: { 'x-request-id': requestId } });
            });
            try {
                await toggle(false);
            } finally {
                setRuntimeFetch(homeFetch);
            }
            expect(alert).toHaveBeenCalledWith(t('common.error'),
                `${t(messageKey)}\n\n${t('browserDiagnostics.host.devtools.fields.requestId')}: ${requestId}`);
            expect(migrations).toEqual([]);
            await expect(fetchAccountEncryptionCurrentness(fixture.credentials, { request: fixture.request }))
                .resolves.toMatchObject({ mode: 'e2ee' });
        });
    });
});

it('shows the Project census refusal and request ID without writing the conversion', async () => {
    await withCurrentAccount(async fixture => {
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            const requestId = 'conversion-project-census';
            setRuntimeFetch(async (input, init) => {
                if (new URL(String(input)).pathname !== `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return homeFetch(input, init);
                return Response.json({ error: 'invalid-params' }, { status: 400, headers: { 'x-request-id': requestId } });
            });
            try {
                await toggle(false);
            } finally {
                setRuntimeFetch(homeFetch);
            }
            expect(alert).toHaveBeenCalledWith(t('common.error'),
                `Project Account row census refused (invalid-params)\n\n${t('browserDiagnostics.host.devtools.fields.requestId')}: ${requestId}`);
            expect(migrations).toEqual([]);
            await expect(fetchAccountEncryptionCurrentness(fixture.credentials, { request: fixture.request }))
                .resolves.toMatchObject({ mode: 'e2ee' });
        });
    });
});

it('turns encryption off from Settings while a Session receives an Agent message', async () => {
    await withCurrentAccount(async fixture => {
        const { scope, credentials, request } = fixture;
        const session = await db.session.create({
            data: { accountId: scope.accountId, tag: randomUUID(), encryptionMode: 'plain',
                metadataLayoutVersion: 0, metadata: '{}' },
        });
        const readCursor = async () => (await db.account.findUniqueOrThrow({
            where: { id: scope.accountId }, select: { seq: true },
        })).seq;
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            const localId = 'agent-result-during-switch';
            setRuntimeFetch(async (input, init) => {
                if (new URL(String(input)).pathname !== '/v1/account/encryption/migrate' || init?.method !== 'POST') {
                    return homeFetch(input, init);
                }
                const { expectedAccountVersion } = JSON.parse(String(init.body));
                const beforeMessage = await readCursor();
                expect(beforeMessage).toBeGreaterThanOrEqual(expectedAccountVersion);
                expect(await createSessionMessage({
                    actorUserId: scope.accountId, sessionId: session.id, localId, inputAdmission: 'transcriptOnly',
                    content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Still working' } } },
                })).toMatchObject({ ok: true, didWrite: true });
                expect(await readCursor()).toBeGreaterThan(beforeMessage);
                return homeFetch(input, init);
            });
            try {
                await toggle(false);
            } finally {
                setRuntimeFetch(homeFetch);
            }
            expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200]);
            const downgraded = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: scope.serverId });
            if (!downgraded) throw new Error('Conversion did not retain the device credential');
            expect(downgraded.token).toBe(credentials.token);
            await expect(fetchAccountEncryptionCurrentness(downgraded, { request })).resolves.toMatchObject({ mode: 'plain' });
            await expect(db.sessionMessage.findFirst({ where: { sessionId: session.id, localId } })).resolves.not.toBeNull();
        });
    });
});

it('turns encryption off from Settings for an enrolled Account with purposes', async () => {
    await withCurrentAccount(async fixture => {
        const { scope, request, credentials } = fixture;
        expect(await readConnectedAccountCatalog(scope, 'purposes')).toMatchObject({ status: 'ready' });
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            const catalogPaths = new Set([
                AUTHORING_MEMORY_ROUTE_V1,
                `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`,
                WORKSPACE_EXECUTION_CONFIG_ROUTE_V1,
            ]);
            const observedPaths = new Set<string>();
            let inFlight = 0;
            let peakInFlight = 0;
            setRuntimeFetch(async (input, init) => {
                const path = new URL(String(input)).pathname;
                if (!catalogPaths.has(path)) return homeFetch(input, init);
                observedPaths.add(path);
                inFlight += 1;
                peakInFlight = Math.max(peakInFlight, inFlight);
                try {
                    return await homeFetch(input, init);
                } finally {
                    inFlight -= 1;
                }
            });
            try {
                await toggle(false);
            } finally {
                setRuntimeFetch(homeFetch);
            }
            expect(migrations, JSON.stringify({ alerts: alert.mock.calls, requests: homeRequests.slice(-30) })).toEqual([200]);
            const downgraded = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: scope.serverId });
            if (!downgraded) throw new Error('Conversion did not retain the device credential');
            expect(downgraded.token).toBe(credentials.token);
            await expect(fetchAccountEncryptionCurrentness(downgraded, { request })).resolves.toMatchObject({ mode: 'plain' });
            expect(observedPaths).toEqual(catalogPaths);
            expect(peakInFlight, 'the independent migration reads overlap at the Home transport').toBe(catalogPaths.size);
        });
    });
});

it.each([
    { status: 403, body: { error: 'present_user_required' }, message: 'askSomebody.needsPerson.action' },
    { status: 500, body: { error: 'internal' }, message: 'settingsAccount.encryptionUpdateFailed' },
    { status: 400, body: { error: 'invalid-params', reason: 'migration_inventory_changed' }, message: 'settingsAccount.encryptionInventoryChanged' },
    { status: 400, body: { error: 'migration_too_large' }, message: 'settingsAccount.encryptionRequestTooLarge' },
    { status: 400, body: { error: 'invalid-params', reason: 'broker_operation_unavailable' },
        title: 'settingsAccount.encryptionStaysOnTitle', message: 'settingsAccount.encryptionCloudItemsBlock' },
] as const)('shows the Settings history inventory refusal ($status, $message) without switching Account mode', async ({ status, body, message, ...row }) => {
    await withCurrentAccount(async fixture => {
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            const inventoryReads = vi.fn();
            setRuntimeFetch(async (input, init) => {
                if (new URL(String(input)).pathname !== '/v1/account/encryption/migrate/settings-history/inventory') {
                    return homeFetch(input, init);
                }
                inventoryReads();
                return Response.json(body, { status });
            });
            try {
                await toggle(false);
            } finally {
                setRuntimeFetch(homeFetch);
            }
            expect(inventoryReads).toHaveBeenCalledOnce();
            expect(alert).toHaveBeenCalledWith('title' in row ? row.title : 'common.error', message);
            expect(migrations).toEqual([]);
            await expect(fetchAccountEncryptionCurrentness(fixture.credentials, { request: fixture.request }))
                .resolves.toMatchObject({ mode: 'e2ee' });
        });
    });
});

type PublishedAuth = NonNullable<ReturnType<typeof getCurrentAuth>>;

/** Renews the stored credential through the Home, then converts while the published Auth lags behind it. */
async function convertWithRenewedStoreAndLaggingAuth(afterCommit: (published: Readonly<{
    previous: PublishedAuth;
    renewed: AuthCredentials;
}>) => void | Promise<void>, prepare?: (scope: CurrentAccount['scope']) => Promise<void>, followsStatement?: true) {
    let observed: Readonly<{ alerts: unknown[]; renewed: boolean; custody: string; committedWithRenewedBearer: boolean }> | undefined;
    await withCurrentAccount(async fixture => {
        const { scope } = fixture;
        await prepare?.(scope);
        const refreshTarget = { serverUrl: homeUrl, serverId: scope.serverId, serverIdentityId: homeId };
        const requestRefresh = (path: string, init: RequestInit) => homeFetch(new URL(path, homeUrl), init);
        // A linked device claims its refresh credential once, then renews through the real Home and token store.
        const credentials = await refreshStoredCredentialsForServer({
            ...refreshTarget, credentials: fixture.credentials, bootstrap: true, request: requestRefresh,
        });
        if (!credentials?.refreshCredential) throw new Error('Expected the Home to bootstrap a refresh credential');
        expect(homeRequests).toContain(`POST ${ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1} 200`);
        await withEncryptionSettings({ ...fixture, credentials }, async (toggle, alert) => {
            const previous = getCurrentAuth();
            if (!previous?.credentials) throw new Error('Expected the mounted Account credential');
            expect(previous.credentials.token === credentials.token).toBe(true);
            const renewed = await refreshStoredCredentialsForServer({
                ...refreshTarget, credentials, force: true, request: requestRefresh,
            });
            if (!renewed) throw new Error('Expected the Home to renew the stored credential');
            expect(homeRequests).toContain(`POST ${ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1} 200`);
            expect(renewed.token === credentials.token).toBe(false);
            expect(resolveAuthCredentialsScopeKey(renewed) === resolveAuthCredentialsScopeKey(credentials)).toBe(true);
            let committedWithRenewedBearer = false;
            setRuntimeFetch(async (input, init) => {
                const response = await homeFetch(input, init);
                if (init?.method === 'POST' && new URL(String(input)).pathname === '/v1/account/encryption/migrate' && response.ok) {
                    committedWithRenewedBearer = new Headers(init.headers).get('authorization') === `Bearer ${renewed.token}`;
                    await afterCommit({ previous, renewed });
                }
                return response;
            });
            try {
                await toggle(false);
                expect(migrations, JSON.stringify({ alerts: alert.mock.calls, requests: homeRequests.slice(-30) })).toEqual([200]);
                const readStored = () => TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: scope.serverId });
                // Following the statement runs beside the conversion.
                if (followsStatement) await vi.waitFor(async () => {
                    const followed = await readStored();
                    expect(followed && readAccountE2eeCustody(followed)).toBe('historical');
                }, { timeout: 10_000 });
                const stored = await readStored();
                if (!stored) throw new Error('Expected the device to retain the credential');
                observed = { alerts: alert.mock.calls, renewed: stored.token === renewed.token,
                    custody: readAccountE2eeCustody(stored), committedWithRenewedBearer };
            } finally {
                setRuntimeFetch(homeFetch);
            }
        });
    }, 'linked-device');
    if (!observed) throw new Error('Expected the conversion to settle');
    return observed;
}

function withTokenClaims(token: string, claims: Record<string, unknown>): string {
    const [header, payload, signature] = token.split('.');
    if (!header || !payload || !signature) throw new Error('Expected a signed Home bearer');
    const current = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
    return [header, Buffer.from(JSON.stringify({ ...current, ...claims })).toString('base64url'), signature].join('.');
}

it('retains the renewed credential as historical after conversion while Auth publication catches up', async () => {
    const observed = await convertWithRenewedStoreAndLaggingAuth(({ previous }) => {
        // The Account capture can see the renewed store before the Auth effect publishes it.
        setCurrentAuth(previous);
    });
    // The committed conversion is reported as completed, not as a failure.
    expect(observed).toEqual({ alerts: [], renewed: true, custody: 'historical', committedWithRenewedBearer: true });
});

it.each(['Account', 'sign-in', 'encryption material'] as const)(
    'reports it when the published Auth holds a different %s after the conversion commits, and the stored keys follow their own Account',
    async change => {
        let otherAccountToken: string | undefined;
        const info = vi.spyOn(console, 'info');
        onTestFinished(() => { info.mockRestore(); });
        const observed = await convertWithRenewedStoreAndLaggingAuth(({ previous, renewed }) => {
            const credentials: AuthCredentials = change === 'Account'
                ? { ...renewed, token: otherAccountToken! }
                : change === 'sign-in'
                    ? { ...renewed, token: withTokenClaims(renewed.token, { sid: `${randomUUID()}` }) }
                    : { ...renewed, encryption: deriveRecoveryContentKey(nacl.randomBytes(32)) };
            expect(resolveAuthCredentialsScopeKey(credentials) === resolveAuthCredentialsScopeKey(renewed)).toBe(false);
            setCurrentAuth({ ...previous, credentials });
        }, async () => {
            if (change !== 'Account') return;
            const other = await authGetTokenAtEndpoint({ endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId,
                secret: nacl.randomBytes(32) });
            otherAccountToken = other.token;
        }, true);
        // The other sign-in saves nothing here. The Account's own signed statement does.
        expect(observed).toEqual({ alerts: [], renewed: true, custody: 'historical', committedWithRenewedBearer: true });
        expect(info).toHaveBeenCalledWith(
            '[accountEncryption] local step after a committed change',
            new Error('Account credential owner changed'),
        );
    },
);

it('does not install custody after the conversion commits once this Home is no longer the applied runtime', async () => {
    const observed = await convertWithRenewedStoreAndLaggingAuth(async ({ previous }) => {
        setCurrentAuth(previous);
        await disconnectActiveServerConnection();
    });
    expect({ renewed: observed.renewed, custody: observed.custody }).toEqual({ renewed: true, custody: 'active' });
});

it('reports readers awaiting encryption setup after Settings commits an encrypted conversion', async () => {
    await withCurrentAccount(async fixture => {
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            await toggle(false);
            expect(migrations).toEqual([200]);
            expect(alert).not.toHaveBeenCalled();
            const ready = await createRotatedE2eeAccount();
            const pending = await db.account.create({ data: {
                ...createSignedAccountContentBinding(), encryptionMode: 'e2ee',
            } });
            const { accountId } = fixture.scope;
            const discussion = await db.discussion.create({ data: {
                ownerAccountId: accountId, createdByAccountId: accountId,
                creationLocalId: randomUUID(), creationEqualityEvidenceV1: { kind: 'plainDigest', digest: 'A'.repeat(43) },
                encryptionMode: 'plain', dataEncryptionKey: Buffer.from(decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
                titleContent: { t: 'plain', v: { v: 1, title: 'Mixed enrollment' } },
                lastMessageAt: new Date(),
                grants: { create: [ready.accountId, pending.id].map(reader => ({
                    principalKind: 'account', accountId: reader, accessLevel: 'view', createdByAccountId: accountId,
                })) },
            } });
            alert.mockClear();
            await toggle(true);
            expect(migrations, JSON.stringify({ alerts: alert.mock.calls, requests: homeRequests.slice(-30) })).toEqual([200, 200]);
            expect(await db.discussion.findUnique({ where: { id: discussion.id }, select: { encryptionMode: true } }))
                .toEqual({ encryptionMode: 'e2ee' });
            const readerEnvelopes = await db.discussionKeyEnvelope.findMany({
                where: { discussionId: discussion.id, recipientAccountId: { in: [ready.accountId, pending.id] } },
                select: { recipientAccountId: true },
            });
            expect(readerEnvelopes).toEqual([{ recipientAccountId: ready.accountId }]);
            expect(alert).toHaveBeenCalledTimes(1);
            expect(alert.mock.calls.flat().join(' ')).toMatch(/encryptionSetupRequired|encryption setup/i);
        });
    });
});

const settingsSecret = { _isSecretValue: true as const, value: 'original-settings-secret' };
const withFixtureSettingsSecret = (raw: Readonly<Record<string, unknown>>) => ({
    ...raw, secrets: [{ id: 'fixture-secret', name: 'Fixture secret', kind: 'apiKey',
        encryptedValue: settingsSecret, createdAt: 1, updatedAt: 1 }],
});
/** A mode change opens the Account anew, and that opening moves the older secret into its own row. */
async function expectMovedSecret(scope: CurrentAccount['scope']) {
    const source = { kind: 'personal-saved-secret' as const, secretId: 'fixture-secret' };
    const ref = formatSharedSavedSecretRefV1(deriveSavedSecretImportResourceIdV1({ accountId: scope.accountId, source }));
    await vi.waitFor(async () => {
        const context = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
        try { expect(await readSavedSecretReferenceInContext(context, ref)).toMatchObject({ ok: true, value: settingsSecret.value }); }
        finally { context.dispose(); }
    }, { timeout: 10_000 });
}

async function writeMigrationFixtures({ scope, request }: CurrentAccount) {
    const { serverId, accountId } = scope;
    const acp = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{ id: 'review', name: 'review', title: 'Review',
        launch: { kind: 'command' as const, command: 'review', args: [] }, createdAt: 1, updatedAt: 1 }] });
    const mcp = McpServerCatalogV1Schema.parse({ v: 1, servers: [{ id: 'server', name: 'lookup', transport: 'stdio' as const,
        stdio: { command: 'echo', args: [] }, env: {}, createdAt: 1, updatedAt: 1 }], bindings: [] });
    const provider = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [{ v: 1 as const, id: 'pc_named',
        source: { kind: 'contribution' as const, contributionKey: 'happier.provider.deepseek/deepseek' }, role: 'named' as const,
        displayName: 'Named connection', displayNameMode: 'custom' as const, revision: 1, createdAt: 1, updatedAt: 1 }] });
    const notifications = NotificationChannelCatalogRecordV1Schema.parse({ v: 1, channels: [{ v: 1, id: 'alerts', kind: 'webhook', enabled: true,
        topics: { ready: true, permissionRequest: false, userActionRequest: false, connectedServiceAccountSwitch: false,
            connectedServiceQuotaBlocked: false, connectedServiceQuotaRecovered: false, connectedServiceUsage: false, machines: false },
        readyIncludeMessageText: false, requestIncludeMessageText: false, url: 'https://hooks.example.test', signingSecretRef: null }] });
    const ruleDefinition = { v: 1 as const, enabled: true, filter: normalizeSessionListFilterV1({ scope: 'all_accessible' }) };
    const policy = { preset: 'important' as const };

    const latestSettingsVersion = async (): Promise<number> => {
        const response = await request('/v2/account/settings');
        expect(response.status).toBe(200);
        const { version } = await response.json();
        expect(typeof version).toBe('number');
        return version;
    };
    expect(await writeAcpCatalogRecord(scope, { record: acp, expectedRevision: 'absent', sourceSettingsVersion: await latestSettingsVersion() })).toMatchObject({ status: 'updated' });
    expect(await writeMcpServerCatalog(scope, { catalog: mcp, expectedRevision: 'absent', sourceSettingsVersion: await latestSettingsVersion() })).toMatchObject({ status: 'updated' });
    expect(await writeProviderCatalog(scope, { catalog: provider, expectedRevision: 'absent', sourceSettingsVersion: await latestSettingsVersion() })).toMatchObject({ status: 'updated' });
    const purposes = await writePurposes(scope);
    const context = await captureLazyActionAccountContext(serverId, undefined, undefined, scope);
    try {
        expect(await writeNotificationChannelCatalogInContext(context, { record: notifications, expectedRevision: 'absent', sourceSettingsVersion: await latestSettingsVersion() }))
            .toMatchObject({ status: 'updated' });
        await context.mutateRawSettings(withFixtureSettingsSecret);
    } finally { context.dispose(); }
    expect(await executeSessionFollowAction({ actionId: 'follow.set', serverId, expectedAccountId: accountId,
        input: { receiver: { kind: 'account' }, source: { kind: 'rule', ruleId: 'fixture-rule' },
            ruleDefinition, policy, expectedVersion: -1 } })).toMatchObject({ kind: 'ok' });

    const readFollowContent = async () => {
        const response = await request(SESSION_FOLLOW_RULES_ROUTE_V1);
        expect(response.status).toBe(200);
        return ListSessionFollowRulesResponseV1Schema.parse(await response.json()).rules.find(rule => rule.ruleId === 'fixture-rule')?.content;
    };
    const catalogs = [
        [ACP_CATALOG_ROWS_ROUTE_V1, acp, ACP_CATALOG_ACCOUNT_CIPHER_KIND_V1],
        [MCP_SERVER_CATALOG_ROWS_ROUTE_V1, mcp, MCP_SERVER_CATALOG_ACCOUNT_CIPHER_KIND_V1],
        [PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, provider, PROVIDER_CONNECTIONS_ACCOUNT_CIPHER_KIND_V1],
        [`${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`, purposes.record, CONNECTED_PURPOSE_ACCOUNT_CIPHER_KIND_V1],
        [NOTIFICATION_CHANNELS_ROUTE_V1, notifications, NOTIFICATION_CHANNELS_CIPHER_KIND_V1],
    ] as const;
    const readContent = async (path: string) => {
        const response = await request(path);
        expect(response.status).toBe(200);
        const row = await response.json();
        expect(row.status).toBe('present');
        return row.content;
    };
    const expectEncrypted = async (secret: 'in Settings' | 'moved') => {
        const credentials = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId });
        if (!credentials) throw new Error('Expected the mounted Account credential');
        const context = await captureLazyActionAccountContext(serverId, undefined, undefined, scope);
        try {
            const { encryption } = await context.resolveAccountEncryption();
            const admitted = await resolveAccountScopedStorageContext(credentials, { request, encryption, serverId, usage: 'fresh-authority' });
            if (admitted.mode !== 'e2ee' || !admitted.material.contentRoot) throw new Error('Expected the Account content root');
            const { material } = admitted;
            sourceRoot?.fill(0);
            sourceRoot = material.contentRoot?.slice();
            const open = (content: unknown, kind: Parameters<typeof openAccountScopedBlobCiphertext>[0]['kind']) => {
                const parsed = content as { t?: string; c?: string };
                expect(parsed.t).toBe('encrypted');
                expect(parsed.c?.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)).toBe(true);
                if (!parsed.c) throw new Error('Expected ciphertext');
                return openAccountScopedBlobCiphertext({ kind, ciphertext: parsed.c, material })?.value;
            };
            for (const [path, value, kind] of catalogs) expect(open(await readContent(path), kind), path).toEqual(value);
            expect(open(await readFollowContent(), SESSION_FOLLOW_RULE_CIPHER_KIND_V1)).toEqual({
                ruleId: 'fixture-rule', receiver: { kind: 'account' }, definition: { ...ruleDefinition, policy },
            });
            const response = await request('/v2/account/settings');
            const raw = open((await response.json()).content, 'account_settings') as { secrets: { encryptedValue: unknown }[] };
            if (secret === 'moved') return await expectMovedSecret(scope);
            const secretSlot = SecretStringV1Schema.parse(raw.secrets[0]?.encryptedValue);
            expect(secretSlot.encryptedValue?.t).toBe('enc-v2');
            expect(decryptSecretValueForAccount(secretSlot, material) === settingsSecret.value).toBe(true);
        } finally { context.dispose(); }
    };
    const expectPlain = async () => {
        for (const [path, value] of catalogs) expect(await readContent(path), path).toEqual({ t: 'plain', v: value });
        expect(await readFollowContent()).toEqual({ t: 'plain', v: { ...ruleDefinition, policy } });
        const response = await request('/v2/account/settings');
        expect(await response.json()).toMatchObject({ content: { t: 'plain' } });
        await expectMovedSecret(scope);
    };
    return { expectEncrypted, expectPlain };
}

it('turns encryption off and on again on this device while a new Session draft is synced', async () => {
    await withCurrentAccount(async fixture => {
        const { scope } = fixture;
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            const address = { kind: 'newSession', draftId: randomUUID() } as const;
            const write = async (text: string) => {
                writeNewSessionDraft({ scope, draftId: address.draftId, patch: { text }, materializationIntent: 'userEdit' });
                await flushSessionDraft({ scope, address });
            };
            const stored = async () => (await db.userKVStore.findMany({ where: { accountId: scope.accountId, key: { contains: address.draftId } } }))
                .map(row => ({ revision: row.version, form: JSON.parse(Buffer.from(row.value ?? []).toString('utf8')).t }));
            const custody = async () => {
                const credentials = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: scope.serverId });
                return credentials && readAccountE2eeCustody(credentials);
            };
            sync.reconfigureSessionDraftRepositoryForAccountMode(fixture.credentials, 'e2ee');
            await ensureSessionDraftRepositoryHydrated(scope);
            await write('Look at the build');
            expect(await stored()).toEqual([{ revision: 0, form: 'encrypted' }]);

            await toggle(false);
            expect({ alerts: alert.mock.calls, migrations, custody: await custody(), stored: await stored() })
                .toEqual({ alerts: [], migrations: [200], custody: 'historical', stored: [{ revision: 1, form: 'plain' }] });
            await write('Look at the build and the tests');
            await vi.waitFor(async () => expect(await stored()).toEqual([{ revision: 2, form: 'plain' }]), { timeout: 10_000 });

            await toggle(true);
            expect({ alerts: alert.mock.calls, migrations, custody: await custody(), stored: await stored() })
                .toEqual({ alerts: [], migrations: [200, 200], custody: 'active', stored: [{ revision: 3, form: 'encrypted' }] });
            expect(getSessionDraftSnapshot(scope, address)?.document).toMatchObject({ composer: { text: { value: 'Look at the build and the tests' } } });

            // Straight off again: the conversion itself reads which revision the Home now has.
            await toggle(false);
            expect({ alerts: alert.mock.calls, migrations, custody: await custody(), stored: await stored() })
                .toEqual({ alerts: [], migrations: [200, 200, 200], custody: 'historical', stored: [{ revision: 4, form: 'plain' }] });
        });
    });
});

it.each(['1', '0'])('round trips every Account-owned draft with draft sync set to %s', async draftSync => {
    const featureKey = 'HAPPIER_FEATURE_SESSIONS_DRAFTS__ENABLED';
    const previous = process.env[featureKey];
    const runKey = new Uint8Array(32);
    process.env[featureKey] = draftSync;
    try {
        await withCurrentAccount(async fixture => {
            const { scope } = fixture;
            const newSession = { kind: 'newSession', draftId: randomUUID() } as const;
            const projectOpen = { kind: 'projectOpen', draftId: randomUUID() } as const;
            const discussion = { kind: 'discussion', discussionId: randomUUID() } as const;
            const session = await createLayoutOneSession(fixture, 'session-with-unsent-run-draft', key => runKey.set(key));
            const run = { kind: 'run', sessionId: session.id, runId: randomUUID() } as const;
            const runEncryption = new SessionEncryption(session.id, new AES256Encryption(runKey), new EncryptionCache());
            const newDiscussion = { kind: 'newDiscussion', draftId: randomUUID() } as const;
            const draftCipher = (credentials: AuthCredentials, request: CurrentAccount['request']) => createSessionDraftCipher({
                accountStorage: usage => resolveAccountScopedStorageContext(credentials, { request, serverId: scope.serverId, usage }),
                getSessionContext: sessionId => sessionId === session.id ? { mode: 'e2ee', encryption: runEncryption } : null,
                randomBytes: nacl.randomBytes,
            });
            const source = draftCipher(fixture.credentials, fixture.request);
            const memory = new Map<string, string>();
            const authoring = createSessionDraftRepository({
                storage: {
                    getString: key => memory.get(key),
                    getAllKeys: () => [...memory.keys()],
                    set: (key, value) => memory.set(key, value),
                    delete: key => memory.delete(key),
                },
                cipher: source,
                syncEnabled: false,
            });
            authoring.writeNewSessionDraft({ scope, draftId: newSession.draftId, patch: { text: 'An unsent Session message' }, materializationIntent: 'userEdit' });
            authoring.writeProjectOpenDraft({ scope, draftId: projectOpen.draftId, patch: {
                selection: { serverId: scope.serverId, editing: { branch: 'a-draft-branch' } },
            } });
            authoring.writeDiscussionSessionDraft({ scope, address: discussion, patch: { text: 'An unsent Discussion reply' } });
            authoring.writeDiscussionSessionDraft({ scope, address: newDiscussion, patch: { text: 'An unsent Document comment' } });

            authoring.writeExistingSessionDraft({ scope, sessionId: session.id, runId: run.runId, patch: {
                text: 'An unsent Run message',
                routing: { recipient: { mode: 'manual', recipient: { kind: 'execution_run', runId: run.runId } } },
            } });

            const drafts: Pick<NonNullable<ReturnType<typeof authoring.getSessionDraftSnapshot>>, 'address' | 'document'>[] = [];
            for (const address of [newSession, projectOpen, discussion, newDiscussion, run]) {
                const document = authoring.getSessionDraftSnapshot(scope, address)?.document;
                if (!document) throw new Error('Expected the authored draft');
                const content = await source.seal(address, document);
                await db.userKVStore.create({
                    data: {
                        accountId: scope.accountId,
                        key: sessionDraftPhysicalKey(address)!,
                        value: Buffer.from(JSON.stringify(content), 'utf8'),
                        version: 0,
                    },
                });
                drafts.push({ address, document });
            }

            await withEncryptionSettings(fixture, async (toggle, alert) => {
                for (const [enable, revision] of [[false, 1], [true, 2]] as const) {
                    await toggle(enable);
                    expect({ alerts: alert.mock.calls, migrations }).toEqual({ alerts: [], migrations: Array(revision).fill(200) });
                    const credentials = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: scope.serverId });
                    if (!credentials) throw new Error('Expected credentials after conversion');
                    const request = createServerFetchAtEndpoint({ endpointUrl: homeUrl, serverId: scope.serverId, credentials });
                    const target = draftCipher(credentials, request);
                    const { items } = await listAccountDraftsForEncryptionConversion(request);
                    expect(items).toHaveLength(drafts.length - 1);
                    for (const { address, document } of drafts) {
                        if (address.kind === 'run') {
                            const row = await db.userKVStore.findUniqueOrThrow({ where: {
                                accountId_key: { accountId: scope.accountId, key: sessionDraftPhysicalKey(address)! },
                            } });
                            const content = decodeSessionDraftContentFromKv(row.value);
                            expect({ revision: row.version, kind: content?.t }).toEqual({ revision: 0, kind: 'encrypted' });
                            if (!content) throw new Error('Expected the saved Run draft');
                            expect(await target.open(address, content)).toEqual(document);
                            continue;
                        }
                        const record = items.find(item => sessionDraftPhysicalKey(item.address) === sessionDraftPhysicalKey(address));
                        expect(record).toMatchObject({ revision, content: { t: enable ? 'encrypted' : 'plain' } });
                        if (!record?.content) throw new Error('Expected saved draft content');
                        expect(await target.open(address, record.content)).toEqual(document);
                    }
                }

                const otherAddress = { ...newDiscussion, draftId: randomUUID() };
                const { items } = await listAccountDraftsForEncryptionConversion(fixture.request);
                const saved = items.find(item => sessionDraftPhysicalKey(item.address) === sessionDraftPhysicalKey(newDiscussion));
                if (!saved?.content) throw new Error('Expected the saved Document draft');
                await db.userKVStore.create({ data: {
                    accountId: scope.accountId, key: sessionDraftPhysicalKey(otherAddress)!,
                    value: Buffer.from(JSON.stringify(saved.content), 'utf8'), version: 0,
                } });
                await toggle(false);
                expect(migrations).toEqual([200, 200]);
                expect(alert.mock.calls.flat()).toContain(`Unable to open session draft new-discussion/${otherAddress.draftId}`);
            });
        });
    } finally {
        runKey.fill(0);
        if (previous === undefined) delete process.env[featureKey];
        else process.env[featureKey] = previous;
    }
});

it('censuses every active Session once when an older pinned Session is on a later page', async () => {
    await withCurrentAccount(async ({ scope, credentials, request }) => {
        const sessionRows = Array.from({ length: 201 }, (_, index) => {
            const activity = new Date(1_000 + index);
            return { id: randomUUID(), accountId: scope.accountId, tag: randomUUID(), metadata: '{"v":1}',
                encryptionMode: 'plain', metadataLayoutVersion: 0, createdAt: activity, meaningfulActivityAt: activity };
        });
        await db.session.createMany({ data: sessionRows });
        await db.sessionPin.create({ data: { accountId: scope.accountId, sessionId: sessionRows[0]!.id, sortKey: '0001' } });
        const observed: string[] = [];
        await fetchAccountEncryptionMigrationSessionInventory({
            request, token: credentials.token, scope: { scope, isCurrent: () => true },
            onSession: session => { observed.push(session.sessionId); },
        });
        expect(observed).toEqual([...sessionRows].reverse().map(row => row.id));
    }, 'plain-created');
});

it('preserves all six current catalogs and Settings secrets through a Settings round trip with Following disabled', async () => {
    await withCurrentAccount(async fixture => {
        const rows = await writeMigrationFixtures(fixture);
        await rows.expectEncrypted('in Settings');
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            const followingEnabled = process.env.HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED;
            process.env.HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED = '0';
            try {
                const ordinary = await fixture.request(SESSION_FOLLOW_RULES_ROUTE_V1);
                expect(ordinary.status).toBe(404);
                expect(await ordinary.json()).toEqual({ error: 'feature_unavailable' });
                await toggle(false);
                expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200]);
                expect((await fixture.request(SESSION_FOLLOW_RULES_ROUTE_V1)).status).toBe(404);
            } finally {
                if (followingEnabled === undefined) delete process.env.HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED;
                else process.env.HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED = followingEnabled;
            }
            await rows.expectPlain();
            await toggle(true);
            expect(migrations, JSON.stringify({ alerts: alert.mock.calls, requests: homeRequests.slice(-20) })).toEqual([200, 200]);
            await rows.expectEncrypted('moved');
            expect(migrationRootExposure).toEqual([false, false]);
        });
    });
});

it('preserves editable Claude, Codex and OpenCode Settings in both directions', async () => {
    await withCurrentAccount(async fixture => {
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            const adapter = scopedPluginSettingsStorageAdapterForTests;
            const cases = [
                { agent: 'claude', declaration: CLAUDE_AGENT_SETTINGS_CONTRIBUTION, fieldId: 'claudeDynamicModelProbeEnabled', first: false, next: true },
                { agent: 'codex', declaration: CODEX_AGENT_SETTINGS_CONTRIBUTION, fieldId: 'codexBackendMode', first: 'acp', next: 'mcp' },
                { agent: 'opencode', declaration: OPENCODE_AGENT_SETTINGS_CONTRIBUTION, fieldId: 'opencodeCliGeneration', first: 'stable', next: 'v2' },
            ] as const;
            const inputs = cases.map(({ agent, declaration, fieldId, first, next }) => {
                const field = declaration.fields.find(candidate => candidate.id === fieldId);
                expect(field).toBeDefined();
                expect(field?.default).not.toEqual(first);
                return {
                    fieldId, first, next,
                    record: {
                        pluginId: `happier.agent.${agent}`,
                        target: { kind: 'account', serverIdentityId: homeId } as const,
                        scope: { kind: 'account' } as const,
                        fields: [{ key: fieldId, redacted: false }],
                    },
                };
            });
            async function read(record: typeof inputs[number]['record'], fieldId: string, value: unknown) {
                const result = await adapter.read(record);
                expect(result).toMatchObject({ status: 'ready', snapshot: { values: { [fieldId]: value } } });
                if (result.status !== 'ready') throw new Error('Expected the Settings row');
                return result.snapshot.revision;
            }
            const before = [];
            for (const { record, fieldId, first } of inputs) {
                const written = await adapter.write({ ...record, fieldId, mutation: { kind: 'set', value: first },
                    expectedRevision: { kind: 'account', value: 'absent' } });
                expect(written.status).toBe('ready');
                before.push(await read(record, fieldId, first));
            }
            await toggle(false);
            expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200]);
            for (const [index, { record, fieldId, first, next }] of inputs.entries()) {
                const revision = await read(record, fieldId, first);
                expect(revision).not.toEqual(before[index]);
                const edit = { ...record, fieldId, mutation: { kind: 'set', value: next } as const };
                expect((await adapter.write({ ...edit, expectedRevision: before[index]! })).status).toBe('conflict');
                expect((await adapter.write({ ...edit, expectedRevision: revision })).status).toBe('ready');
            }
            await toggle(true);
            expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200, 200]);
            for (const { record, fieldId, first, next } of inputs) {
                const revision = await read(record, fieldId, next);
                expect((await adapter.write({ ...record, fieldId, mutation: { kind: 'set', value: first },
                    expectedRevision: revision })).status).toBe('ready');
                await read(record, fieldId, first);
            }
        });
    });
});

it('gives the Home a statement of the person\'s choice that only the Account\'s keys can make, newer each time', async () => {
    const secret = nacl.randomBytes(32);
    await withCurrentAccount(async fixture => {
        const { serverId, accountId } = fixture.scope;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
        const readStatement = async (keys = secret) => {
            const { encryptionOffStatement: ciphertext } = await db.account.findUniqueOrThrow({ where: { id: accountId } });
            return ciphertext && readAccountEncryptionOffAtMsV1({ ciphertext, accountId, homeId, material: { type: 'legacy', secret: keys, contentRoot: deriveAccountContentRootV2(keys) } });
        };
        const saved = async () => (await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId }))!;
        try {
            await withEncryptionSettings(fixture, async toggle => {
                await toggle(false);
                const first = await readStatement();
                expect(first).toEqual(expect.any(Number));
                expect(await readStatement(nacl.randomBytes(32))).toBeNull();
                expect(await saved()).toMatchObject({ custody: 'historical', encryptionOffAtMs: first });
                await toggle(true);
                expect(await readStatement()).toBeNull();
                // Reactivating retained keys advances the saved time even while the clock stands still.
                const reenabledAt = Number(first) + 1;
                expect(await saved()).toMatchObject({ encryptionOffAtMs: reenabledAt });
                await toggle(false);
                expect(await readStatement()).toBe(reenabledAt + 1);
            });
        } finally { clock.mockRestore(); }
    }, 'recovery', undefined, secret);
});

it('re-enables E2EE after recovery entry on a QR-linked data-key device', async () => {
    const secret = nacl.randomBytes(32);
    await withCurrentAccount(async fixture => {
        const linkedCredentials = fixture.credentials;
        if (!isDataKeyAuthCredentials(linkedCredentials)) throw new Error('Expected linked-device credentials');
        const expectDeviceCustody = async (custody: 'historical' | 'active') => {
            const credentials = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: fixture.scope.serverId });
            if (!credentials || !isDataKeyAuthCredentials(credentials) || isLegacyAuthCredentials(credentials)) {
                throw new Error('Expected retained device data-key custody');
            }
            expect(readAccountE2eeCustody(credentials)).toBe(custody);
            expect(credentials.encryption.publicKey === linkedCredentials.encryption.publicKey
                && credentials.encryption.machineKey === linkedCredentials.encryption.machineKey
                && credentials.encryption.contentRoot === linkedCredentials.encryption.contentRoot).toBe(true);
        };
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            await toggle(false);
            expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200]);
            await expectDeviceCustody('historical');

            const beforeRecovery = homeRequests.length;
            await toggle(true, { enterRecovery: secret });
            expect(migrations, JSON.stringify({ alerts: alert.mock.calls, requests: homeRequests.slice(beforeRecovery) })).toEqual([200, 200]);
            await expectDeviceCustody('active');

            const response = await fixture.request('/v2/account/settings');
            expect(response.status).toBe(200);
            const { content } = await response.json();
            expect(content).toMatchObject({ t: 'encrypted' });
            const material = { type: 'legacy' as const, secret, contentRoot: deriveAccountContentRootV2(secret) };
            const opened = openAccountScopedBlobCiphertext({ kind: 'account_settings', material, ciphertext: content.c });
            expect(opened?.value).toBeDefined();
            await expectMovedSecret(fixture.scope);
        });
    }, 'linked-device', undefined, secret);
});

it('changes encryption mode with a password on a linked device after recovery key replacement', async () => {
    const prompt = vi.spyOn(Modal, 'prompt').mockResolvedValue(accountPassword);
    try {
        await withCurrentAccount(async (fixture, backup) => {
            const recovery = backup && parseRecoveryKey(backup);
            if (!recovery || !recovery.ok || !recovery.locator) throw new Error('Expected the current Recovery Key');
            const { bytes, locator } = recovery;
            try {
                await withEncryptionSettings(fixture, async (toggle, alert) => {
                    const enterRecovery = { enterRecovery: bytes, recoveryLocator: locator };
                    const readStoredSignIn = async () => {
                        const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: fixture.scope.serverId });
                        if (!stored || !('rotatedContent' in stored) || isLegacyAuthCredentials(stored)) {
                            throw new Error('Expected the rotated linked-device sign-in');
                        }
                        return stored;
                    };
                    await toggle(false);
                    expect(migrations).toEqual([200]);
                    expect(await fetchAccountEncryptionCurrentness(await readStoredSignIn(), { request: fixture.request }))
                        .toMatchObject({ mode: 'plain' });

                    const saved = await createAutomationDefinition(await readStoredSignIn(), {
                        automationId: randomUUID(), name: 'Retained Automation', enabled: false, triggers: [],
                        executionRecipe: { v: 1, templateVersion: 1, template: { t: 'plain', v: {
                            v: 1, prompt: '', actionInput: { kind: 'literal', value: { marker: 'retained-automation' } },
                        } }, triggerEvidence: null, target: { kind: 'contributedAction',
                            action: { pluginId: 'example.automations', localId: 'retained-action' } } },
                    }, { request: fixture.request, serverId: fixture.scope.serverId });

                    const recoveryOpened = vi.fn();
                    await toggle(true, { closeRecovery: recoveryOpened });
                    expect(recoveryOpened).toHaveBeenCalledOnce();
                    expect(alert).not.toHaveBeenCalled();
                    expect(migrations).toEqual([200]);

                    await toggle(true, enterRecovery);
                    expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200, 200]);
                    expect(alert).not.toHaveBeenCalled();
                    const current = await readStoredSignIn();
                    expect(await fetchAccountEncryptionCurrentness(current, { request: fixture.request })).toMatchObject({ mode: 'e2ee' });
                    expect(await getAutomationDefinition(current, saved.id, { request: fixture.request, serverId: fixture.scope.serverId }))
                        .toMatchObject({ executionRecipe: { templateVersion: 2, template: { t: 'encrypted' } } });
                });
            } finally { bytes.fill(0); }
        }, 'rotated-linked-device', async fixture => ({ email: await enrollPassword(fixture), password: accountPassword }));
    } finally { prompt.mockRestore(); }
});

it.each(['sign-in disabled', 'no native email'] as const)('uses a confirmed password and the recovery key when password unlock is unavailable: %s', async reason => {
    const secret = nacl.randomBytes(32);
    const prompt = vi.spyOn(Modal, 'prompt').mockResolvedValue(accountPassword);
    try {
        await withCurrentAccount(async fixture => {
            const email = await enrollPassword({ ...fixture, credentials: { token: fixture.credentials.token, secret: encodeBase64(secret, 'base64url') } });
            if (reason === 'sign-in disabled') {
                database.resetEnv({ HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: 'false' });
            } else {
                // An enrolled credential can outlive its sign-in address.
                await db.accountIdentity.delete({ where: { accountId_provider: { accountId: fixture.scope.accountId, provider: 'email' } } });
            }
            await withEncryptionSettings(fixture, async (toggle, alert) => {
                prompt.mockImplementation(async title => title === t('settingsAccount.nativePassword.confirmPassword')
                    ? 'correct horse battery stapel' : accountPassword);
                await toggle(false, { enterRecovery: secret });
                expect(migrations).toEqual([]);
                expect(alert).toHaveBeenCalledWith(expect.anything(), t('settingsAccount.nativePassword.passwordMismatch'));

                prompt.mockResolvedValue(accountPassword);
                await toggle(false, { enterRecovery: nacl.randomBytes(32) });
                expect(migrations).toEqual([]);
                expect(alert).toHaveBeenCalledWith(expect.anything(), 'The existing Account key must be restored before changing encryption mode');

                await toggle(false, { enterRecovery: secret });
                expect(migrations).toEqual([200]);
                const downgraded = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: fixture.scope.serverId });
                if (!downgraded) throw new Error('Conversion did not retain the device credential');
                await expect(fetchAccountEncryptionCurrentness(downgraded, { request: fixture.request })).resolves.toMatchObject({ mode: 'plain' });
            });
            if (reason === 'sign-in disabled') {
                expect(homeRequests).toContain('POST /v1/auth/email/prelogin 403');
                database.resetEnv();
                const signedIn = await loginEmailPassword({ email, password: accountPassword, target: { endpointUrl: homeUrl,
                    canonicalServerUrl: homeUrl, addressAnchorUrl: homeUrl, serverId: fixture.scope.serverId, serverIdentityId: homeId } });
                expect(await serverAuth.verifyToken(signedIn.token)).toMatchObject({ userId: fixture.scope.accountId });
            } else {
                expect(homeRequests.some(line => line.includes('/v1/auth/email/prelogin'))).toBe(false);
            }
        }, 'linked-device', undefined, secret);
    } finally { prompt.mockRestore(); database.resetEnv(); }
});

it.each(['token only', 'data key without a content root'] as const)('offers Restore before prompting on a %s sign-in', async signIn => {
    await withCurrentAccount(async fixture => {
        await withEncryptionSettings(fixture, async toggle => { await toggle(false); });
        const { credentials } = fixture;
        if (!isDataKeyAuthCredentials(credentials)) throw new Error('Expected linked-device credentials');
        const { token, encryption: { publicKey, machineKey } } = credentials;
        const signedIn = signIn === 'token only' ? { token } : { token, encryption: { publicKey, machineKey }, custody: 'historical' as const };
        await TokenStorage.setCredentialsForServerUrlWithRollback(homeUrl, { serverId: fixture.scope.serverId }, signedIn);
        await withEncryptionSettings({ ...fixture, credentials: signedIn }, async (toggle, alert) => {
            const recoveryOpened = vi.fn();
            await toggle(true, { closeRecovery: recoveryOpened, refusesFirst: true });
            expect(recoveryOpened).not.toHaveBeenCalled();
            expect(alert).toHaveBeenCalledWith('settingsAccount.restoreRequiredTitle', 'settingsAccount.restoreRequiredBody', expect.anything());
            expect(migrations).toEqual([200]);
        });
    }, 'linked-device');
});

async function createLayoutOneSession({ credentials, request }: CurrentAccount, name: string, useDataKey?: (key: Uint8Array) => void, sharedWith?: string[]) {
    if (!isLegacyAuthCredentials(credentials)) throw new Error('Session birth requires the fixture Recovery Key');
    const secret = decodeBase64(credentials.secret, 'base64url');
    const recoveryLocator = credentials.recoveryLocator ? decodeBase64(credentials.recoveryLocator, 'base64url') : undefined;
    const writerCredentials = { token: credentials.token, encryptionUnavailable: undefined, encryption: {
        type: 'legacy' as const, secret, ...(recoveryLocator ? { recoveryLocator } : {}),
    } };
    const currentness = await fetchAccountEncryptionCurrentness(credentials, { request });
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null });
    expect(writePolicy.writeRule).toBe('current');
    // An enrolled Account's owner-only Session birth uses the current Account root, before and after rotation.
    const birth = resolveResourceBirthEnvelopeV1({
        mode: 'e2ee', accountRecipient: readResourceBirthRecipientStateV1(currentness), custody: 'local-root',
    });
    if (birth.kind !== 'self') throw new Error('Expected an enrolled Account');
    const key = await createResourceDataKey({
        credentials: writerCredentials, mode: 'e2ee', suite: birth.kind, purpose: 'session',
    });
    if (key.mode !== 'e2ee') throw new Error('Expected the Session data key');
    const preparedFinalSessionId = randomUUID();
    try {
        const fields = buildSessionMetadataEnvelopeCreateFields({
            preparedFinalSessionId,
            credentials: writerCredentials, accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee', writePolicy,
            metadata: { name, path: `/workspace/${name}`, ...(sharedWith ? {
                summary: { text: name, updatedAt: 0 }, teamShareStatementV1: { v: 1, teamIds: [], accountIds: sharedWith },
            } : {}) }, agentState: null, encryptionKey: key.dataKey, encryptionVariant: 'dataKey',
        });
        const response = await request('/v1/sessions', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tag: name, encryptionMode: 'e2ee', dataEncryptionKey: key.dataEncryptionKey, preparedFinalSessionId, ...fields }),
        });
        const body = await response.json();
        expect(response.status, JSON.stringify({ error: body.error, code: body.code })).toBe(200);
        const { session } = V2SessionByIdResponseSchema.parse(body);
        expect(session).toMatchObject({ metadataLayoutVersion: 1, encryptionMode: 'e2ee', ownerMetadata: { t: 'encrypted' } });
        if (session.ownerMetadata?.t !== 'encrypted') throw new Error('Expected encrypted Session owner metadata');
        expect(session.ownerMetadata.c.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)).toBe(true);
        useDataKey?.(key.dataKey);
        return { id: session.id, name, path: `/workspace/${name}`, ciphertext: session.ownerMetadata.c,
            sharedMetadata: session.metadata, dataEncryptionKey: session.dataEncryptionKey };
    } finally {
        key.dataKey.fill(0);
        secret.fill(0);
    }
}

it('delivers waiting shares when their owner reconnects after two recovery key replacements', async () => {
    const { createArtifactAccessApi } = await import('@/sync/api/artifacts/apiArtifacts');
    const { createArtifactWithHeaderViaApi, fetchArtifactWithBodyFromApi } = await import('@/sync/engine/artifacts/syncArtifacts');
    const { recordItemShare } = await import('@/sync/ops/teams/shareRecordTransport');
    const { openSessionKeyBoundSharedMetadata } = await import('@/sync/encryption/readTransferableSessionDataKey');
    const { settleInitialHomeReadsForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    let reader!: CurrentAccount;
    await withCurrentAccount(async fixture => { reader = fixture; }, 'unenrolled-recovery');
    const recipientAccountId = reader.scope.accountId;
    const subject = { kind: 'account', accountId: recipientAccountId } as const;

    async function withRestoredAccount(fixture: CurrentAccount, run: () => Promise<void>) {
        const account = await restoreServerAccountForTest({ serverUrl: homeUrl, serverIdentityId: homeId,
            accountId: fixture.scope.accountId, credentials: fixture.credentials, request: homeFetch,
            configureSocket: configureConnectedServerSocketBoundaryWithoutInitialCurrentness });
        try { await run(); } finally { await account.dispose(); }
    }

    async function withEncryption<T>(fixture: CurrentAccount, run: (context: LazyActionAccountContext, encryption: Encryption) => Promise<T>) {
        const context = await captureLazyActionAccountContext(fixture.scope.serverId, undefined, undefined, fixture.scope);
        try {
            const { encryption } = await context.resolveAccountEncryption();
            if (!encryption) throw new Error('Expected App account encryption');
            return await run(context, encryption);
        } finally { context.dispose(); }
    }

    async function post(fixture: CurrentAccount, path: string, body: unknown) {
        const response = await fixture.request(path, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        const payload = await response.json();
        expect(response.status, `${path}: ${payload.error ?? payload.code ?? ''}`).toBe(200);
    }

    let returningOwner!: CurrentAccount;
    const cases: { artifactId: string; sessionId: string; resourceId: string; ref: string; marker: string }[] = [];
    await withCurrentAccount(async owner => {
        await settleInitialHomeReadsForTest();
        const { scope } = owner;
        const { accountId } = scope;
        const team = await db.team.create({ data: { name: 'Two replacements', memberships: { create: [
            { accountId, role: 'owner' }, { accountId: recipientAccountId, role: 'member' },
        ] } } });
        await withEncryption(owner, async (context, encryption) => {
            for (const order of ['reconnect first', 'reader first']) {
                const artifactId = await createArtifactWithHeaderViaApi({ ...owner, ...scope, homeId, encryption, accountMode: 'e2ee', isCurrent: context.accountLifetime.isCurrent,
                    header: { kind: 'prompt_doc.v2', title: order }, body: order, artifactDataKeys: new Map(), addArtifact: () => {} });
                const session = await createLayoutOneSession(owner, order, undefined, [recipientAccountId]);
                const secret = await createSavedSecretResource({ scope, name: order, kind: 'token', value: order,
                    accountGrants: [], teamGrants: [], groupGrants: [] });
                const ref = secret.ok ? parseSavedSecretRefV1(secret.resourceRef) : null;
                if (!secret.ok || ref?.kind !== 'shared_resource') throw new Error('Expected a Saved Secret resource');
                // The normal share flow commits the owner's choice, then gives the key. Exercise the gap between them.
                await recordItemShare(scope, 'artifact', { id: artifactId, audience: { accountIds: [recipientAccountId], teamIds: [], groupIds: [] } });
                await createArtifactAccessApi(owner.credentials, { request: owner.request, serverId: scope.serverId })
                    .set({ artifactId, principal: subject, accessLevel: 'view' });
                await post(owner, '/v2/sessions/access-grants/set', { sessionId: session.id, subject, accessLevel: 'view', canApprovePermissions: false });
                await recordItemShare(scope, 'saved_secret', { id: ref.resourceId, audience: { accountIds: [], teamIds: [team.id], groupIds: [] } });
                await post(owner, '/v1/account/saved-secrets/resources/grants', { resourceId: ref.resourceId, expectedRevision: secret.revision,
                    accountGrants: [], teamGrants: [team.id], groupGrants: [] });
                cases.push({ artifactId, sessionId: session.id, resourceId: ref.resourceId, ref: secret.resourceRef, marker: order });
            }
            // One Session whose stored key belongs to another item must not hold back the others.
            const damaged = await createLayoutOneSession(owner, 'damaged', undefined, [recipientAccountId]);
            await post(owner, '/v2/sessions/access-grants/set', { sessionId: damaged.id, subject, accessLevel: 'view', canApprovePermissions: false });
            const { encryptedDataKey } = await db.sessionDataKeyEnvelope.findFirstOrThrow({ where: { sessionId: cases[0]!.sessionId, recipientAccountId: accountId } });
            await db.sessionDataKeyEnvelope.updateMany({ where: { sessionId: damaged.id, recipientAccountId: accountId }, data: { encryptedDataKey } });
        });

        if (!isLegacyAuthCredentials(owner.credentials)) throw new Error('Expected owner recovery credentials');
        let backup = formatRecoveryKey(decodeBase64(owner.credentials.secret, 'base64url'));
        returningOwner = owner;
        for (const replacement of [1, 2]) {
            const prepared = await prepareAccountRecoveryKeyRotation({ request: returningOwner.request,
                homeId, homeOrigin: homeUrl, accountId, currentBackup: backup, password: null });
            expect(await prepared.commit(), `replacement ${replacement}`).toBe(true);
            backup = prepared.backup;
            const recovery = parseRecoveryKey(backup);
            if (!recovery.ok || !recovery.locator) throw new Error('Expected tagged recovery backup');
            const { bytes, locator } = recovery;
            try {
                const bearer = await authGetTokenAtEndpoint({ endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId,
                    expectedAccountId: accountId, requireExistingAccount: true, secret: bytes, locator });
                const requestFor = (credentials: AuthCredentials) => createServerFetchAtEndpoint({
                    endpointUrl: homeUrl, serverId: scope.serverId, credentials,
                });
                const legacyContentKey = await readOriginalRecoveryContentKey({ request: requestFor(bearer), homeId, accountId,
                    secret: bytes, locator, assertCurrent: () => {} });
                const credentials = withAccountE2eeCustody({ ...bearer, secret: encodeBase64(bytes, 'base64url'),
                    recoveryLocator: encodeBase64(locator, 'base64url'), legacyContentKey }, 'active');
                returningOwner = { scope, credentials, request: requestFor(credentials) };
            } finally { bytes.fill(0); }
        }
    });

    const deliveryCounts = () => Promise.all([
        db.artifactKeyEnvelope.count({ where: { recipientAccountId, artifactId: { in: cases.map(item => item.artifactId) } } }),
        db.sessionDataKeyEnvelope.count({ where: { recipientAccountId, sessionId: { in: cases.map(item => item.sessionId) } } }),
        db.savedSecretResourceKeyEnvelope.count({ where: { recipientAccountId, resourceId: { in: cases.map(item => item.resourceId) } } }),
    ]);
    const readShares = (items: typeof cases, delivered: boolean) => withRestoredAccount(reader, () =>
        withEncryption(reader, async (context, encryption) => {
            for (const item of items) {
                const artifact = await fetchArtifactWithBodyFromApi({ ...reader, serverId: reader.scope.serverId, artifactId: item.artifactId,
                    encryption, artifactDataKeys: new Map(), fresh: true });
                if (delivered) expect(artifact).toMatchObject({ isDecrypted: true, body: item.marker });
                else expect(artifact).toMatchObject({ isDecrypted: false });

                const sessionResponse = await reader.request(`/v2/sessions/${encodeURIComponent(item.sessionId)}`);
                expect(sessionResponse.status).toBe(200);
                const { session } = V2SessionByIdResponseSchema.parse(await sessionResponse.json());
                if (delivered) {
                    const key = session.dataEncryptionKey && await encryption.decryptEncryptionKey(session.dataEncryptionKey,
                        { ...reader.scope, dataKeyPurpose: 'session' });
                    if (!key) throw new Error('Expected the delivered Session key');
                    try {
                        expect(await openSessionKeyBoundSharedMetadata({ key, metadata: session.metadata,
                            metadataLayoutVersion: session.metadataLayoutVersion })).toMatchObject({
                            summary: { text: item.marker },
                            teamShareStatementV1: { accountIds: [recipientAccountId] },
                        });
                    } finally { key.fill(0); }
                } else expect(session.dataEncryptionKey).toBeNull();

                const secret = await readSavedSecretReferenceInContext(context, item.ref);
                if (delivered) expect(secret).toMatchObject({ ok: true, value: item.marker });
                else expect(secret).toMatchObject({ ok: false });
            }
        }));

    expect(await deliveryCounts()).toEqual([0, 0, 0]);
    await withRestoredAccount(reader, async () => {
        expect(await enrollCreatedAccountPq({ endpointUrl: homeUrl, canonicalServerUrl: homeUrl,
            serverId: reader.scope.serverId, serverIdentityId: homeId }, reader.credentials.token)).toBe(true);
    });
    await readShares(cases.slice(1), false);
    await withRestoredAccount(returningOwner, async () => {
        // The mounted Sessions destination requests its inventory; startup owns the repair.
        const release = sync.acquireAccountInventories(['sessions']);
        try {
            await vi.waitFor(async () => expect(await deliveryCounts(),
                homeRequests.filter(line => /owed|envelope|profile|settings|cursor|changes|sessions/.test(line)).slice(-45).join('\n'))
                .toEqual([2, 2, 2]), { timeout: 10_000 });
        } finally { release(); }
    });
    await readShares(cases, true);
}, 30_000);

async function createPreRotationAutomation(fixture: CurrentAccount) {
    const { credentials, request, scope } = fixture;
    const context = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    const template = { v: 1 as const, prompt: '', actionInput: { kind: 'literal' as const, value: { marker: 'retained-automation' } } };
    try {
        const { encryption } = await context.resolveAccountEncryption();
        const accountEncryption = await resolveValidatedAutomationAccountEncryptionV1({
            signal: new AbortController().signal,
            resolveAccountEncryptionCurrentness: () => fetchAccountEncryptionCurrentness(credentials, { request }),
            resolveAccountEncryptionMaterial: async () => {
                const admitted = await resolveAccountScopedStorageContext(credentials, { request, encryption, serverId: scope.serverId, usage: 'fresh-authority' });
                if (admitted.mode !== 'e2ee') return null;
                const { material } = admitted;
                return material.type === 'contentRoot'
                    ? createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material })
                    : createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material });
            },
        });
        if (accountEncryption.kind !== 'available' || accountEncryption.witness.mode !== 'e2ee') {
            throw new Error('Expected the pre-rotation Automation key');
        }
        const sealed = sealAutomationStoredActionDefinitionTemplateV1({ template, encryption: accountEncryption, randomBytes: nacl.randomBytes });
        expect(sealed).toMatchObject({ t: 'encrypted', c: expect.stringContaining(ACCOUNT_SCOPED_BLOB_V2_PREFIX) });
        const automation = await createAutomationDefinition(credentials, {
            automationId: randomUUID(), name: AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, enabled: false, triggers: [],
            executionRecipe: { v: 1, templateVersion: 1, template: sealed, triggerEvidence: null,
                target: { kind: 'contributedAction', action: { pluginId: 'example.automations', localId: 'retained-action' } } },
        }, { request, serverId: scope.serverId });
        expect(automation).toMatchObject({ executionRecipe: { template: sealed } });
        return { id: automation.id, template };
    } finally { context.dispose(); }
}

async function createPreRotationCredential({ credentials, request, scope }: CurrentAccount) {
    const ref = { service: { pluginId: 'example.connected-accounts', localId: 'test' }, accountId: 'connected-fixture' };
    const payload = { v: 1, values: { token: 'synthetic-retained-token' } };
    const context = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    try {
        const content = await createUiConnectedAccountContent(context).seal('credential', 'e2ee', payload);
        expect(content).toMatchObject({ t: 'encrypted', c: expect.stringContaining(ACCOUNT_SCOPED_BLOB_V2_PREFIX) });
        const response = await request('/v4/connect/qualified/credential', { method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ref, authenticationModeId: 'token', expectedCredentialRevision: null, content, metadata: { scopes: [] } }),
        });
        expect(response.status, JSON.stringify(await response.json())).toBe(200);
        const stored = await getQualifiedConnectedAccountCredentialV4(credentials, ref, { request });
        expect(stored.content).toEqual(content);
        return { ref, payload, revision: stored.credentialRevision };
    } finally { context.dispose(); }
}

it.each(['Saved Secret', 'Connected Account'] as const)(
    'refuses to turn encryption off on Happier Cloud before review for a %s, and reviews it once that is removed', async item => {
        const cloudHome = 'https://api.happier.dev';
        browser.activate();
        const { getServerProfileById, removeServerProfile } = await import('@/sync/domains/server/serverProfiles');
        // This fixture reuses the Home identity across cases, while the App binds it to one saved address.
        const previousProfile = getServerProfileById(homeId);
        if (previousProfile && previousProfile.serverUrl !== cloudHome) await removeServerProfile(previousProfile.id);
        try {
            // Provision through the fixture's normal signup, then attach the App to the Cloud address.
            // The existing HTTP boundary serves that address with the same Home and authenticated Account.
            await withCurrentAccount(async fixture => {
                const { credentials, request, scope } = fixture;
                await withEncryptionSettings(fixture, async (toggle, alert) => {
                    // The same Cloud Account can review the switch before it has any affected items.
                    await toggle(false, { approve: false });
                    let remove: () => Promise<void>;
                    if (item === 'Saved Secret') {
                        const created = await createSavedSecretResource({
                            scope, name: 'Cloud test token', kind: 'token', value: 'synthetic-cloud-test-token',
                            accountGrants: [], teamGrants: [], groupGrants: [],
                        });
                        expect(created.ok).toBe(true);
                        if (!created.ok) return;
                        const saved = parseSavedSecretRefV1(created.resourceRef);
                        if (saved?.kind !== 'shared_resource') throw new Error('Expected a Saved Secret resource');
                        remove = async () => {
                            expect(await deleteSavedSecretResource({ scope, resourceId: saved.resourceId,
                                expectedRevision: created.revision, confirmedByPresentUser: true })).toMatchObject({ ok: true });
                        };
                    } else {
                        const { ref, revision } = await createPreRotationCredential(fixture);
                        remove = async () => {
                            const query = new URLSearchParams({ ref: encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountRefSchema, ref),
                                expectedCredentialRevision: revision ?? '', cleanupGroupReferences: 'false' });
                            const response = await request(`/v4/connect/qualified/credential?${query}`, { method: 'DELETE' });
                            expect(response.status, await response.text()).toBe(200);
                            await fetchAndApplyProfile({ credentials, request, applyProfile: storage.getState().applyProfile });
                        };
                        await fetchAndApplyProfile({ credentials, request, applyProfile: storage.getState().applyProfile });
                        expect(storage.getState().profile.connectedAccountsV4).toContainEqual(expect.objectContaining({ ref }));
                    }
                    await toggle(false, { refusesFirst: true, approve: false });
                    expect(alert).toHaveBeenLastCalledWith('settingsAccount.encryptionStaysOnTitle', 'settingsAccount.encryptionCloudItemsBlock');
                    expect(migrations).toEqual([]);
                    await expect(fetchAccountEncryptionCurrentness(credentials, { request })).resolves.toMatchObject({ mode: 'e2ee' });
                    // The sentence tells the person to remove these items first, so removing them must open the review.
                    await remove();
                    await toggle(false, { approve: false });
                });
            }, 'recovery', undefined, undefined, cloudHome);
        } finally {
            const cloudProfile = getServerProfileById(homeId);
            if (cloudProfile?.serverUrl === cloudHome) await removeServerProfile(cloudProfile.id);
        }
    },
);

it.each(['Automation', 'Connected Account', 'both'] as const)('preserves catalogs, Sessions, and retained content when switching a rotated Account to Plain (%s)', async retained => {
    let predecessor: Awaited<ReturnType<typeof createLayoutOneSession>> | undefined;
    let automation: Awaited<ReturnType<typeof createPreRotationAutomation>> | undefined;
    let credential: Awaited<ReturnType<typeof createPreRotationCredential>> | undefined;
    await withCurrentAccount(async fixture => {
        const { credentials, request, scope } = fixture;
        const current = await createLayoutOneSession(fixture, 'after-rotation');
        if (!predecessor) throw new Error('Expected a Session created before recovery rotation');
        if (credential) {
            // The App seals the credential again after the rotation. The Home pushes that change to a connected App;
            // this fixture's socket carries no pushes, so read the profile the push would refresh.
            await vi.waitFor(async () => expect(await fetchAccountEncryptionCurrentness(credentials, { request }))
                .toMatchObject({ accountScopedResealComplete: true }), { timeout: 5000 });
            await fetchAndApplyProfile({ credentials, request, applyProfile: storage.getState().applyProfile });
            const resealed = await getQualifiedConnectedAccountCredentialV4(credentials, credential.ref, { request });
            expect(resealed.credentialRevision).not.toBe(credential.revision);
            expect(storage.getState().profile.connectedAccountsV4).toContainEqual(expect.objectContaining({
                ref: credential.ref, credentialRevision: resealed.credentialRevision }));
        }
        const rows = await writeMigrationFixtures(fixture);
        await rows.expectEncrypted('in Settings');
        if (!sourceRoot) throw new Error('Expected the current Account content root');
        const material = { type: 'contentRoot' as const, contentRoot: sourceRoot };
        expect(openSessionOwnerMetadataV1({ material, ciphertext: predecessor.ciphertext })).toBeNull();
        expect(openSessionOwnerMetadataV1({ material, ciphertext: current.ciphertext }))
            .toMatchObject({ workspace: { name: current.name, path: current.path } });
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            await toggle(false);
            expect(migrations, JSON.stringify({ alerts: alert.mock.calls, requests: homeRequests.slice(-30) })).toEqual([200]);
            await rows.expectPlain();
            expect(migrationRootExposure).toEqual([false]);
            if (automation) {
                const saved = await getAutomationDefinition(credentials, automation.id, { request, serverId: scope.serverId });
                expect(saved).toMatchObject({ executionRecipe: { templateVersion: 2, template: { t: 'plain', v: automation.template } } });
            }
            if (credential) {
                const saved = await getQualifiedConnectedAccountCredentialV4(credentials, credential.ref, { request });
                expect(saved.content).toEqual({ t: 'plain', v: credential.payload });
                expect(saved.credentialRevision).not.toBe(credential.revision);
            }
            for (const born of [predecessor, current]) {
                if (!born) throw new Error('Expected both Session births');
                const response = await fixture.request(`/v2/sessions/${born.id}`);
                expect(response.status).toBe(200);
                const { session } = V2SessionByIdResponseSchema.parse(await response.json());
                expect(session).toMatchObject({
                    metadataLayoutVersion: 1, encryptionMode: 'e2ee',
                    metadata: born.sharedMetadata, dataEncryptionKey: born.dataEncryptionKey,
                    ownerMetadata: { t: 'plain', v: { workspace: { name: born.name, path: born.path } } },
                    displayProjectionV1: { owner: { t: 'plain' } },
                });
            }
        });
    }, 'rotated', async fixture => {
        predecessor = await createLayoutOneSession(fixture, 'before-rotation');
        if (retained !== 'Connected Account') automation = await createPreRotationAutomation(fixture);
        if (retained !== 'Automation') credential = await createPreRotationCredential(fixture);
    });
});

async function setEncryptionReviewPreference(fixture: CurrentAccount, preference: 'default' | 'waived') {
    if (preference === 'default') return;
    const { scope } = fixture;
    const context = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    try {
        await context.mutateRawSettings(raw => ({
            ...raw,
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'settings.invoke': ['ui'] } },
        }));
        expect((await context.readSettings()).actionsSettingsV1).toMatchObject({
            approvalWaivedSurfaces: { 'settings.invoke': ['ui'] },
        });
    } finally { context.dispose(); }
}

it.each(['default', 'waived'] as const)('allows declining the Settings Action review for a rotated Account with %s approval', async preference => {
    await withCurrentAccount(async fixture => {
        await setEncryptionReviewPreference(fixture, preference);
        await withEncryptionSettings(fixture, async toggle => {
            await toggle(false, { approve: false, inspectReview: summary => {
                expect(summary).toContain('settingsAccount.turnOffEncryptionSummary');
                expect(migrations).toEqual([]);
            } });
            expect(migrations).toEqual([]);
        });
    }, 'rotated');
});

it('turns encryption off with one Settings review when the action has waived approval', async () => {
    await withCurrentAccount(async fixture => {
        await setEncryptionReviewPreference(fixture, 'waived');
        await withEncryptionSettings(fixture, async toggle => {
            await toggle(false, { inspectReview: summary => {
                expect(summary).toContain('settingsAccount.turnOffEncryptionSummary');
                expect(migrations).toEqual([]);
            } });
            expect(migrations).toEqual([200]);
        });
    }, 'rotated');
});

it.each([
    ['agent', 'default', false], ['agent', 'waived', true], ['cli', 'default', false], ['cli', 'waived', true],
] as const)('shows the same Account encryption review when requested from %s with %s approval', async (surface, preference, projectionLoaded) => {
    await withCurrentAccount(async fixture => {
        await setEncryptionReviewPreference(fixture, preference);
        let securityReads = 0;
        setRuntimeFetch(async (input, init) => {
            if (new URL(String(input)).pathname !== '/v1/account/security') return homeFetch(input, init);
            securityReads += 1;
            const response = await homeFetch(input, init);
            return Response.json({
                ...(await response.json() as object), encryptionOffSignInWarning: 'GitHub',
            }, { status: response.status });
        });
        await withEncryptionSettings(fixture, async () => {
            const { scope } = fixture;
            if (projectionLoaded) {
                await vi.waitFor(() => expect(readEncryptionOffSignInWarning(scope)).toBe('GitHub'));
            }
            const previousReads = securityReads;
            const signal = new AbortController().signal;
            const receive = createUiClientActionReverseHandler({ ...scope, isCurrent: () => !signal.aborted });
            const reverse = createClientActionReverseDispatcher(() => ({
                hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
                callConnectedClientRpc: async (_method, payload, options) => {
                    expect(options.principalAccountId).toBe(scope.accountId);
                    options.onIssued();
                    return { ok: true, result: await receive(JSON.parse(JSON.stringify(payload)), { signal }) };
                },
            }));
            const executor = createActionExecutor({ clientActionExecute: reverse });
            const approval = holdNativeConfirmation();
            const result = executor.execute('settings.invoke', { anchor: 'account.encryptionMode',
                input: { kind: 'account_encryption_mode_convert', toMode: 'plain' } },
            { surface, serverId: scope.serverId, runtimeAccountId: scope.accountId, actionRequestId: randomUUID(), signal,
                authority: surface === 'cli' ? 'present_user' : 'account_automation' });
            try {
                await expect(Promise.race([
                    result,
                    vi.waitFor(() => {
                        const review = vi.mocked(Modal.show).mock.calls.filter(([config]) => config.chrome?.testID === 'actions.confirmation-review.modal').at(-1);
                        const chrome = review?.[0].chrome;
                        const summary = chrome?.kind === 'card' ? chrome.subtitle : undefined;
                        expect(summary).toContain('settingsAccount.turnOffEncryptionSummary');
                        if (projectionLoaded) {
                            expect(summary).toContain('settingsAccount.encryptionOffSignInWarning(provider=GitHub)');
                        } else {
                            expect(summary).not.toContain('settingsAccount.encryptionOffSignInWarning');
                        }
                        return 'reviewed';
                    }, { timeout: 5000 }),
                ])).resolves.toBe('reviewed');
            } finally { approval.settle(false); }
            await expect(result).resolves.toMatchObject({ ok: false });
            expect(migrations).toEqual([]);
            expect(securityReads).toBe(previousReads);
        }, projectionLoaded);
    }, 'rotated');
});

it.each([
    ['ui', 'account_automation'], ['voice', 'account_automation'], ['rpc', 'account_automation'],
    ['ui', 'present_user'], ['voice', 'present_user'], ['rpc', 'present_user'],
    ['agent', 'present_user'], ['mcp', 'present_user'], ['cli', 'present_user'],
] as const)('enforces App review at the receiver for %s / %s', async (surface, authority) => {
    await withCurrentAccount(async fixture => {
        await withEncryptionSettings(fixture, async toggle => {
            const personAtCli = surface === 'cli';
            if (!personAtCli) await toggle(false);
            const expectedMigrations = personAtCli ? [] : [200];
            expect(migrations).toEqual(expectedMigrations);
            const { scope } = fixture;
            const credentials = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: scope.serverId });
            if (!credentials) throw new Error('Conversion did not retain the device credential');
            const readCurrentness = () => fetchAccountEncryptionCurrentness(credentials, { request: fixture.request });
            const before = await readCurrentness();
            expect(before.mode).toBe(personAtCli ? 'e2ee' : 'plain');
            const requestOffset = homeRequests.length;

            const signal = new AbortController().signal;
            const receive = createUiClientActionReverseHandler({ ...scope, isCurrent: () => !signal.aborted });
            const dispatch = createClientActionReverseDispatcher(() => ({
                hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
                callConnectedClientRpc: async (_method, payload, options) => {
                    expect(options.principalAccountId).toBe(scope.accountId);
                    options.onIssued();
                    return { ok: true, result: await receive(JSON.parse(JSON.stringify(payload)), { signal }) };
                },
            }));
            const review = holdNativeConfirmation();
            review.settle(false);
            // The refusal cases select the current mode. The normal CLI control declines the real change.
            const outcome = await dispatch({
                actionId: 'settings.invoke',
                input: { anchor: 'account.encryptionMode', input: { kind: 'account_encryption_mode_convert', toMode: 'plain' } },
                context: { surface, authority, actionCaller: { kind: 'host' }, serverId: scope.serverId,
                    runtimeAccountId: scope.accountId, actionRequestId: randomUUID(), signal },
            });
            expect(migrations).toEqual(expectedMigrations);
            expect(homeRequests.slice(requestOffset).filter(row => row.startsWith('POST /v1/account/encryption/migrate ')
                || row.startsWith('PATCH /v1/account/encryption '))).toEqual([]);
            await expect(readCurrentness()).resolves.toEqual(before);
            expect(outcome).toMatchObject({ ok: false, errorCode: personAtCli ? 'approval_canceled' : 'admission_unavailable' });
            expect(review.presented).toEqual(personAtCli ? ['review'] : []);
        });
    });
});

it('settles an RPC proposal with one decision in the signed-in app', async () => {
    await withCurrentAccount(async fixture => {
        await withEncryptionSettings(fixture, async () => {
            const { scope } = fixture;
            const app = createDefaultActionExecutor();
            const proposal = await app.execute('approval.request.create', {
                actionId: 'settings.invoke',
                actionArgs: { anchor: 'account.encryptionMode', input: { kind: 'account_encryption_mode_convert', toMode: 'plain' } },
                summary: 'Review Account encryption mode',
                createdBy: { surface: 'system' },
            }, {
                surface: 'rpc', authority: 'account_automation', serverId: scope.serverId, actionRequestId: randomUUID(),
            });
            expect(proposal).toMatchObject({ ok: true, result: { artifactId: expect.any(String) } });
            const result = proposal.ok ? proposal.result : null;
            const artifactId = result && typeof result === 'object' && 'artifactId' in result ? result.artifactId : undefined;
            if (typeof artifactId !== 'string') throw new Error('The RPC proposal did not open a review');
            const inApp = { surface: 'ui', serverId: scope.serverId } as const;
            await expect(app.execute('approval.request.get', { artifactId }, inApp)).resolves.toMatchObject({
                ok: true, result: { request: { status: 'open', actionId: 'settings.invoke', requestedSurface: 'rpc' } },
            });
            expect(migrations).toEqual([]);

            const secondPrompt = holdNativeConfirmation();
            secondPrompt.settle(false);
            await expect(app.execute('approval.request.decide', { artifactId, decision: 'approve' }, inApp))
                .resolves.toMatchObject({ ok: true });
            expect(secondPrompt.presented).toEqual([]);
            expect(migrations).toEqual([200]);
            const credentials = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: scope.serverId });
            if (!credentials) throw new Error('Conversion did not retain the device credential');
            await expect(fetchAccountEncryptionCurrentness(credentials, { request: fixture.request }))
                .resolves.toMatchObject({ mode: 'plain' });
        });
    });
});

// Spoken answers are the product default: Voice confirms after its own read-back, without waiting for an answer.
it.each([
    ['spoken answers', { canApproveRequests: true }, []],
    ['a waived approval', { canApproveRequests: false }, ['voice']],
] as const)('only lets a press in the app turn encryption off when Voice has %s', async (_name, voice, waived) => {
    await withCurrentAccount(async fixture => {
        const { scope } = fixture;
        const context = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
        try {
            await context.mutateRawSettings(raw => ({ ...raw, voiceSettingsV1: voice,
                ...(waived.length ? { actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'settings.invoke': waived } } } : {}) }));
            expect((await context.readSettings()).voice).toMatchObject(voice);
        } finally { context.dispose(); }
        await withEncryptionSettings(fixture, async () => {
            setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 'encryption-call',
                status: 'connected', mode: 'listening', canStop: true });
            const spoken: string[] = [];
            const decisionLedger = createVoiceSpokenDecisionLedger();
            const tools = createVoiceToolHandlers({ resolveSessionId: () => null, currentServerId: scope.serverId, decisionLedger,
                playHostText: async ({ text }) => { spoken.push(text); return { status: 'completed' as const }; } });
            try {
                const response = JSON.parse(await tools.action_execute!({ actionId: 'settings.invoke', input: {
                    anchor: 'account.encryptionMode', input: { kind: 'account_encryption_mode_convert', toMode: 'plain' },
                } }, { serverId: scope.serverId, effectId: randomUUID(), turnOrigin: 'person', personTurnSeq: decisionLedger.beginPersonTurn() }));
                expect({ response, migrations }).toMatchObject({
                    response: { ok: true, result: { kind: 'approval_request_created', artifactId: expect.any(String) } }, migrations: [],
                });
                expect(spoken.filter(text => text !== t('voiceSurface.approvalTapRequired'))).toEqual([]);
                const { artifactId } = response.result;
                const app = createDefaultActionExecutor();
                const inApp = { surface: 'ui', serverId: scope.serverId } as const;
                const decision = { artifactId, decision: 'approve' };
                // The person heard the whole question and says yes in their next turn. That is still not a press.
                decisionLedger.markReadoutBegun();
                const answer = JSON.parse(await tools.action_execute!({ actionId: 'approval.request.decide', input: decision },
                    { serverId: scope.serverId, effectId: randomUUID(), turnOrigin: 'person', personTurnSeq: decisionLedger.beginPersonTurn() }));
                expect({ answer, migrations }).toMatchObject({ answer: { ok: false, errorCode: 'present_user_required' }, migrations: [] });
                await expect(app.execute('approval.request.get', { artifactId }, inApp)).resolves.toMatchObject({ ok: true,
                    result: { request: { status: 'open', actionId: 'settings.invoke' } } });

                for (const press of ['first', 'repeated']) {
                    expect({ press, outcome: await app.execute('approval.request.decide', decision, inApp), migrations })
                        .toMatchObject({ press, outcome: { ok: true }, migrations: [200] });
                }
            } finally { resetVoiceSessionStoreForTests(); }
        });
    }, 'rotated');
});

it('turns encryption on from Settings for an Account created Plain on a Home that defaults to Plain', async () => {
    await withCurrentAccount(async fixture => {
        await withEncryptionSettings(fixture, async toggle => {
            await toggle(true);
            expect(migrations).toEqual([200]);
            const converted = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: fixture.scope.serverId });
            if (!converted) throw new Error('Conversion did not retain the device credential');
            await expect(fetchAccountEncryptionCurrentness(converted, { request: fixture.request })).resolves.toMatchObject({
                mode: 'e2ee', signedXWingRecipient: expect.any(Object), accountScopedWriteV2At: expect.any(Number) });
        });
    }, 'plain-created');
});

it.each([
    { finishedRuns: false, changeWhileReviewing: false, scenario: 'without a first share record' },
    { finishedRuns: false, changeWhileReviewing: true, scenario: 'when a Session is created during review' },
    { finishedRuns: true, changeWhileReviewing: false, scenario: 'with a finished Run and no first share record' },
])('converts a shared Document with one approval $scenario', async ({ finishedRuns, changeWhileReviewing }) => {
    await withCurrentAccount(async fixture => {
        const { accountId } = fixture.scope;
        const artifactId = randomUUID();
        const created = await fixture.request('/v1/artifacts', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: artifactId, header: encodePlainArtifactStoredContent({ kind: 'prompt_doc.v2', title: 'Field guide' }),
                body: encodePlainArtifactStoredContent({ body: 'Field notes' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER }) });
        expect(created.status, await created.clone().text()).toBe(200);
        const reader = await createRotatedE2eeAccount();
        await db.account.update({ where: { id: reader.accountId }, data: { name: 'Anna' } });
        await db.team.create({ data: { name: 'Colleagues', memberships: { create: [
            { accountId, role: 'owner' }, { accountId: reader.accountId, role: 'member' },
        ] } } });
        await db.artifactGrant.create({ data: {
            artifactId, principalKind: 'account', accountId: reader.accountId, accessLevel: 'view', createdByAccountId: accountId,
        } });
        expect(await db.userKVStore.findUnique({ where: { accountId_key: {
            accountId, key: buildItemSharesKvKeyV1('artifact'),
        } } })).toBeNull();

        if (finishedRuns) await createReleasedSessionSchedule(fixture, 'plain', ['manual']);
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            await toggle(true, { inspectReview: async summary => {
                expect(summary).toContain('Anna');
                if (changeWhileReviewing) {
                    const before = await fetchAccountEncryptionCurrentness(fixture.credentials, { request: fixture.request });
                    await createPlainSession(fixture, 'created-during-review');
                    const after = await fetchAccountEncryptionCurrentness(fixture.credentials, { request: fixture.request });
                    expect(after.version).not.toBe(before.version);
                }
            } });
            expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200]);
        });
    }, 'plain-created');
});

it('preserves direct and Team Saved Secret shares when switching Account encryption', async () => {
    await withCurrentAccount(async fixture => {
        const { scope } = fixture;
        const { accountId } = scope;
        const reader = await createRotatedE2eeAccount();
        const teamReader = await createRotatedE2eeAccount();
        const newMember = await createRotatedE2eeAccount();
        await db.account.update({ where: { id: reader.accountId }, data: { name: 'Secret reader' } });
        await db.account.update({ where: { id: teamReader.accountId }, data: { name: 'Team-only reader' } });
        await db.account.update({ where: { id: newMember.accountId }, data: { name: 'New Team reader' } });
        await db.userRelationship.create({ data: { fromUserId: accountId, toUserId: reader.accountId, status: 'friend' } });
        const team = await db.team.create({ data: { name: 'Secret Team', memberships: { create: [
            { accountId, role: 'owner' }, { accountId: teamReader.accountId, role: 'member' },
        ] } } });
        const secrets: Array<{ name: string; resourceRef: string; resourceId: string }> = [];
        for (const [name, accountGrants, teamGrants] of [
            ['Direct token', [reader.accountId], []],
            ['Team token', [], [team.id]],
        ] as const) {
            const secret = await createSavedSecretResource({ scope, name, kind: 'token', value: name,
                accountGrants, teamGrants, groupGrants: [] });
            const ref = secret.ok ? parseSavedSecretRefV1(secret.resourceRef) : null;
            if (!secret.ok || ref?.kind !== 'shared_resource') throw new Error('Expected the Saved Secret to be created');
            secrets.push({ name, resourceRef: secret.resourceRef, resourceId: ref.resourceId });
        }
        const readOwnerSecrets = async () => {
            const context = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
            try {
                for (const { resourceRef, name } of secrets) {
                    expect(await readSavedSecretReferenceInContext(context, resourceRef)).toMatchObject({ ok: true, value: name });
                }
            } finally { context.dispose(); }
        };
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            setRuntimeFetch((input, init) => new URL(String(input)).pathname === '/v1/account/saved-secrets/resources/envelope-census'
                ? Promise.resolve(Response.json({ error: 'internal' }, { status: 503 }))
                : homeFetch(input, init));
            try {
                await toggle(true, { refusesFirst: true });
                expect(migrations).toEqual([]);
                expect(alert).toHaveBeenLastCalledWith('common.error', expect.stringContaining('settingsAccount.encryptionUpdateFailed'));
            } finally {
                setRuntimeFetch(homeFetch);
            }

            await toggle(true, { inspectReview: async summary => {
                expect(summary).toContain('Secret reader');
                expect(summary).toContain('Secret Team');
                expect(summary).toContain('Team-only reader');
                expect(summary).not.toContain('New Team reader');
                await db.teamMembership.create({ data: { teamId: team.id, accountId: newMember.accountId, role: 'member' } });
            } });
            expect(migrations).toEqual([400]);
            expect(alert).toHaveBeenCalledWith('common.error', expect.stringContaining('settingsAccount.encryptionInventoryChanged'));

            expect(await db.savedSecretResourceKeyEnvelope.count({
                where: { resourceId: { in: secrets.map(secret => secret.resourceId) } },
            })).toBe(0);
            await toggle(true, { inspectReview: async summary => {
                expect(summary).toContain('New Team reader');
            } });
            expect(migrations).toEqual([400, 200]);
            const [direct, forTeam] = secrets;
            for (const [secret, recipients] of [
                [direct!, [accountId, reader.accountId]], [forTeam!, [accountId, teamReader.accountId, newMember.accountId]],
            ] as const) {
                const resource = await db.savedSecretResource.findUniqueOrThrow({ where: { id: secret.resourceId },
                    select: { encryptionMode: true, keyEnvelopes: { select: { recipientAccountId: true } } } });
                expect(resource.encryptionMode).toBe('e2ee');
                expect(resource.keyEnvelopes.map(envelope => envelope.recipientAccountId).sort()).toEqual([...recipients].sort());
            }
            await readOwnerSecrets();
            await toggle(false);
            expect(migrations).toEqual([400, 200, 200]);
            await readOwnerSecrets();
            expect(await db.savedSecretResourceKeyEnvelope.count({
                where: { resourceId: { in: secrets.map(secret => secret.resourceId) } },
            })).toBe(0);
        });
    }, 'plain-created');
}, 45_000);

it('names the Document audience before preparation, cancels cleanly, and asks again with the changed audience on retry', async () => {
    await withCurrentAccount(async fixture => {
        const { accountId } = fixture.scope;
        const artifactId = randomUUID();
        const blobId = randomUUID();
        const bytes = Buffer.from('Field notes');
        const { uploadArtifactContent } = await import('@/sync/api/artifacts/apiArtifacts');
        const created = await uploadArtifactContent(fixture.credentials, {
            kind: 'create', artifactId, blobId, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ kind: 'prompt_doc.v2', title: 'Field guide' }),
            body: encodePlainArtifactStoredContent({ body: { blobId, mime: 'text/plain', sizeBytes: bytes.length,
                sha256: createHash('sha256').update(bytes).digest('hex') } }),
        }, { t: 'plain', v: bytes.toString('base64') }, { request: fixture.request });
        expect(created.status, await created.clone().text()).toBe(200);

        const createNamedReader = async (name: string) => {
            const reader = await createRotatedE2eeAccount();
            await db.account.update({ where: { id: reader.accountId }, data: { name } });
            return reader.accountId;
        };
        const laterArtifactId = randomUUID();
        const laterArtifact = await fixture.request('/v1/artifacts', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: laterArtifactId,
                header: encodePlainArtifactStoredContent({ kind: 'prompt_doc.v2', title: 'Field guide appendix' }),
                body: encodePlainArtifactStoredContent({ body: 'More field notes' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER }) });
        expect(laterArtifact.status, await laterArtifact.clone().text()).toBe(200);
        const pending = await db.account.create({ data: {
            ...createSignedAccountContentBinding(), name: 'Gail', encryptionMode: 'e2ee',
        } });
        const anna = await createNamedReader('Anna');
        const ben = await createNamedReader('Ben');
        const member = await createNamedReader('Cam');
        await db.team.create({ data: { name: 'Colleagues', memberships: { create: [
            { accountId, role: 'owner' }, { accountId: anna, role: 'member' }, { accountId: ben, role: 'member' },
            { accountId: pending.id, role: 'member' },
        ] } } });
        const design = await db.team.create({ data: { name: 'Design', memberships: { create: [
            { accountId, role: 'owner' }, { accountId: member, role: 'member' },
        ] } } });
        const shareWith = (reader: string) => db.artifactGrant.create({ data: {
            artifactId, principalKind: 'account', accountId: reader, accessLevel: 'view', createdByAccountId: accountId,
        } });
        await shareWith(anna);
        await db.artifactGrant.create({ data: {
            artifactId: laterArtifactId, principalKind: 'account', accountId: pending.id, accessLevel: 'view', createdByAccountId: accountId,
        } });
        await db.artifactGrant.create({ data: {
            artifactId, principalKind: 'team', teamId: design.id, accessLevel: 'view', createdByAccountId: accountId,
        } });
        const readShareRecord = () => db.userKVStore.findUnique({ where: {
            accountId_key: { accountId, key: buildItemSharesKvKeyV1('artifact') },
        } });
        const recipients = () => db.artifactKeyEnvelope.findMany({ where: { artifactId }, select: { recipientAccountId: true } });
        const inspectAudience = (summary: string | undefined) => {
            expect(summary).toContain('Anna');
            expect(summary).toContain('Design');
            expect(summary).toContain('Cam');
            expect(summary).toContain('Gail');
        };
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            const countStagedUploads = () => db.uploadedFile.count({ where: {
                accountId, reuseKey: { startsWith: artifactBlobConversionUploadPrefix },
            } });
            await toggle(true, { approve: false, inspectReview: async summary => {
                inspectAudience(summary);
                expect(await countStagedUploads()).toBe(0);
            } });
            expect(migrations).toEqual([]);
            expect(await countStagedUploads()).toBe(0);
            expect(await readShareRecord()).toBeNull();
            expect(await recipients()).toEqual([]);

            await toggle(true, { inspectReview: async summary => {
                inspectAudience(summary);
                expect(summary).not.toContain('Ben');
                await shareWith(ben);
            } });
            expect(migrations).toEqual([400]);
            expect(alert).toHaveBeenCalledWith('common.error', expect.stringContaining('settingsAccount.encryptionInventoryChanged'));
            expect(await recipients()).toEqual([]);
            const { decodeAccountStoredJsonContent } = await import('@/sync/encryption/accountStoredJsonContent');
            const placeholder = await readShareRecord();
            expect(placeholder?.value && await decodeAccountStoredJsonContent({
                encoded: encodeBase64(placeholder.value, 'base64'), expectedMode: 'plain', encryption: null,
            })).toEqual(emptyItemSharesV1('artifact'));

            const more = ['Devi', 'Eli', 'Fran'];
            const moreReaderIds = await Promise.all(more.map(createNamedReader));
            await db.teamMembership.createMany({ data: moreReaderIds.map(accountId => ({ teamId: design.id, accountId, role: 'member' })) });
            for (const id of moreReaderIds) await shareWith(id);

            await toggle(true, { inspectReview: async summary => {
                expect(summary).toContain('encryptionKeepAccessPeople(count=7)');
                expect(summary).toContain('encryptionKeepAccessTeams(count=1)');
                const card = await openQuestion();
                try {
                    expect(card.getTextContent()).not.toContain('Ben');
                    await card.pressByTestIdAsync('settings-account-encryption-keep-access-names');
                    const names = card.getTextContent();
                    for (const name of ['Anna', 'Ben', 'Cam', 'Design', 'Gail', ...more]) expect(names).toContain(name);
                } finally { await card.unmount(); }
            } });
            expect(migrations).toEqual([400, 200]);
            expect((await recipients()).map(({ recipientAccountId }) => recipientAccountId).sort())
                .toEqual([anna, ben, member, ...moreReaderIds].sort());
            expect(await db.artifactKeyEnvelope.count({ where: { artifactId: laterArtifactId, recipientAccountId: pending.id } })).toBe(0);
        });
    }, 'plain-created');
});

it('keeps returned editions through repeated Account encryption switches', async () => {
    const { mkdtemp, rm, unlink, writeFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { createCredentialedAccountArtifactStore } = await import('../../../../../cli/src/api/artifacts/accountArtifactStore');
    const { runWithServerHttpBaseUrl } = await import('../../../../../cli/src/api/client/serverHttpBaseUrl');
    const { publishArtifactFromWorkspaceFile } = await import('../../../../../cli/src/session/actions/publishArtifactFromWorkspaceFile');
    const { keepReportFiles } = await import('../../../../../cli/src/session/services/keepReportFiles');
    const { openArtifactStoredContentBytes, storePlainArtifactDbBytes } = await import('../../../../../server/sources/app/artifacts/artifactStoredContent');
    const { openArtifactBlobBytes } = await import('../../../../../server/sources/app/artifacts/artifactBlobService');
    const { isPlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
    const { fetchArtifactRevisionHeaders, fetchArtifacts } = await import('@/sync/api/artifacts/apiArtifacts');
    const { readArtifactViewThroughAction } = await import('@/sync/ops/actions/defaultActionExecutor');
    const { readArtifactPicture } = await import('@/components/artifacts/readArtifactPicture');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    type Deliverable = import('@happier-dev/protocol/sessions/relations/workerUpdateV1').WorkerDeliverableReferenceV1;
    const directory = await mkdtemp(join(tmpdir(), 'happier-returned-editions-'));
    const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    terminalHomeUrl ??= await app.listen({ host: '127.0.0.1', port: 0 });
    try {
        await runWithServerHttpBaseUrl(terminalHomeUrl, () => withCurrentAccount(async fixture => {
            const { scope } = fixture;
            const { serverId, accountId } = scope;
            const savedCredentials = async () => {
                const credentials = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId });
                if (!credentials || !isLegacyAuthCredentials(credentials)) throw new Error('Expected device recovery custody');
                return credentials;
            };
            const stored = (credentials: AuthCredentials, mode: 'plain' | 'e2ee') => {
                if (mode === 'plain') return { token: credentials.token, encryption: null };
                if (!isLegacyAuthCredentials(credentials)) throw new Error('Expected a recovery sign-in');
                return { token: credentials.token, encryption: { type: 'legacy' as const,
                    secret: decodeBase64(credentials.secret, 'base64url'),
                    ...(credentials.recoveryLocator ? { recoveryLocator: decodeBase64(credentials.recoveryLocator, 'base64url') } : {}),
                    ...(credentials.legacyContentKey ? { legacyContentKey: decodeBase64(credentials.legacyContentKey, 'base64url') } : {}) } };
            };
            const terminal = (credentials: AuthCredentials, mode: 'plain' | 'e2ee') =>
                createCredentialedAccountArtifactStore(stored(credentials, mode), { serverIdentityId: homeId });
            type Store = ReturnType<typeof terminal>;
            const builders = [
                { extension: 'html', bytes: (marker: string) => Buffer.from('<!doctype html><h1>' + marker + '</h1>') },
                { extension: 'png', bytes: (marker: string) => {
                    // A fixture PNG with an ancillary text chunk so the versions differ in their stored bytes.
                    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0bsAAAAASUVORK5CYII=', 'base64');
                    const chunk = Buffer.from('tEXtComment\0' + marker);
                    let crc = 0xffffffff;
                    for (const byte of chunk) {
                        crc ^= byte;
                        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
                    }
                    const length = Buffer.alloc(4);
                    length.writeUInt32BE(chunk.length - 4);
                    const checksum = Buffer.alloc(4);
                    checksum.writeUInt32BE((~crc) >>> 0);
                    return Buffer.concat([image.subarray(0, -12), length, chunk, checksum, image.subarray(-12)]);
                } },
                { extension: 'md', bytes: (marker: string) => Buffer.from('# ' + marker) },
            ];
            const keep = async (store: Store, identity: { sessionId: string; machineId: string; runId?: string },
                by: { kind: 'session' | 'execution_run'; id: string }, eventId: string, deliverables: Deliverable[]) => {
                const kept = await keepReportFiles({
                    report: { deliverables }, by, forSessionId: identity.sessionId, eventId, recordReturn: store.recordReturn,
                    publishItem: async () => { throw new Error('Unexpected returned item'); },
                    publish: (input, returnPublication, signal) => publishArtifactFromWorkspaceFile({
                        caller: { ...identity, directory }, store, input, returnPublication, signal,
                    }),
                });
                return kept.report.deliverables;
            };
            const publish = async (store: Store, phase: string) => {
                const output = [];
                for (const kind of ['session', 'execution_run'] as const) {
                    const identity = { sessionId: randomUUID(), machineId: randomUUID(), ...(kind === 'execution_run' ? { runId: randomUUID() } : {}) };
                    const by = { kind, id: identity.runId ?? identity.sessionId };
                    const eventId = randomUUID();
                    const files = builders.map(({ extension, bytes }) => {
                        const name = `private-file-${phase}-${kind}.${extension}`;
                        const title = `private title ${phase} ${kind} ${extension}`;
                        const markers = [1, 2].map(edition => `private-content-${phase}-${kind}-${extension}-${edition}`);
                        return { name, title, markers, extension, editions: markers.map(bytes) };
                    });
                    const deliverables = files.map(({ name, title }) => ({ kind: 'workspace_file' as const, sessionId: identity.sessionId, path: name, title }));
                    for (const file of files) await writeFile(join(directory, file.name), file.editions[0]!);
                    const returned = await keep(store, identity, by, eventId, deliverables);
                    const artifactIds: string[] = [];
                    const originalReturns = [];
                    for (const [index, file] of files.entries()) {
                        const result = returned[index];
                        if (result?.kind !== 'artifact') throw new Error(`Could not keep ${phase} ${kind} ${file.extension}: ${result?.kind === 'workspace_file' ? result.notKept?.code : result?.kind}`);
                        expect(result.bodyVersion).toBe(1);
                        const head = await store.read(result.artifactId);
                        if (!head) throw new Error('Kept Artifact is unavailable');
                        expect(head.provenance?.returned).toMatchObject({ v: 1, at: expect.any(Number), by, forSessionId: identity.sessionId });
                        originalReturns.push(head.provenance?.returned);
                        const bytes = file.editions[1]!;
                        const update = await store.update({ artifactId: result.artifactId, expectedRevision: head.revision, header: head.header,
                            ...(file.extension === 'png' ? { binary: { bytes, mime: 'image/png' } } : { body: bytes.toString() }) });
                        expect(update).toMatchObject({ ok: true, revision: { bodyVersion: 2 } });
                        await unlink(join(directory, file.name));
                        artifactIds.push(result.artifactId);
                    }
                    const updated = await keep(store, identity, by, randomUUID(), artifactIds.map(artifactId => ({ kind: 'artifact', artifactId, bodyVersion: 2 })));
                    expect(updated).toMatchObject(artifactIds.map(artifactId => ({ kind: 'artifact', artifactId, bodyVersion: 2 })));
                    const recordedReturns = await Promise.all(artifactIds.map(async id => (await store.read(id))?.provenance?.returned));
                    expect(recordedReturns).toMatchObject(artifactIds.map(() => ({
                        v: 1, at: expect.any(Number), by, forSessionId: identity.sessionId, bodyVersion: 2,
                    })));
                    output.push({ identity, eventId, by, files, deliverables, artifactIds, originalReturns, recordedReturns });
                }
                return output;
            };
            type Reports = Awaited<ReturnType<typeof publish>>;
            const reopen = async (store: Store, reports: Reports, stage: string,
                detailsAbsentIds: ReadonlySet<string> = new Set()) => {
                const signal = new AbortController().signal;
                const lifetime = captureActiveServerAccountScopeLifetime();
                if (!lifetime) throw new Error('Expected an active App Account');
                for (const { identity, files, artifactIds, originalReturns, recordedReturns } of reports) {
                    for (const [index, file] of files.entries()) {
                        const artifactId = artifactIds[index]!;
                        for (const bodyVersion of [1, 2]) {
                            const label = `${stage} ${file.name} v${bodyVersion}`;
                            const bytes = file.editions[bodyVersion - 1]!;
                            const returned = (bodyVersion === 1 ? originalReturns : recordedReturns)[index];
                            const source = { ...identity, path: file.name };
                            const cli = await store.readRevisionContent(artifactId, { bodyVersion }).catch(error => ({ refusal: error.code ?? error.name }));
                            const cliArtifact = cli && 'artifact' in cli ? cli.artifact : undefined;
                            expect.soft(cliArtifact, `CLI ${label}`).toMatchObject({ header: { title: file.title }, revision: { bodyVersion },
                                ...(detailsAbsentIds.has(artifactId) ? {} : { provenance: { source, returned } }),
                                ...(file.extension === 'png' ? {} : { body: bytes.toString() }) });
                            if (detailsAbsentIds.has(artifactId)) expect.soft(cliArtifact?.provenance, `CLI details ${label}`).toBeUndefined();
                            if (file.extension === 'png') {
                                expect.soft(cli && 'bytes' in cli && cli.bytes ? digest(cli.bytes) : null,
                                    `CLI PNG bytes ${label}`).toBe(digest(bytes));
                            }
                            const appView = await readArtifactViewThroughAction(artifactId, scope, signal, { bodyVersion })
                                .catch(error => ({ refusal: error.code ?? error.name }));
                            expect.soft(appView, `App ${label}`).toMatchObject({ artifact: { isDecrypted: true, bodyVersion,
                                rawHeader: { title: file.title },
                                ...(detailsAbsentIds.has(artifactId) ? {} : { provenance: { source, returned } }),
                                ...(file.extension === 'png' ? {} : { body: bytes.toString() }) } });
                            if (detailsAbsentIds.has(artifactId)) expect.soft(appView && 'artifact' in appView ? appView.artifact.provenance : undefined,
                                `App details ${label}`).toBeFalsy();
                            if (file.extension === 'png') {
                                expect.soft(appView && 'binaryBytes' in appView && appView.binaryBytes ? digest(appView.binaryBytes) : null,
                                    `App PNG bytes ${label}`).toBe(digest(bytes));
                                const picture = await readArtifactPicture({ artifactId, bodyVersion }, lifetime, false, signal)
                                    .catch(error => ({ refusal: error.code ?? error.name }));
                                expect.soft(picture, `App picture reader ${label}`).toMatchObject({ mimeType: 'image/png' });
                            }
                        }
                    }
                }
            };
            const homeStorage = async (reports: Reports) => {
                const ids = reports.flatMap(report => report.artifactIds);
                const [heads, revisions, changes, blobs] = await Promise.all([
                    db.artifact.findMany({ where: { id: { in: ids } }, select: { id: true, dataEncryptionKey: true, header: true, body: true, provenance: true } }),
                    db.artifactRevision.findMany({ where: { artifactId: { in: ids } }, select: { artifactId: true, body: true, provenance: true } }),
                    db.accountChange.findMany({ where: { accountId }, select: { hint: true } }),
                    db.artifactBlob.findMany({ where: { artifactId: { in: ids } } }),
                ]);
                expect(heads).toHaveLength(ids.length);
                expect(revisions.length).toBeGreaterThanOrEqual(ids.length);
                expect(changes.length).toBeGreaterThan(0);
                expect(blobs).toHaveLength(reports.length * 2);
                return { heads, revisions, changes, blobs };
            };
            const assertSealed = async (reports: Reports, oldBlobs: Awaited<ReturnType<typeof homeStorage>>['blobs'] = []) => {
                const { heads, revisions, changes, blobs } = await homeStorage(reports);
                const markers = reports.flatMap(({ files }) => files.flatMap(file => [file.title, file.name, join(directory, file.name), ...file.markers]));
                const fields = [heads.flatMap(row => [row.header, row.body, row.provenance]),
                    revisions.flatMap(row => [row.body, row.provenance]), changes.map(row => Buffer.from(JSON.stringify(row.hint)))];
                expect(fields.slice(0, 2).flat().filter(bytes => bytes && isPlainArtifactStoredContent(bytes))).toEqual([]);
                const currentBytes = await Promise.all(blobs.map(blob => openArtifactBlobBytes(accountId, blob)));
                const displacedBytes = await Promise.all(oldBlobs
                    .filter(old => !blobs.some(blob => blob.storageKey === old.storageKey))
                    .map(blob => openArtifactBlobBytes(accountId, blob).catch(error => {
                        if (error.code === 'ENOENT') return null;
                        throw error;
                    })));
                for (const [index, buffers] of [...fields, currentBytes, displacedBytes].entries()) {
                    for (const marker of markers) {
                        expect.soft(buffers.some(bytes => bytes && Buffer.from(bytes).includes(marker)),
                            `cleartext marker in ${['head', 'revision', 'change', 'active blob', 'displaced blob'][index]}`).toBe(false);
                    }
                }
                expect(blobs.every(blob => blob.encryptionMode === 'e2ee')).toBe(true);
            };
            const plain = terminal(fixture.credentials, 'plain');
            const before = await publish(plain, 'before-switch');
            const legacyDetailsIds = new Set<string>([before[0]!.artifactIds[0]!]);
            const legacyPlainId = before[0]!.artifactIds[0]!;
            const legacyPlain = decodeBase64(encodePlainArtifactStoredContent({ savedBy: { kind: 'person', accountId } }));
            await db.artifact.update({ where: { id: legacyPlainId }, data: {
                provenance: storePlainArtifactDbBytes({ accountId, artifactId: legacyPlainId, field: 'provenance', content: legacyPlain }),
            } });
            await db.artifactRevision.update({ where: { artifactId_bodyVersion: { artifactId: legacyPlainId, bodyVersion: 1 } }, data: {
                provenance: storePlainArtifactDbBytes({ accountId, artifactId: legacyPlainId, field: 'provenance', content: legacyPlain }),
            } });
            const plainStorage = await homeStorage(before);
            const plainBlobs = plainStorage.blobs;
            const sample = before[0]!.files[0]!;
            const plainHead = plainStorage.heads.find(row => row.id === before[0]!.artifactIds[0])!;
            const plainRevision = plainStorage.revisions.find(row => row.artifactId === plainHead.id)!;
            const plainContent = { accountId, artifactId: plainHead.id, mode: 'plain' as const, dataEncryptionKey: plainHead.dataEncryptionKey };
            const plainHeader = openArtifactStoredContentBytes({ ...plainContent, field: 'header', content: plainHead.header });
            const plainBody = openArtifactStoredContentBytes({ ...plainContent, field: 'body', content: plainRevision.body });
            expect(plainHeader && Buffer.from(plainHeader).includes(sample.title)).toBe(true);
            expect(plainBody && Buffer.from(plainBody).includes(sample.markers[0]!)).toBe(true);
            const plainBlobBytes = await Promise.all(plainBlobs.map(blob => openArtifactBlobBytes(accountId, blob)));
            expect(plainBlobBytes.some(bytes => Buffer.from(bytes).includes(before[0]!.files[1]!.markers[0]!))).toBe(true);
            await reopen(plain, before, 'Plain baseline', legacyDetailsIds);
            const returnedIds = new Set(before.flatMap(report => report.artifactIds));
            const readLastEdits = async (credentials: AuthCredentials) => (await fetchArtifacts(credentials, {
                serverId, browserListed: true, fresh: true,
            })).filter(({ id }) => returnedIds.has(id)).map(({ id, updatedAt, headerVersion, bodyVersion }) =>
                ({ id, updatedAt, headerVersion, bodyVersion }));
            const readHistory = (credentials: AuthCredentials) => Promise.all(Array.from(returnedIds, async id => {
                const { revisions } = await fetchArtifactRevisionHeaders(credentials, id, { serverId });
                return { id, revisions: revisions.map(({ bodyVersion, createdAt }) => ({ bodyVersion, createdAt })) };
            }));
            const lastEdits = await readLastEdits(fixture.credentials);
            const history = await readHistory(fixture.credentials);
            expect(history.every(({ revisions }) => revisions.length === 1)).toBe(true);
            expect(new Set(lastEdits.map(({ id }) => id))).toEqual(returnedIds);
            expect(new Set(lastEdits.map(({ updatedAt }) => updatedAt)).size).toBeGreaterThan(1);
            await withEncryptionSettings(fixture, async (toggle) => {
                for (const [index, enabled] of [true, false, true, false].entries()) {
                    await toggle(enabled);
                    expect(migrations).toEqual(Array(index + 1).fill(200));
                    const mode = enabled ? 'e2ee' : 'plain';
                    const credentials = await savedCredentials();
                    const stage = `after switch ${index + 1} to ${mode}`;
                    expect.soft(await readLastEdits(credentials), `List and head revision ${stage}`).toEqual(lastEdits.map(row =>
                        ({ ...row, headerVersion: row.headerVersion + index + 1 })));
                    expect.soft(await readHistory(credentials), `History ${stage}`).toEqual(history);
                    if (enabled && index === 0) {
                        const legacyEncryptedId = before[0]!.artifactIds[1]!;
                        const legacyEncrypted = Buffer.from(encodeBase64(new TextEncoder().encode(JSON.stringify({ details: {
                            savedBy: { kind: 'person', accountId },
                        } }))), 'base64');
                        const { updatedAt } = await db.artifact.findUniqueOrThrow({ where: { id: legacyEncryptedId }, select: { updatedAt: true } });
                        await db.artifact.update({ where: { id: legacyEncryptedId }, data: { provenance: legacyEncrypted, updatedAt } });
                        await db.artifactRevision.update({ where: { artifactId_bodyVersion: { artifactId: legacyEncryptedId, bodyVersion: 1 } }, data: {
                            provenance: legacyEncrypted,
                        } });
                        legacyDetailsIds.add(legacyEncryptedId);
                    }
                    await reopen(terminal(credentials, mode), before, stage, legacyDetailsIds);
                    if (enabled) await assertSealed(before, index === 0 ? plainBlobs : []);
                    else expect((await homeStorage(before)).blobs.every(blob => blob.encryptionMode === 'plain')).toBe(true);
                }
            });
        }, 'plain-created'));
    } finally { await rm(directory, { recursive: true, force: true }); }
}, 90_000);

it('turns encryption on, off and on again for an unencrypted Account with a saved Workflow of its own', async () => {
    await withCurrentAccount(async fixture => {
        const artifactId = randomUUID();
        const header = encodePlainArtifactStoredContent({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, title: 'Nightly check' });
        const body = encodePlainArtifactStoredContent({ body: '{}' });
        const created = await fixture.request('/v1/artifacts', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: artifactId, header, body, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER }) });
        expect(created.status, await created.clone().text()).toBe(200);
        const readTag = async () => (await db.artifact.findUniqueOrThrow({ where: { id: artifactId }, select: { dataEncryptionKey: true } })).dataEncryptionKey[0];
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            await toggle(true);
            expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200]);
            // The owner's own copy proves later that they saved this Workflow themselves.
            expect(await readTag()).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
            await toggle(false);
            expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200, 200]);
            const plain = await fixture.request(`/v1/artifacts/${artifactId}`);
            expect(await plain.json()).toMatchObject({ dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header, body });
            await toggle(true);
            expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200, 200, 200]);
            expect(await readTag()).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
        });
    }, 'plain-created');
});

it('lets a Plain Account turn encryption on where turning it off is not allowed, says so first, and refuses the way back', async () => {
    const optOut = process.env.HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT;
    process.env.HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT = '0';
    deleteServerFeaturesSnapshot();
    try {
        await withCurrentAccount(async fixture => {
            const { accountId } = fixture.scope;
            const mode = async () => (await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { encryptionMode: true } })).encryptionMode;
            await withEncryptionSettings(fixture, async (toggle, _alert, screen) => {
                await toggle(true, { inspectReview: summary => {
                    expect(summary).toContain('settingsAccount.encryptionStaysOnHere');
                    expect(migrations).toEqual([]);
                } });
                expect(migrations).toEqual([200]);
                expect(await mode()).toBe('e2ee');
                // The row says what happened until the person leaves; the next visit has no switch, as below.
                await vi.waitFor(() => expect(screen.findAllByTestId('settings-account-encryption-mode-switch')
                    .find(node => typeof node.props.onValueChange === 'function')?.props).toMatchObject({ value: true, disabled: true }));
                expect(screen.getTextContent()).toContain('settingsAccount.encryptionStaysOnHere');
            });
        }, 'plain-created');
        migrations.length = 0;
        await withCurrentAccount(async fixture => {
            const { accountId, serverId } = fixture.scope;
            await withEncryptionSettings(fixture, async (_toggle, _alert, screen) => {
                expect(screen.findAllByTestId('settings-account-encryption-mode-switch')).toHaveLength(0);
                const executor = createDefaultActionExecutor({ presentUserActionConfirmation: async () => true });
                expect(await executor.execute('settings.invoke', { anchor: 'account.encryptionMode',
                    input: { kind: 'account_encryption_mode_convert', toMode: 'plain' } },
                { serverId, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } }))
                    .toMatchObject({ ok: true, result: { status: 'unavailable', reason: 'feature_disabled' } });
            });
            expect(migrations).toEqual([]);
            expect((await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { encryptionMode: true } })).encryptionMode).toBe('e2ee');
        });
    } finally {
        if (optOut === undefined) delete process.env.HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT;
        else process.env.HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT = optOut;
        deleteServerFeaturesSnapshot();
    }
});

async function createEnrolledComputerFixture(accountId: string) {
    return db.machine.create({ data: {
        id: randomUUID(), installationId: randomUUID(), accountId, metadataVersion: 1,
        metadata: encodePlainMachineStoredContent({ host: 'build', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
        dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
    } });
}

it.each(['Full', 'Restricted', 'Team', 'Group', 'other device', 'off and on again', 'not registered'] as const)(
    'continues a Machine share made before turning encryption on (%s)', async scenario => {
        await withCurrentAccount(async fixture => {
            const { scope } = fixture;
            const machine = await createEnrolledComputerFixture(scope.accountId);
            const guest = await createRotatedE2eeAccount();
            await makeShareEligibleForTest(scope.accountId, guest.accountId);
            const principal = await (async () => {
                if (scenario !== 'Team' && scenario !== 'Group') return { kind: 'account', accountId: guest.accountId } as const;
                const team = await db.team.create({ data: { name: 'Build Team' } });
                await db.teamMembership.create({ data: { teamId: team.id, accountId: scope.accountId, role: 'owner' } });
                const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: guest.accountId, role: 'member' } });
                if (scenario === 'Team') return { kind: 'team', teamId: team.id } as const;
                const group = await db.teamGroup.create({ data: { teamId: team.id, name: 'Build Group' } });
                await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id,
                    teamMembershipId: member.id, nativeContribution: true } });
                return { kind: 'group', teamId: team.id, groupId: group.id } as const;
            })();
            const accessPath = `/v1/machines/${machine.id}/access`;
            const envelopePath = `/v1/machines/${machine.id}/data-key-envelopes`;
            const envelopes = () => db.machineKeyEnvelope.findMany({ where: { machineId: machine.id },
                select: { recipientAccountId: true } });
            const accessClass = scenario === 'Restricted' ? 'restricted' : 'full';
            const readGuestAccess = async (accountId: string) => {
                const token = await serverAuth.createToken(accountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
                const access = await homeFetch(new URL(`${accessPath}?includeAccessClass=1`, homeUrl), { headers: { authorization: `Bearer ${token}` } });
                return access.json();
            };
            const refreshAndCheck = async (serverId: string) => {
                const beforeRefresh = homeRequests.length;
                await sync.refreshMachines({ serverId, machineId: machine.id });
                await vi.waitFor(() => expect(homeRequests.slice(beforeRefresh)).toContain(`GET ${envelopePath} 200`), { timeout: 5000 });
                await vi.waitFor(async () => expect(await envelopes()).toEqual([{ recipientAccountId: guest.accountId }]), { timeout: 5000 });
                expect(await readGuestAccess(guest.accountId)).toMatchObject({ access: { accessState: 'ready', effectiveAccessClass: accessClass } });
            };

            if (scenario === 'Full') await db.machine.update({ where: { id: machine.id }, data: { active: true } });
            await expect(executeMachineAccessHttpAction({ scope, actionId: MACHINE_ACCESS_GRANT_SET_ACTION_ID_V1,
                input: { serverId: scope.serverId, machineId: machine.id, principal, level: 'view', accessClass },
            })).resolves.toMatchObject({ kind: 'saved', grant: { principal } });
            expect(await envelopes()).toEqual([]);
            if (scenario === 'not registered') await db.machine.update({ where: { id: machine.id }, data: { installationId: null } });

            const homeOnly = scenario === 'Full' ? await createRotatedE2eeAccount() : null;
            if (homeOnly) await makeShareEligibleForTest(scope.accountId, homeOnly.accountId);
            if (scenario === 'other device') {
                // The first App closes before it can read the recipient census.
                setRuntimeFetch((input, init) => new URL(String(input)).pathname === envelopePath
                    ? Promise.resolve(new Response(null, { status: 503 })) : homeFetch(input, init));
            }
            try {
                await withEncryptionSettings(fixture, async (toggle, alert) => {
                    await toggle(true);
                    expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200]);
                    if (scenario === 'other device' || scenario === 'not registered') return;
                    if (homeOnly) {
                        const granted = await fixture.request(accessPath, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ principal: { kind: 'account', accountId: homeOnly.accountId }, level: 'view' }) });
                        expect(await granted.json()).toMatchObject({ kind: 'saved', readiness: 'key_pending' });
                    }
                    await refreshAndCheck(scope.serverId);
                    if (homeOnly) {
                        expect(await readGuestAccess(homeOnly.accountId)).toMatchObject({ access: { accessState: 'key_pending' } });
                    }
                    if (scenario === 'off and on again') {
                        const readGuestEnvelope = () => db.machineKeyEnvelope.findUniqueOrThrow({
                            where: { machineId_recipientAccountId: { machineId: machine.id, recipientAccountId: guest.accountId } },
                            select: { machineOwnerEnvelopeFingerprint: true },
                        });
                        const first = await readGuestEnvelope();
                        await toggle(false);
                        expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200, 200]);
                        const plain = await db.machine.findUniqueOrThrow({ where: { id: machine.id }, select: { dataEncryptionKey: true } });
                        expect(plain.dataEncryptionKey).toEqual(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER));
                        await toggle(true);
                        expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200, 200, 200]);
                        await refreshAndCheck(scope.serverId);
                        expect((await readGuestEnvelope()).machineOwnerEnvelopeFingerprint).not.toBe(first.machineOwnerEnvelopeFingerprint);
                    }
                });
            } finally {
                setRuntimeFetch(homeFetch);
            }
            if (scenario === 'other device') {
                expect(await envelopes()).toEqual([]);
                if (!isLegacyAuthCredentials(fixture.credentials)) throw new Error('Expected the original Recovery Key');
                const secret = decodeBase64(fixture.credentials.secret, 'base64url');
                try {
                    const { token } = await authGetTokenAtEndpoint({ endpointUrl: homeUrl, serverId: scope.serverId,
                        serverIdentityId: homeId, expectedAccountId: scope.accountId, requireExistingAccount: true, secret });
                    const reopened = await restoreServerAccountForTest({ serverUrl: homeUrl, serverIdentityId: homeId,
                        accountId: scope.accountId, credentials: withAccountE2eeCustody({ token, secret: fixture.credentials.secret }, 'active'),
                        request: homeFetch, configureSocket: configureConnectedServerSocketBoundaryWithoutInitialCurrentness });
                    try { await refreshAndCheck(reopened.serverId); } finally { await reopened.dispose(); }
                } finally {
                    secret.fill(0);
                }
            }
        }, 'plain-created');
    });

/** A readable Account and one computer its Home provides, with the page open. The Home's worker, which deletes it at the provider, is `settle`. */
async function withHomeComputer(run: (view: Readonly<{
    press: (question?: Readonly<{ approve?: boolean; inspectReview?: (summary: string | undefined, confirmLabel: unknown) => void | Promise<void> }>) => Promise<{ work: Promise<void> }>;
    add: (name: string) => Promise<string>; addWorkingSessions: (name: string, id?: string, path?: string) => Promise<void>;
    turnOff: () => Promise<void>; screen: Awaited<ReturnType<typeof renderSettingsView>>;
    alert: MockInstance<typeof Modal.alertAsync>; confirm: MockInstance<typeof Modal.confirm>;
    row: (id?: string) => Promise<{ desired: string; allocation: string }>; settle: (ids?: readonly string[]) => Promise<void>; mode: () => Promise<string>;
    first: string; accountId: string; teamId?: string; request: CurrentAccount['request'];
}>) => Promise<void>, teamPays = false, lifecycle?: Readonly<{
    beforeOpen?: (fixture: CurrentAccount) => Promise<void>;
    afterClose?: (fixture: CurrentAccount) => Promise<void>;
}>) {
    await withCurrentAccount(async fixture => {
        await lifecycle?.beforeOpen?.(fixture);
        const { accountId, serverId } = fixture.scope;
        const presetId = randomUUID();
        const provider = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
        const team = teamPays ? await db.team.create({ data: { name: 'Build Team', memberships: { create: { accountId, role: 'member' } } } }) : null;
        const chosen = { v: 1, name: 'Build box', funding: { kind: 'home', size: 'small', ...(team ? { teamId: team.id } : {}) } };
        const stored = (v: object) => ({ contentEncryptionMode: 'plain', recipients: [], content: { t: 'plain', v } });
        // What the Home keeps of a computer it made: the provider it chose and the computer there.
        const launch = (name: string) => stored({ ...chosen, launch: { provider, schemaVersion: 1, name, choices: {} },
            nativeResult: { kind: 'bound', resource: { contributionRef: provider, schemaVersion: 1, value: { sandboxId: `sandbox-${name}` } } } });
        await db.managedMachinePreset.create({ data: { id: presetId, homeId, custodianAccountId: accountId, name: '', launch: stored(chosen) } });
        const add = async (name: string) => (await db.managedMachine.create({ data: { id: randomUUID(), homeId, custodianAccountId: accountId, presetId, presetRevision: 0, launch: launch(name),
            admittedActionRequestId: randomUUID(), admittedInput: { enrollmentAccountId: accountId }, allocation: 'bound', desired: 'start', desiredWhen: 'now',
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } })).id;
        const first = await add('Build box');
        const addWorkingSessions = async (name: string, id = first, path = '/home/test') => {
            const machine = await createEnrolledComputerFixture(accountId);
            await db.managedMachine.update({ where: { id }, data: { enrolledMachineId: machine.id } });
            const sessions = [{ name, status: 'in_progress' }, { name: 'Finished work', status: 'completed' }] as const;
            await act(async () => storage.setState(state => ({
                sessionListRowsByServerId: { ...state.sessionListRowsByServerId, [serverId]: {
                    ...state.sessionListRowsByServerId[serverId],
                    ...Object.fromEntries(sessions.map(session => {
                        const sessionId = randomUUID();
                        return [sessionId, createSessionListRenderableSessionFixture({ id: sessionId, active: true,
                            metadata: { path, machineId: machine.id, name: session.name }, latestTurnStatus: session.status })];
                    })),
                } },
            })));
        };
        const row = (id = first) => db.managedMachine.findUniqueOrThrow({ where: { id }, select: { desired: true, allocation: true } });
        await withEncryptionSettings(fixture, (toggle, alert, screen) => run({ screen, alert, add, addWorkingSessions, first, accountId, teamId: team?.id,
            request: fixture.request,
            press: async question => {
                let work: Promise<void> | undefined;
                await toggle(true, { ...question, running: started => { work = started; } });
                return { work: work! };
            }, turnOff: () => toggle(false), confirm: vi.mocked(Modal.confirm), row,
            settle: async (ids = [first]) => {
                await db.managedMachine.updateMany({ where: { id: { in: [...ids] } }, data: { allocation: 'confirmed-absent' } });
                await act(async () => { publishHomeAccountChange(serverId, ids.map(id => `managed-machine:${id}`)); });
            },
            mode: async () => (await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { encryptionMode: true } })).encryptionMode }));
        await lifecycle?.afterClose?.(fixture);
    }, 'plain-created');
}

/** What was asked about computers beside the switch's own question. */
const askedAgain = (confirm: MockInstance<typeof Modal.confirm>) => confirm.mock.calls.filter(([title]) => title === 'settingsAccount.encryptionCloudDeleteTitle');

it('says in the one question which cloud computers go, and one yes deletes them and turns encryption on', async () => {
    await withHomeComputer(async ({ press, turnOff, screen, alert, confirm, row, settle, mode }) => {
        const { work } = await press({ inspectReview: async (summary, confirmLabel) => {
            expect(await readQuestionBody()).toContain('Build box');
            expect(summary).toContain('settingsAccount.encryptionCloudDeleteMessage');
            expect(summary).not.toContain('managedMachines.dependencies.busySessions');
            expect(confirmLabel).toBe('settingsAccount.encryptionCloudDeleteConfirm');
            expect(migrations).toEqual([]);
        } });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Build box'), { timeout: 15_000 });
        await vi.waitFor(async () => expect(await row()).toMatchObject({ desired: 'delete' }));
        expect(migrations).toEqual([400]);
        expect(await mode()).toBe('plain');
        await settle();
        await act(async () => { await work; });
        expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([400, 200]);
        expect(await mode()).toBe('e2ee');
        expect(askedAgain(confirm)).toEqual([]);
        expect(screen.getTextContent()).not.toContain('Build box');
        // Back again: what this device sealed for itself opens again, and the computer that is gone is in nobody's way.
        await turnOff();
        expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([400, 200, 200]);
        expect(await mode()).toBe('plain');
    });
});

it.each(['cancelled', 'refused'] as const)('shows the Plain Account on reopen when the switch is %s after deletion', async outcome => {
    const prompt = vi.spyOn(Modal, 'prompt').mockResolvedValue(accountPassword);
    try {
        await withHomeComputer(async ({ press, alert, confirm, row, settle, mode }) => {
            const { work } = await press({ inspectReview: async () => expect(await readQuestionBody()).toContain('Build box') });
            await vi.waitFor(async () => expect(await row()).toMatchObject({ desired: 'delete' }), { timeout: 15_000 });
            expect(migrations).toEqual([400]);

            if (outcome === 'cancelled') {
                prompt.mockResolvedValueOnce(null);
            } else {
                setRuntimeFetch((input, init) => {
                    if (init?.method === 'POST' && new URL(String(input)).pathname === '/v1/account/encryption/migrate') {
                        return Promise.resolve(Response.json({ error: 'migration_too_large' }, { status: 413 }));
                    }
                    return homeFetch(input, init);
                });
            }
            try {
                await settle();
                await act(async () => { await work; });
            } finally {
                setRuntimeFetch(homeFetch);
            }

            expect(await row()).toMatchObject({ desired: 'delete', allocation: 'confirmed-absent' });
            expect(await mode()).toBe('plain');
            expect(migrations).toEqual([400]);
            expect(askedAgain(confirm)).toEqual([]);
            if (outcome === 'cancelled') {
                expect(prompt).toHaveBeenCalledTimes(2);
                expect(alert).not.toHaveBeenCalled();
            } else {
                expect(alert).toHaveBeenCalledWith('common.error', 'settingsAccount.encryptionRequestTooLarge');
            }
        }, false, {
            beforeOpen: async ({ scope: { accountId }, request }) => {
                if (outcome !== 'cancelled') return;
                const email = normalizeVerifiedEmail(`${accountId}@example.test`);
                if (!email) throw new Error('Expected the fixture email');
                await inTx(tx => upsertVerifiedMailboxEvidenceInTx(tx, { accountId, email }));
                installPasswordKdfWorkerBoundary();
                await db.accountIdentity.create({ data: { accountId, provider: 'email', providerUserId: email.normalizedEmail } });
                await db.accountPasswordCredential.create({ data: { accountId, credential: await preparePlainAccountPasswordEnroll(request, {
                    normalizedNativeEmail: email.normalizedEmail, newPassword: accountPassword,
                }) } });
            },
            afterClose: async fixture => {
                await withEncryptionSettings(fixture, async (toggle, alert, screen) => {
                    const control = () => screen.findAllByTestId('settings-account-encryption-mode-switch')
                        .find(node => typeof node.props.onValueChange === 'function');
                    await vi.waitFor(() => expect(control()?.props).toMatchObject({ disabled: false, value: false }));
                    expect(screen.getTextContent()).not.toContain('Build box');
                    await toggle(true, { inspectReview: async (_summary, confirmLabel) => {
                        expect(await readQuestionBody()).not.toContain('Build box');
                        expect(confirmLabel).toBe('settingsAccount.enableEncryptionConfirmTitle');
                    } });
                    expect(askedAgain(vi.mocked(Modal.confirm))).toEqual([]);
                    expect(alert).not.toHaveBeenCalled();
                    expect(migrations).toEqual([400, 200]);
                    expect(control()?.props.value).toBe(true);
                });
            },
        });
    } finally { prompt.mockRestore(); }
});

it('lists working Sessions from both cloud computers together', async () => {
    await withHomeComputer(async ({ press, add, addWorkingSessions, row }) => {
        const id = await add('Docs box');
        await addWorkingSessions('Build work');
        await addWorkingSessions('Docs work', id);
        const { work } = await press({ approve: false, inspectReview: async summary => {
            const body = await readQuestionBody();
            expect(body).toContain('Build box');
            expect(body).toContain('Docs box');
            const parts = summary?.split('\n\n') ?? [];
            const warnings = parts.filter(part => part.startsWith('managedMachines.dependencies.busySessions'));
            expect(warnings).toHaveLength(1);
            expect(warnings[0]).toContain('Build work');
            expect(warnings[0]).toContain('Docs work');
            expect(warnings[0]).not.toContain('Finished work');
        } });
        await act(async () => { await work; });
        expect(await row()).toMatchObject({ desired: 'start' });
    });
});

it('preserves a controller owner’s Team preset delegation when the Account turns encryption on', async () => {
    const poolsSetting = process.env.HAPPIER_FEATURE_MACHINES_POOLS__ENABLED;
    process.env.HAPPIER_FEATURE_MACHINES_POOLS__ENABLED = '1';
    onTestFinished(() => {
        if (poolsSetting === undefined) delete process.env.HAPPIER_FEATURE_MACHINES_POOLS__ENABLED;
        else process.env.HAPPIER_FEATURE_MACHINES_POOLS__ENABLED = poolsSetting;
    });
    await withCurrentAccount(async fixture => {
        const { scope } = fixture;
        const { accountId } = scope;
        const team = await db.team.create({ data: { name: 'Build Team', memberships: { create: { accountId, role: 'member' } } } });
        const controller = { machineId: randomUUID(), installationId: randomUUID() };
        await db.machine.create({ data: {
            id: controller.machineId, installationId: controller.installationId, accountId,
            metadataVersion: 1, metadata: encodePlainMachineStoredContent({ host: 'build', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
        } });
        const poolId = randomUUID();
        await db.machinePool.create({ data: { id: poolId, accountId, teamId: team.id, name: 'Build pool' } });
        const addPreset = async (target: typeof controller | string, delegated: boolean) => {
            const id = randomUUID();
            await db.managedMachinePreset.create({ data: {
                id, homeId, teamId: team.id, name: '', teamAcquireDelegated: delegated,
                ...(typeof target === 'string' ? {} : { controllerMachineId: target.machineId, controllerInstallationId: target.installationId }),
                launch: { contentEncryptionMode: 'plain', recipients: [],
                    ...(typeof target === 'string' ? { controllerPoolId: target } : {}), content: { t: 'plain', v: {
                    v: 1, name: 'Build box', launch: { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' },
                        schemaVersion: 1, name: 'Build box', choices: {} },
                } } },
            } });
            return id;
        };
        const presetId = await addPreset(controller, true);
        const pooledPresetId = await addPreset(poolId, true);
        // Made while this Account was encrypted: it stays encrypted, so the Plain Account can't open it.
        const encryptedPresetId = randomUUID();
        await db.managedMachinePreset.create({ data: {
            id: encryptedPresetId, homeId, teamId: team.id, name: '', teamAcquireDelegated: true,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            launch: { contentEncryptionMode: 'e2ee', recipients: [], content: { t: 'encrypted', c: encodeBase64(nacl.randomBytes(64)) } },
        } });
        await addPreset(controller, false);
        await addPreset({ machineId: randomUUID(), installationId: randomUUID() }, true);
        const { openItemShareRecord } = await import('@/sync/ops/teams/shareRecordTransport');
        const readRecord = async () => {
            const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
            try {
                const record = await openItemShareRecord(account, 'machine_preset');
                return record.mode === 'e2ee' ? (await record.store.read()).items : record.mode;
            } finally { account.dispose(); }
        };
        const expected = [presetId, pooledPresetId, encryptedPresetId].sort().map(id => ({
            id, audience: { accountIds: [], teamIds: [team.id], groupIds: [] },
        }));
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            expect(await readRecord()).toBe('plain');
            await toggle(true);
            expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200]);
            expect(await readRecord()).toEqual(expected);
            await toggle(false);
            expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200, 200]);
            expect(await readRecord()).toBe('plain');
            await toggle(true);
            expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200, 200, 200]);
            expect(await readRecord()).toEqual(expected);
        });

        const current = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: scope.serverId });
        if (!current || !isLegacyAuthCredentials(current)) throw new Error('Expected the active Recovery Key');
        const incumbent = decodeBase64(current.secret, 'base64url');
        const prepared = await prepareAccountRecoveryKeyRotation({
            request: fixture.request, accountId, homeId, homeOrigin: homeUrl, currentBackup: formatRecoveryKey(incumbent), password: null,
        });
        expect(await prepared.commit()).toBe(true);
        const recovery = parseRecoveryKey(prepared.backup);
        if (!recovery.ok || !recovery.locator) throw new Error('Expected a replacement Recovery Key');
        const { bytes, locator } = recovery;
        try {
            const bearer = await authGetTokenAtEndpoint({ endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId,
                secret: bytes, locator, expectedAccountId: accountId, requireExistingAccount: true });
            const request = createServerFetchAtEndpoint({ endpointUrl: homeUrl, serverId: scope.serverId, credentials: bearer });
            const legacyContentKey = await readOriginalRecoveryContentKey({ request, homeId, accountId, locator, secret: bytes, assertCurrent: () => {} });
            const credentials = withAccountE2eeCustody({ ...bearer, secret: encodeBase64(bytes, 'base64url'),
                recoveryLocator: encodeBase64(locator, 'base64url'), legacyContentKey }, 'active');
            const restored = await restoreServerAccountForTest({ serverUrl: homeUrl, serverIdentityId: homeId, accountId,
                credentials, request: homeFetch, configureSocket: configureConnectedServerSocketBoundaryWithoutInitialCurrentness });
            try { expect(await readRecord()).toEqual(expected); }
            finally { await restored.dispose(); }
        } finally { bytes.fill(0); }
    }, 'plain-created');
});

const CLOUD_RUNS = { service: 'always_on', purpose: 'cloud_machine_wake' } as const;

/** A readable Account's own cloud presets, each with the key its "Allow cloud runs" names. */
async function addCloudPreset(accountId: string, name: string, resourceId: string) {
    const provider = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
    const presetId = randomUUID();
    await db.managedMachinePreset.create({ data: { id: presetId, homeId, custodianAccountId: accountId, name: '',
        launch: { contentEncryptionMode: 'plain', recipients: [], content: { t: 'plain', v: { v: 1, name,
            hostedProviderSecretRef: { resourceId, resourceRevision: 1 }, launch: { provider, schemaVersion: 1, name, choices: {} } } } } } });
    return presetId;
}

it('says before turning encryption on that scheduled cloud runs stop, and afterwards which preset has to allow them again', async () => {
    await withCurrentAccount(async fixture => {
        const { scope } = fixture;
        const { accountId } = scope;
        const secret = await createSavedSecretResource({ scope, name: 'E2B key', kind: 'token', value: 'provider-key',
            accountGrants: [], teamGrants: [], groupGrants: [], hostedWorkerConsents: [CLOUD_RUNS] });
        const ref = secret.ok ? parseSavedSecretRefV1(secret.resourceRef) : null;
        if (ref?.kind !== 'shared_resource') throw new Error(`Key was not saved: ${JSON.stringify(secret)}`);
        const presetId = await addCloudPreset(accountId, 'Nightly box', ref.resourceId);
        await addCloudPreset(accountId, 'Forgotten box', randomUUID());
        const nextRunAt = new Date(Date.now() + 60 * 60_000);
        const automation = await db.automation.create({ data: { accountId, name: 'Nightly checks', enabled: true, targetType: null, templateVersion: 1,
            templateCiphertext: JSON.stringify({ ...createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/repo', prompt: 'Check' }),
                presetTarget: { homeId, presetId } }),
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'interval', everyMs: 24 * 60 * 60_000, nextRunAt } } } });
        const mayStart = (requestId: string) => inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, { homeId, presetId, requesterAccountId: accountId, requestId }));
        const allowed = async () => {
            const read = await readHostedWorkerSecretChoices(scope, CLOUD_RUNS);
            return read.ok ? read.choices.map(choice => choice.resourceId) : read;
        };
        await expect(mayStart(randomUUID())).resolves.toMatchObject({ presetId });
        expect(await allowed()).toEqual([ref.resourceId]);

        await withEncryptionSettings(fixture, async (toggle, alert) => {
            await toggle(true, { inspectReview: summary => {
                expect(summary).toContain('settingsAccount.encryptionCloudRunsStop');
                expect(migrations).toEqual([]);
            } });
            expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200]);
            // What stopped: the Home can't read the key any more, and it refuses the schedule, which is still on.
            expect(await allowed()).toEqual([]);
            await runAutomationScheduleWorkerPass({ now: nextRunAt });
            expect(await db.automationTrigger.findFirstOrThrow({ where: { automationId: automation.id } })).toMatchObject({ enabled: true });
            const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id } });
            await expect(mayStart(run.id)).rejects.toMatchObject({ code: 'automation_rearm_required' });

            expect(alert).toHaveBeenCalledTimes(1);
            const [title, message, buttons] = alert.mock.calls[0]!;
            expect(title).toBe('common.success');
            expect(message).toContain(t('settingsAccount.encryptionCloudRunsStopped', { presets: 'Nightly box' }));
            const open = buttons?.find(button => button.text === 'machinePresets.openPreset');
            await act(async () => { open?.onPress?.(); });
            expect(getAccountSettingsRouteRouterMockRef().current.spies.push).toHaveBeenCalledWith(`/settings/machines/presets/${presetId}?serverId=${encodeURIComponent(scope.serverId)}`);
        });
    }, 'plain-created');
});

it('says nothing about cloud runs when no preset allows them now', async () => {
    await withCurrentAccount(async fixture => {
        await addCloudPreset(fixture.scope.accountId, 'Forgotten box', randomUUID());
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            await toggle(true, { inspectReview: summary => { expect(summary).toBe('settingsAccount.enableEncryptionConfirmSummary'); } });
            expect(migrations).toEqual([200]);
            expect(alert).not.toHaveBeenCalled();
        });
    }, 'plain-created');
});

it('leaves everything as it is when the person keeps their cloud computers', async () => {
    await withHomeComputer(async ({ press, confirm, row, mode }) => {
        const { work } = await press({ approve: false });
        await act(async () => { await work; });
        expect(askedAgain(confirm)).toEqual([]);
        expect(await row()).toMatchObject({ desired: 'start', allocation: 'bound' });
        expect(migrations).toEqual([]);
        expect(await mode()).toBe('plain');
    });
});

it('deletes a Team-funded personal rental after approval while preserving the Team’s own computer', async () => {
    await withHomeComputer(async ({ press, first, accountId, teamId, row, settle, mode, request }) => {
        const controller = await createEnrolledComputerFixture(accountId);
        const provider = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
        const launch = { provider, schemaVersion: 1, name: 'Team box', choices: {} };
        const content = { v: 1, name: launch.name, launch };
        const stored = (v: object) => ({ contentEncryptionMode: 'plain', recipients: [], content: { t: 'plain', v } });
        const target = { controllerMachineId: controller.id, controllerInstallationId: controller.installationId };
        const preset = await db.managedMachinePreset.create({ data: { homeId, name: '', teamId: teamId!, ...target, launch: stored(content) } });
        const teamComputer = await db.managedMachine.create({ data: { homeId, ...target, custodianAccountId: accountId,
            presetId: preset.id, presetRevision: 0, admittedActionRequestId: randomUUID(), admittedInput: { enrollmentAccountId: accountId },
            launch: stored({ ...content, nativeResult: { kind: 'bound', resource: {
                contributionRef: provider, schemaVersion: 1, value: { sandboxId: 'team-box' },
            } } }), allocation: 'bound', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        const visible = await request('/v1/machines/managed/actions/list', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ homeId }),
        });
        expect(visible.status).toBe(200);
        expect(await visible.json()).toMatchObject({ machines: expect.arrayContaining([
            expect.objectContaining({ machine: expect.objectContaining({ id: first, custodianAccountId: accountId }) }),
            expect.objectContaining({ machine: expect.objectContaining({ id: teamComputer.id, custodianAccountId: accountId }) }),
        ]) });
        const inspectReview = async () => {
            const body = await readQuestionBody();
            expect(body).toContain('Build box');
            expect(body).not.toContain('Team box');
        };
        const cancelled = await press({ approve: false, inspectReview });
        await act(async () => { await cancelled.work; });
        expect(await row(first)).toMatchObject({ desired: 'start', allocation: 'bound' });
        expect(await row(teamComputer.id)).toMatchObject({ desired: 'start', allocation: 'bound' });
        expect(migrations).toEqual([]);

        const accepted = await press({ inspectReview });
        await vi.waitFor(async () => expect(await row(first)).toMatchObject({ desired: 'delete' }));
        expect(await mode()).toBe('plain');
        await settle();
        await act(async () => { await accepted.work; });
        expect(await row(first)).toMatchObject({ desired: 'delete', allocation: 'confirmed-absent' });
        expect(await row(teamComputer.id)).toMatchObject({ desired: 'start', allocation: 'bound' });
        expect(migrations).toEqual([400, 200]);
        expect(await mode()).toBe('e2ee');
    }, true);
});

it('releases the encryption switch when the final cloud computer read fails', async () => {
    await withHomeComputer(async ({ press, screen, row, settle, mode }) => {
        const { work } = await press();
        await vi.waitFor(async () => expect(await row()).toMatchObject({ desired: 'delete' }));
        refusedPath = '/v1/machines/managed/actions/list';
        await settle();
        await vi.waitFor(() => expect(homeRequests).toContain('POST /v1/machines/managed/actions/list 409'));
        await vi.waitFor(() => expect(screen.findByTestId('settings-account-encryption-cloud-problem')).not.toBeNull());
        await act(async () => { await work; });
        expect(screen.findAllByTestId('settings-account-encryption-mode-switch')
            .find(node => typeof node.props.onValueChange === 'function')?.props).toMatchObject({ disabled: false, value: false });
        expect(screen.getTextContent()).toContain('Build box');
        expect(screen.getTextContent()).toContain(t('session.startFailure.cause.credential_unavailable'));
        expect(migrations).toEqual([400]);
        expect(await mode()).toBe('plain');
    });
});

it('asks about a cloud computer that only appeared after the yes, and about no other', async () => {
    await withHomeComputer(async ({ press, add, addWorkingSessions, confirm, row, settle, mode }) => {
        let id = '';
        const { work } = await press({ inspectReview: async () => {
            id = await add('Docs box');
            await addWorkingSessions('Docs work', id);
        } });
        await vi.waitFor(async () => expect(await row(id)).toMatchObject({ desired: 'delete' }), { timeout: 15_000 });
        await vi.waitFor(async () => expect(await row()).toMatchObject({ desired: 'delete' }));
        expect(askedAgain(confirm)).toHaveLength(1);
        const body = await readQuestionBody();
        expect(body).toContain('Docs box');
        expect(body).not.toContain('Build box');
        expect(askedAgain(confirm)[0]?.[1]).toContain(t('managedMachines.dependencies.busySessions', { sessions: 'Docs work' }));
        await settle();
        await settle([id]);
        await act(async () => { await work; });
        expect(await mode()).toBe('e2ee');
    });
});

it('asks as before, and then about the cloud computers, when they could not be read for the first question', async () => {
    await withHomeComputer(async ({ press, confirm, row, settle, mode }) => {
        refusedPath = '/v1/machines/managed/actions/list';
        const { work } = await press({ inspectReview: (summary, confirmLabel) => {
            expect(summary).not.toContain('settingsAccount.encryptionCloudDeleteMessage');
            expect(confirmLabel).toBe('settingsAccount.enableEncryptionConfirmTitle');
            refusedPath = undefined;
        } });
        await vi.waitFor(async () => expect(await row()).toMatchObject({ desired: 'delete' }), { timeout: 15_000 });
        expect(askedAgain(confirm)).toHaveLength(1);
        await settle();
        await act(async () => { await work; });
        expect(await mode()).toBe('e2ee');
    });
});

it('names the cloud computer that could not be deleted, keeps the Account readable, and encrypts it after retry', async () => {
    await withHomeComputer(async ({ press, screen, row, settle, mode }) => {
        refusedPath = '/v1/machines/managed/controller/admit-control';
        const { work } = await press();
        await act(async () => { await work; });
        expect(screen.findByTestId('settings-account-encryption-cloud-problem')).toBeTruthy();
        expect(screen.getTextContent()).toContain('Build box');
        expect(await row()).toMatchObject({ desired: 'start', allocation: 'bound' });
        expect(migrations).toEqual([400]);
        expect(await mode()).toBe('plain');
        // Pressing the switch again starts over with what is left.
        refusedPath = undefined;
        const again = await press();
        await vi.waitFor(async () => expect(await row()).toMatchObject({ desired: 'delete' }), { timeout: 15_000 });
        expect(screen.findByTestId('settings-account-encryption-cloud-problem')).toBeNull();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Build box'));
        expect(await mode()).toBe('plain');
        await settle();
        await act(async () => { await again.work; });
        expect(await row()).toMatchObject({ desired: 'delete', allocation: 'confirmed-absent' });
        expect(migrations).toEqual([400, 400, 200]);
        expect(await mode()).toBe('e2ee');
    });
});

/** The question as the person sees it: its body and its footer, which `Modal.show` was given. */
async function openQuestion() {
    const config = vi.mocked(Modal.show).mock.calls.filter(([shown]) => shown.chrome?.testID === 'actions.confirmation-review.modal').at(-1)?.[0];
    if (!config) throw new Error('Expected the question');
    function Card() {
        const [open, setOpen] = React.useState(true);
        const [footer, setFooter] = React.useState<React.ReactNode>(null);
        const setChrome = React.useCallback((chrome: Readonly<{ kind: string; footer?: React.ReactNode }> | null) => setFooter(chrome?.footer ?? null), []);
        const close = React.useCallback(() => setOpen(false), []);
        const content = React.useMemo(() => React.createElement(config!.component, { ...config!.props, onClose: close, setChrome }), [close, setChrome]);
        return open ? <>{content}{footer}</> : null;
    }
    return renderScreen(<Card />);
}

async function readQuestionBody() {
    const card = await openQuestion();
    const text = card.getTextContent();
    await card.unmount();
    return text;
}

const DOWNLOAD = 'cloud-computer-files.download:/home/test/field-guide';
const DELETE = 'actions.confirmation-review.decision-approve';

function clearGuestDownloads() {
    guestDownloads.length = 0;
    const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:field-guide');
    onTestFinished(() => { url.mockRestore(); });
}

it('downloads a workspace from the question, and deletes only once its file is there', async () => {
    clearGuestDownloads();
    await withHomeComputer(async ({ press, addWorkingSessions, row, settle, mode }) => {
        await addWorkingSessions('Build work', undefined, '/home/test/field-guide');
        const { work } = await press({ inspectReview: async () => {
            const card = await openQuestion();
            expect(card.getTextContent()).toContain('Build box');
            expect(card.getTextContent()).toContain('field-guide');
            await card.pressByTestIdAsync(DOWNLOAD);
            expect(guestDownloads).toMatchObject([{ rootPath: '/home/test/field-guide', path: '/home/test/field-guide', asZip: true }]);
            expect(card.findByTestId(DELETE)?.props['aria-disabled']).toBe(true);
            expect(card.getTextContent()).toContain('settingsAccount.encryptionCloudDownloadRunning');
            await act(async () => { guestDownloads[0]!.settle(); });
            // A browser takes the file and never says whether it was saved, so the row asks the person to look.
            await vi.waitFor(() => expect(card.getTextContent()).toContain('settingsAccount.encryptionCloudDownloadCheck'));
            expect(card.getTextContent()).not.toContain('settingsAccount.encryptionCloudDownloaded');
            expect(card.root.findAllByType((await import('@/components/ui/status/StatusDot')).StatusDot)).toHaveLength(0);
            expect(card.findByTestId(DELETE)?.props['aria-disabled']).toBeUndefined();
            expect(await row()).toMatchObject({ desired: 'start' });
            await card.pressByTestIdAsync(DELETE);
            await card.unmount();
        } });
        await vi.waitFor(async () => expect(await row()).toMatchObject({ desired: 'delete' }), { timeout: 15_000 });
        await settle();
        await act(async () => { await work; });
        expect(await mode()).toBe('e2ee');
    });
});

it('says why a download failed and holds Delete until it is there or skipped', async () => {
    clearGuestDownloads();
    await withHomeComputer(async ({ press, addWorkingSessions, row, mode }) => {
        await addWorkingSessions('Build work', undefined, '/home/test/field-guide');
        const { work } = await press({ approve: false, inspectReview: async () => {
            const card = await openQuestion();
            await card.pressByTestIdAsync(DOWNLOAD);
            await act(async () => { guestDownloads[0]!.settle({ error: 'Zip exceeds total input size limit', errorCode: 'download_too_large' }); });
            await vi.waitFor(() => expect(card.getTextContent()).toContain('files.transfers.failureReasons.tooLargeToDownload'));
            expect(card.getTextContent()).not.toContain('Zip exceeds');
            expect(card.findByTestId(DELETE)?.props['aria-disabled']).toBe(true);
            await card.pressByTestIdAsync('cloud-computer-files.retry:/home/test/field-guide');
            expect(guestDownloads).toHaveLength(2);
            await act(async () => { guestDownloads[1]!.settle({ error: 'gone', errorCode: 'machine_carrier_unavailable' }); });
            await vi.waitFor(() => expect(card.getTextContent()).toContain('files.transfers.failureReasons.carrierUnavailable'));
            await card.pressByTestIdAsync('cloud-computer-files.skip:/home/test/field-guide');
            expect(card.findByTestId(DELETE)?.props['aria-disabled']).toBeUndefined();
            await card.unmount();
        } });
        await act(async () => { await work; });
        expect(await row()).toMatchObject({ desired: 'start', allocation: 'bound' });
        expect(migrations).toEqual([]);
        expect(await mode()).toBe('plain');
    });
});

it('saves with one press on Android and calls only a confirmed save downloaded', async () => {
    clearGuestDownloads();
    const { Platform } = await import('react-native');
    const native = { saveFile: vi.fn(async () => ({ canceled: true })), shareFile: vi.fn(async () => {}) };
    const files = (await import('@/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock();
    vi.doMock('expo-file-system', () => files.module);
    vi.doMock('expo-modules-core', async importOriginal => ({ ...await importOriginal<typeof import('expo-modules-core')>(), requireOptionalNativeModule: () => native }));
    onTestFinished(() => { vi.doUnmock('expo-file-system'); vi.doUnmock('expo-modules-core'); });
    await withHomeComputer(async ({ press, addWorkingSessions }) => {
        await addWorkingSessions('Build work', undefined, '/home/test/field-guide');
        const { work } = await press({ approve: false, inspectReview: async () => {
            const previous = Platform.OS;
            Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
            try {
                const card = await openQuestion();
                await card.pressByTestIdAsync(DOWNLOAD);
                expect(guestDownloads).toHaveLength(1);
                await act(async () => { guestDownloads[0]!.settle(); });
                await vi.waitFor(() => expect(native.saveFile).toHaveBeenCalledTimes(1));
                await vi.waitFor(() => expect(card.findByTestId(DELETE)?.props['aria-disabled']).toBeUndefined());
                expect(card.getTextContent()).not.toContain('settingsAccount.encryptionCloudDownload');
                native.saveFile.mockResolvedValue({ canceled: false });
                await card.pressByTestIdAsync(DOWNLOAD);
                await act(async () => { guestDownloads[1]!.settle(); });
                await vi.waitFor(() => expect(card.getTextContent()).toContain('settingsAccount.encryptionCloudDownloaded'));
                expect(native.shareFile).not.toHaveBeenCalled();
                await card.unmount();
            } finally { Object.defineProperty(Platform, 'OS', { configurable: true, value: previous }); }
        } });
        await act(async () => { await work; });
    });
});

it('keeps a started download listed and holding Delete when a workspace that covers its folder arrives', async () => {
    clearGuestDownloads();
    await withHomeComputer(async ({ press, addWorkingSessions, first }) => {
        await addWorkingSessions('Build work', undefined, '/home/test/field-guide');
        const { enrolledMachineId } = await db.managedMachine.findUniqueOrThrow({ where: { id: first }, select: { enrolledMachineId: true } });
        const scope = readActiveServerAccountScope()!;
        const { work } = await press({ approve: false, inspectReview: async () => {
            const card = await openQuestion();
            await card.pressByTestIdAsync(DOWNLOAD);
            await act(async () => {
                storage.getState().activateProjectAccountRowsScope(scope);
                storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
                    workspaceRefs: [{ id: 'covering', serverId: scope.serverId, machineId: enrolledMachineId!, rootPath: '/home/test', projectKey: 'home', createdAtMs: 1 }],
                    relationships: [], organizations: [], revisionsByPhysicalKey: {} });
            });
            expect(card.findByTestId('cloud-computer-files.download:/home/test')).toBeTruthy();
            expect(card.findByTestId('cloud-computer-files.cancel:/home/test/field-guide')).toBeTruthy();
            expect(card.findByTestId(DELETE)?.props['aria-disabled']).toBe(true);
            expect(guestDownloads[0]!.signal?.aborted).toBe(false);
            await act(async () => { guestDownloads[0]!.settle({ error: 'gone', errorCode: 'machine_carrier_unavailable' }); });
            await vi.waitFor(() => expect(card.getTextContent()).toContain('files.transfers.failureReasons.carrierUnavailable'));
            expect(card.findByTestId(DELETE)?.props['aria-disabled']).toBe(true);
            await card.pressByTestIdAsync('cloud-computer-files.skip:/home/test/field-guide');
            expect(card.findByTestId('cloud-computer-files:/home/test/field-guide')).toBeNull();
            expect(card.findByTestId(DELETE)?.props['aria-disabled']).toBeUndefined();
            await card.unmount();
        } });
        await act(async () => { await work; });
    });
});

it('stops the download and changes nothing when the person cancels the question meanwhile', async () => {
    clearGuestDownloads();
    await withHomeComputer(async ({ press, addWorkingSessions, row, mode }) => {
        await addWorkingSessions('Build work', undefined, '/home/test/field-guide');
        const { work } = await press({ approve: false, inspectReview: async () => {
            const card = await openQuestion();
            await card.pressByTestIdAsync(DOWNLOAD);
            await card.pressByTestIdAsync('actions.confirmation-review.decision-reject');
            expect(guestDownloads[0]!.signal?.aborted).toBe(true);
            await card.unmount();
        } });
        await act(async () => { await work; });
        expect(URL.createObjectURL).not.toHaveBeenCalled();
        expect(await row()).toMatchObject({ desired: 'start', allocation: 'bound' });
        expect(migrations).toEqual([]);
        expect(await mode()).toBe('plain');
    });
});

it('offers no download for a computer without a workspace and deletes it with one press', async () => {
    clearGuestDownloads();
    await withHomeComputer(async ({ press, row, settle, mode }) => {
        const { work } = await press({ inspectReview: async () => {
            const card = await openQuestion();
            expect(card.getTextContent()).toContain('Build box');
            expect(card.getTextContent()).toContain('settingsAccount.encryptionCloudNoWorkspace');
            expect(card.getTextContent()).not.toContain('settingsAccount.encryptionCloudFilesHint');
            await card.pressByTestIdAsync(DELETE);
            await card.unmount();
        } });
        await vi.waitFor(async () => expect(await row()).toMatchObject({ desired: 'delete' }), { timeout: 15_000 });
        await settle();
        await act(async () => { await work; });
        expect(guestDownloads).toEqual([]);
        expect(await mode()).toBe('e2ee');
    });
});

it('offers no download from a computer that is off, says so, and still deletes it with one press', async () => {
    clearGuestDownloads();
    await withHomeComputer(async ({ press, addWorkingSessions, first, row, settle, mode }) => {
        await addWorkingSessions('Build work', undefined, '/home/test/field-guide');
        const { enrolledMachineId } = await db.managedMachine.findUniqueOrThrow({ where: { id: first }, select: { enrolledMachineId: true } });
        await act(async () => { await publishMachineInventoryForTest(readActiveServerAccountScope()!, [createMachineFixture({ id: enrolledMachineId!, active: false, activeAt: 0 })]); });
        const { work } = await press({ inspectReview: async () => {
            const card = await openQuestion();
            await vi.waitFor(() => expect(card.getTextContent()).toContain('settingsAccount.encryptionCloudFilesOff'));
            expect(card.findByTestId(DOWNLOAD)).toBeNull();
            await card.pressByTestIdAsync(DELETE);
            await card.unmount();
        } });
        await vi.waitFor(async () => expect(await row()).toMatchObject({ desired: 'delete' }), { timeout: 15_000 });
        await settle();
        await act(async () => { await work; });
        expect(guestDownloads).toEqual([]);
        expect(await mode()).toBe('e2ee');
    });
});

it('offers the same downloads when it asks about a computer the first question could not name', async () => {
    clearGuestDownloads();
    await withHomeComputer(async ({ press, addWorkingSessions, row, settle, mode }) => {
        await addWorkingSessions('Build work', undefined, '/home/test/field-guide');
        refusedPath = '/v1/machines/managed/actions/list';
        const { work } = await press({ inspectReview: () => { refusedPath = undefined; } });
        await vi.waitFor(async () => expect(await row()).toMatchObject({ desired: 'delete' }), { timeout: 15_000 });
        const card = await openQuestion();
        expect(card.getTextContent()).toContain('Build box');
        await card.pressByTestIdAsync(DOWNLOAD);
        expect(guestDownloads).toMatchObject([{ rootPath: '/home/test/field-guide', asZip: true }]);
        await card.unmount();
        await settle();
        await act(async () => { await work; });
        expect(await mode()).toBe('e2ee');
    });
});

it('names the one of two cloud computers that could not be deleted and keeps the Account readable', async () => {
    await withHomeComputer(async ({ press, add, screen, first, row, settle, mode }) => {
        const second = await add('Docs box');
        setRuntimeFetch((input, init) => new URL(String(input)).pathname === '/v1/machines/managed/controller/admit-control'
            && String(init?.body).includes(second)
            ? Promise.resolve(Response.json({ code: 'credential_unavailable' }, { status: 409 })) : homeFetch(input, init));
        try {
            const { work } = await press();
            await vi.waitFor(async () => expect(await row(first)).toMatchObject({ desired: 'delete' }), { timeout: 15_000 });
            await settle([first]);
            await act(async () => { await work; });
        } finally { setRuntimeFetch(homeFetch); }
        expect(screen.findByTestId('settings-account-encryption-cloud-problem')).toBeTruthy();
        expect(screen.findByTestId(`settings-account-encryption-cloud-computer:${second}`)).toBeTruthy();
        expect(screen.findByTestId(`settings-account-encryption-cloud-computer:${first}`)).toBeNull();
        expect(await row(first)).toMatchObject({ desired: 'delete', allocation: 'confirmed-absent' });
        expect(await row(second)).toMatchObject({ desired: 'start', allocation: 'bound' });
        expect(migrations).toEqual([400]);
        expect(await mode()).toBe('plain');
    });
});

it('encrypts the Account without naming or deleting visible computers kept by another Account or started from a Team preset', async () => {
    await withCurrentAccount(async fixture => {
        const { accountId } = fixture.scope;
        const other = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Build Team', memberships: { create: [
            { accountId, role: 'member' }, { accountId: other.id, role: 'member' },
        ] } } });
        const controller = await createEnrolledComputerFixture(other.id);
        const add = async (name: string, teamId?: string) => {
            const machine = await createEnrolledComputerFixture(other.id);
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: other.id, machineId: machine.id,
                principal: { kind: 'account', accountId }, level: 'view' }))).toMatchObject({ kind: 'saved' });
            const provider = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
            const target = teamId ? { controllerMachineId: controller.id, controllerInstallationId: controller.installationId } : {};
            const content = { v: 1, name, ...(teamId
                ? { launch: { provider, schemaVersion: 1, name, choices: {} } }
                : { funding: { kind: 'home', size: 'small' } }) };
            const stored = (v: object) => ({ contentEncryptionMode: 'plain', recipients: [], content: { t: 'plain', v } });
            const preset = await db.managedMachinePreset.create({ data: { homeId, name: '', ...target,
                ...(teamId ? { teamId } : { custodianAccountId: other.id }), launch: stored(content) } });
            return db.managedMachine.create({ data: { homeId, ...target, custodianAccountId: other.id, presetId: preset.id, presetRevision: 0,
                enrolledMachineId: machine.id, admittedActionRequestId: randomUUID(), admittedInput: { enrollmentAccountId: other.id },
                launch: stored({ ...content, launch: { provider, schemaVersion: 1, name, choices: {} },
                    nativeResult: { kind: 'bound', resource: { contributionRef: provider, schemaVersion: 1, value: { sandboxId: name } } } }),
                allocation: 'bound', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
        };
        const otherComputer = await add('Other Account box');
        const teamComputer = await add('Team box', team.id);
        const visible = await fixture.request('/v1/machines/managed/actions/list', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ homeId }),
        });
        expect(visible.status).toBe(200);
        expect(await visible.json()).toMatchObject({ machines: expect.arrayContaining([
            expect.objectContaining({ machine: expect.objectContaining({ id: otherComputer.id, custodianAccountId: other.id }) }),
            expect.objectContaining({ machine: expect.objectContaining({ id: teamComputer.id, custodianAccountId: other.id }) }),
        ]) });
        await withEncryptionSettings(fixture, async (toggle, alert, screen) => {
            await toggle(true, { inspectReview: (summary, confirmLabel) => {
                expect(confirmLabel).toBe('settingsAccount.enableEncryptionConfirmTitle');
                expect(summary).not.toContain('Other Account box');
                expect(summary).not.toContain('Team box');
            } });
            expect(askedAgain(vi.mocked(Modal.confirm))).toEqual([]);
            expect(screen.getTextContent()).not.toContain('Other Account box');
            expect(screen.getTextContent()).not.toContain('Team box');
            expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200]);
            expect(await db.account.findUniqueOrThrow({ where: { id: accountId } })).toMatchObject({ encryptionMode: 'e2ee' });
            for (const { id } of [otherComputer, teamComputer]) {
                expect(await db.managedMachine.findUniqueOrThrow({ where: { id } })).toMatchObject({ desired: 'start', allocation: 'bound' });
            }
        });
    }, 'plain-created');
});

it.each(['no computer', 'deleted computer', 'live computer'] as const)('switches on encryption for a borrowed-controller preset with %s', async snapshot => {
    await withCurrentAccount(async fixture => {
        const { accountId } = fixture.scope;
        const controllerOwner = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'plain' } });
        const machine = await createEnrolledComputerFixture(controllerOwner.id);
        const controller = { machineId: machine.id, installationId: machine.installationId! };
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: controllerOwner.id, machineId: machine.id,
            principal: { kind: 'account', accountId }, level: 'admin',
        }))).toMatchObject({ kind: 'saved' });
        const post = (path: string, input: object) => fixture.request(path, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
        });
        const target = { homeId, owner: { kind: 'account', accountId }, controller };
        const { machinePresetActionEndpointPathV1 } = await import('@happier-dev/protocol/machines/managed/machinePresetActionsV1');
        const id = randomUUID();
        const name = 'Build on the borrowed controller';
        const provider = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
        const launch = { provider, schemaVersion: 1, name, choices: {} };
        const content = { t: 'plain', v: { v: 1, name, launch, controllerDisplayName: 'Borrowed workbench' } };
        const saved = await post(machinePresetActionEndpointPathV1('machines.presets.create'), {
            ...target, id, contentEncryptionMode: 'plain', content, recipients: [],
        });
        expect(await saved.json()).toMatchObject({ kind: 'saved', preset: { ...target, id, content } });
        const presetRow = () => db.managedMachinePreset.findUniqueOrThrow({ where: { id } });
        const originalPreset = await presetRow();
        const snapshotRow = snapshot === 'no computer' ? null : await db.managedMachine.create({ data: {
            homeId, presetId: id, presetRevision: 0, custodianAccountId: controllerOwner.id,
            controllerMachineId: machine.id, controllerInstallationId: controller.installationId,
            admittedActionRequestId: randomUUID(), admittedInput: { enrollmentAccountId: controllerOwner.id },
            launch: { contentEncryptionMode: 'plain', recipients: [], content: { t: 'plain', v: {
                v: 1, name, launch, ...(snapshot === 'live computer' ? { nativeResult: {
                    kind: 'bound', resource: { contributionRef: provider, schemaVersion: 1, value: { sandboxId: 'borrowed-box' } },
                } } : {}),
            } } },
            ...(snapshot === 'live computer' ? { allocation: 'bound', desired: 'start' } : { allocation: 'confirmed-absent', desired: 'delete' }),
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        } });
        const accountMode = async () => (await db.account.findUniqueOrThrow({ where: { id: accountId } })).encryptionMode;
        const readForeignGrants = () => db.machineGrant.findMany({ where: { machineId: machine.id }, orderBy: { id: 'asc' } });
        const foreignGrants = await readForeignGrants();
        const { resolveMachinePresetForAcquireInTx } = await import('../../../../../server/sources/app/machines/managed/machinePresetService');
        const readLaunchAdmission = () => inTx(tx => resolveMachinePresetForAcquireInTx(tx, { accountId, homeId, id }));
        expect(await readLaunchAdmission()).toMatchObject({ kind: 'ready', custodianAccountId: controllerOwner.id, preset: { id, controller } });

        await withEncryptionSettings(fixture, async (toggle, alert) => {
            await toggle(true);
            expect(await db.machine.findUniqueOrThrow({ where: { id: machine.id } })).toEqual(machine);
            expect(await readForeignGrants()).toEqual(foreignGrants);
            if (snapshot === 'live computer' && snapshotRow) {
                expect(migrations).toEqual([400]);
                expect(await accountMode()).toBe('plain');
                expect(await presetRow()).toEqual(originalPreset);
                expect(await db.managedMachine.findUniqueOrThrow({ where: { id: snapshotRow.id } })).toEqual(snapshotRow);
                expect(alert.mock.calls.flat().join(' ')).toContain(`encryptionPresetComputerBlocks(name=${name})`);
                return;
            }

            expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200]);
            expect(await accountMode()).toBe('e2ee');
            const { createMachinePresetCollectionClient } = await import('@/sync/ops/machines/machinePresetCollectionClient');
            const reopened = await createMachinePresetCollectionClient(fixture.scope, homeId).read('machines.presets.get', { homeId, id });
            expect(reopened).toMatchObject({ kind: 'succeeded', value: { kind: 'found', preset: {
                id, name, contentEncryptionMode: 'e2ee', launch,
            } } });
            if (reopened.kind !== 'succeeded' || reopened.value.kind !== 'found') throw new Error('Expected to reopen the converted preset');
            expect(reopened.value.preset.controller).toBeUndefined();
            expect(reopened.value.preset.controllerPoolId).toBeUndefined();
            expect(reopened.value.preset.controllerDisplayName).toBeUndefined();
            expect(await presetRow()).toMatchObject({ controllerMachineId: null, controllerInstallationId: null });
            expect(await readLaunchAdmission()).toMatchObject({ kind: 'ready', custodianAccountId: accountId, preset: { id } });
            if (snapshotRow) {
                const converted = await db.managedMachine.findUniqueOrThrow({ where: { id: snapshotRow.id } });
                expect(converted).toMatchObject({
                    custodianAccountId: controllerOwner.id, desired: 'delete', allocation: 'confirmed-absent',
                    launch: { contentEncryptionMode: 'e2ee', content: { t: 'encrypted' } },
                });
                expect(converted.launch).toHaveProperty('recipients', [expect.objectContaining({ accountId })]);
            }
        });
    }, 'plain-created');
});

it('does not turn encryption on for a person who left the page before the cloud computers were gone', async () => {
    await withHomeComputer(async ({ press, screen, row, settle, mode }) => {
        const { work } = await press();
        await vi.waitFor(async () => expect(await row()).toMatchObject({ desired: 'delete' }), { timeout: 15_000 });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Build box'));
        await screen.unmount();
        await work;
        await settle();
        expect(migrations).toEqual([400]);
        expect(await mode()).toBe('plain');
    });
});

it('deletes no cloud computer for a person who left the page before the Home answered the switch', async () => {
    await withHomeComputer(async ({ press, screen, row, mode }) => {
        const held = createDeferred<void>();
        let asked = false;
        setRuntimeFetch(async (input, init) => {
            const response = await homeFetch(input, init);
            if (init?.method === 'POST' && new URL(String(input)).pathname === '/v1/account/encryption/migrate') {
                asked = true;
                await held.promise;
            }
            return response;
        });
        try {
            const { work } = await press();
            await vi.waitFor(() => expect(asked).toBe(true), { timeout: 15_000 });
            await screen.unmount();
            held.resolve();
            // Without the stop the work never ends: it deletes the computer and waits for it to be gone.
            await Promise.race([work, vi.waitFor(async () => expect(await row()).toMatchObject({ desired: 'delete' }), { timeout: 30_000 })]);
            expect(await row()).toMatchObject({ desired: 'start', allocation: 'bound' });
            expect(migrations).toEqual([400]);
            expect(await mode()).toBe('plain');
        } finally {
            held.resolve();
            setRuntimeFetch(homeFetch);
        }
    });
});

it('turns encryption on when the Account keeps a Workflow occurrence that was skipped', async () => {
    await withCurrentAccount(async fixture => {
        const { accountId } = fixture.scope;
        const automation = await db.automation.create({ data: { accountId, name: 'Push checks', enabled: true, targetType: null,
            workflowDefinitionId: 'builtin:keep-going', templateVersion: 1, templateCiphertext: JSON.stringify(
                createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/repo', prompt: 'Check the push' })) } });
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const eventRef = { pluginId: 'happier.scm.github', localId: 'repository-pushed' };
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
        await db.automationTrigger.create({ data: { id: triggerId, automationId: automation.id, kind: 'pluginEvent', enabled: true,
            eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId, sourceSelectorId, sourceContractVersion: 1,
            observationTransport: 'checkpointedPull', definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: 'plain', binding: { v: 1, automationId: automation.id, triggerId, triggerRevision: 0,
                    triggerKind: 'pluginEvent', eventRef, sourceSelectorId },
                definition: { v: 1, sourceInstanceId: 'repo-one', sourceConfig: {}, displayLabel: 'Repo one', filter: null,
                    maximumObservationAgeMs: null } })) } });
        const now = new Date();
        const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({ eventRef, sourceSelectorId,
            occurrenceId: randomUUID(), occurredAt: now.getTime(), payload: { branch: 'main' } });
        const skipped = await inTx(tx => admitAutomationRunTx({ tx, accountId, automationId: automation.id, now,
            triggerEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }), terminalSkippedReason: 'overlap_coalesced',
            cause: AutomationRunCauseSchema.parse({ kind: 'trigger', triggerId, triggerRevision: 0, triggerKind: 'pluginEvent',
                occurredAt: now.getTime(), occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
                evidence: { eventRef, sourceSelectorId } }) }));
        if (skipped.kind !== 'admitted') throw new Error(`Fixture admission returned ${skipped.kind}`);
        const readRun = () => db.automationRun.findUniqueOrThrow({ where: { id: skipped.run.id }, select: { state: true,
            workflowCustodyState: true, executionInputEnvelope: true, workflowAcceptedSnapshotEnvelope: true, triggerEvidenceEnvelope: true } });
        const notStarted = { state: 'skipped', workflowCustodyState: 'settled', executionInputEnvelope: null,
            workflowAcceptedSnapshotEnvelope: null };
        expect(await readRun()).toMatchObject(notStarted);

        await withEncryptionSettings(fixture, async (toggle, alert) => {
            await toggle(true);
            expect(migrations, JSON.stringify({ alerts: alert.mock.calls, requests: homeRequests.slice(-30) })).toEqual([200]);
            const converted = await readRun();
            expect(converted).toMatchObject(notStarted);
            const stored = JSON.parse(converted.triggerEvidenceEnvelope!);
            const { serverId } = fixture.scope;
            const credentials = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId });
            if (!credentials) throw new Error('Conversion did not retain the device credential');
            const context = await captureLazyActionAccountContext(serverId, undefined, undefined, fixture.scope);
            try {
                const { encryption } = await context.resolveAccountEncryption();
                const admitted = await resolveAccountScopedStorageContext(credentials, { request: fixture.request, encryption, serverId,
                    usage: 'fresh-authority' });
                if (admitted.mode !== 'e2ee') throw new Error('Expected an end-to-end encrypted Account');
                expect(openAccountScopedBlobCiphertext({ kind: 'automation_trigger_evidence', ciphertext: stored.c,
                    material: admitted.material })?.value).toEqual(evidence);
            } finally { context.dispose(); }
        });
    }, 'plain-created');
});

it.each([true, false])('reopens a Session from before recovery key replacement after turning encryption back on (password %s)', async password => {
    let predecessor: Awaited<ReturnType<typeof createLayoutOneSession>> | undefined;
    let email: string | undefined;
    const prompt = vi.spyOn(Modal, 'prompt').mockResolvedValue(accountPassword);
    try {
        await withCurrentAccount(async fixture => {
            if (!predecessor) throw new Error('Expected a Session from before recovery key replacement');
            const { scope } = fixture;
            const sessionId = predecessor.id;
            const { runWithServerRequestAuthorityForServerAccountScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope');
            const { readSessionSnapshotForAuthority } = await import('@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority');
            const reopen = async () => {
                const { session } = await runWithServerRequestAuthorityForServerAccountScope({
                    scope, activeRequest: fixture.request,
                }, authority => readSessionSnapshotForAuthority({ authority, sessionId, includeTurns: false }));
                expect(session.ownerMetadataView).toMatchObject({ name: predecessor?.name, path: predecessor?.path });
            };
            await withEncryptionSettings(fixture, async (toggle, alert) => {
                await toggle(false);
                expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200]);
                const recoveryOpened = vi.fn();
                await toggle(true, { closeRecovery: recoveryOpened });
                expect(recoveryOpened).not.toHaveBeenCalled();
                expect(migrations, JSON.stringify({ alerts: alert.mock.calls, requests: homeRequests.slice(-30) })).toEqual([200, 200]);
                expect(alert).not.toHaveBeenCalled();
                await reopen();
            });
            if (email) {
                const signedIn = await loginEmailPassword({ email, password: accountPassword, target: { endpointUrl: homeUrl,
                    canonicalServerUrl: homeUrl, addressAnchorUrl: homeUrl, serverId: scope.serverId, serverIdentityId: homeId } });
                expect(await serverAuth.verifyToken(signedIn.token)).toMatchObject({ userId: scope.accountId });
                expect(isLegacyAuthCredentials(signedIn) && Boolean(signedIn.recoveryLocator)).toBe(true);
            }
        }, 'rotated', async fixture => {
            predecessor = await createLayoutOneSession(fixture, 'before-replacement');
            if (password) {
                email = await enrollPassword(fixture);
                return { email, password: accountPassword };
            }
        });
    } finally { prompt.mockRestore(); }
});

it.each(['rotated', 'rotated-linked-device'] as const)(
    'finds Collection rows written before Recovery Key replacement through an off/on switch (%s)',
    async signIn => {
        terminalHomeUrl ??= await app.listen({ host: '127.0.0.1', port: 0 });
        const pluginId = 'example.replaced-recovery-collection';
        const contribution = {
            id: 'notes', schemaVersion: 1, rowIdField: 'id',
            schema: {
                type: 'object',
                properties: {
                    id: { type: 'string', maxLength: 43 }, note: { type: 'string', maxLength: 256 },
                    reference: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
                },
                required: ['id', 'note'], additionalProperties: false,
            },
            serverReadable: ['id'], identityFields: ['id'], indexes: [], uiQueries: [], relations: [], migrations: [],
        } satisfies PluginAccountCollectionContributionV1;
        const contract = normalizePluginAccountCollectionContractV1({ pluginId, contribution });
        const appCollection = createActivePluginCollectionClient({ contract });
        const notes = ['original first note', 'original second note'];
        const tagInput = (note: string, parent?: string) => ({ field: 'id', components: parent ? [note, parent] : [note] });
        const appTag = async (note: string, parent?: string) => {
            const result = await appCollection.identityTag(tagInput(note, parent));
            expect(result).toMatchObject({ status: 'ready' });
            if (result.status !== 'ready') throw new Error('App could not derive the Collection row id');
            return result.tag;
        };
        const terminal = (credentials: AuthCredentials) => {
            const stored = decodeStoredCredentials(isLegacyAuthCredentials(credentials) ? {
                ...credentials, secret: encodeBase64(decodeBase64(credentials.secret, 'base64url')),
                ...(credentials.recoveryLocator ? { recoveryLocator: encodeBase64(decodeBase64(credentials.recoveryLocator, 'base64url')) } : {}),
                ...(credentials.legacyContentKey ? { legacyContentKey: encodeBase64(decodeBase64(credentials.legacyContentKey, 'base64url')) } : {}),
            } : credentials);
            if (!stored) throw new Error('Expected credentials usable by the terminal');
            const host = createAccountPluginDataStorageHost({
                contracts: [contract], resolveBaseUrl: () => terminalHomeUrl!,
                readCredentials: async () => stored, isCurrentAccount: current => current === stored,
                resolveAccountScopeKey: () => pluginId,
            });
            const bound = host.bind({ pluginId, occurrenceId: 'read-collection', signal: new AbortController().signal,
                isOccurrenceCurrent: () => true });
            if (!bound) throw new Error('Expected the terminal Collection host');
            return bound.collection(contribution);
        };
        let originalIds: string[] = [];
        let email: string | undefined;
        const prompt = vi.spyOn(Modal, 'prompt').mockResolvedValue(accountPassword);
        try {
            await withCurrentAccount(async (fixture, backup) => {
                const { scope } = fixture;
                const currentKey = backup && parseRecoveryKey(backup);
                if (!currentKey || !currentKey.ok || !currentKey.locator) throw new Error('Expected the replacement Recovery Key');
                const { bytes, locator } = currentKey;
                const checkEncryptedRows = async (credentials: AuthCredentials) => {
                    const cliCollection = terminal(credentials);
                    for (const [index, note] of notes.entries()) {
                        const parent = index === 1 ? originalIds[0] : undefined;
                        const request = tagInput(note, parent);
                        const id = originalIds[index]!;
                        await expect.soft(appCollection.identityTag(request)).resolves.toEqual({ status: 'ready', tag: id });
                        await expect.soft(cliCollection.identityTag(request)).resolves.toBe(id);
                        await expect(appCollection.get(id, undefined, true)).resolves.toMatchObject({
                            status: 'ready', row: { rowId: id, value: { id, note, ...(parent ? { reference: { id: parent } } : {}) } },
                        });
                    }
                };
                try {
                    await checkEncryptedRows(fixture.credentials);
                    await withEncryptionSettings(fixture, async (toggle, alert) => {
                        const enterRecovery = { enterRecovery: bytes, recoveryLocator: locator };
                        await toggle(false, enterRecovery);
                        expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200]);
                        const plainParent = await appTag(notes[0]!);
                        for (const [index, note] of notes.entries()) {
                            const parent = index === 1 ? plainParent : undefined;
                            const id = await appTag(note, parent);
                            expect(id).not.toBe(originalIds[index]);
                            await expect(appCollection.get(id, undefined, true)).resolves.toMatchObject({
                                status: 'ready', row: { rowId: id, value: { id, note, ...(parent ? { reference: { id: parent } } : {}) } },
                            });
                        }
                        await toggle(true, enterRecovery);
                        expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200, 200]);
                        expect(alert).not.toHaveBeenCalled();
                        const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: scope.serverId });
                        if (!stored) throw new Error('Expected credentials after turning encryption back on');
                        await checkEncryptedRows(stored);
                    });

                    const secondDevice = email
                        ? await loginEmailPassword({ email, password: accountPassword, target: { endpointUrl: homeUrl,
                            canonicalServerUrl: homeUrl, addressAnchorUrl: homeUrl, serverId: scope.serverId, serverIdentityId: homeId } })
                        : await (async () => {
                            const bearer = await authGetTokenAtEndpoint({ endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId,
                                secret: bytes, locator, expectedAccountId: scope.accountId, requireExistingAccount: true });
                            const request = createServerFetchAtEndpoint({ endpointUrl: homeUrl, serverId: scope.serverId, credentials: bearer });
                            const legacyContentKey = await readOriginalRecoveryContentKey({
                                request, homeId, accountId: scope.accountId, locator, secret: bytes, assertCurrent: () => {},
                            });
                            return withAccountE2eeCustody({ ...bearer, secret: encodeBase64(bytes, 'base64url'),
                                recoveryLocator: encodeBase64(locator, 'base64url'), legacyContentKey }, 'active');
                        })();
                    expect(await serverAuth.verifyToken(secondDevice.token)).toMatchObject({ userId: scope.accountId });
                    const restored = await restoreServerAccountForTest({ serverUrl: homeUrl, serverIdentityId: homeId, accountId: scope.accountId,
                        credentials: secondDevice, request: homeFetch, configureSocket: configureConnectedServerSocketBoundaryWithoutInitialCurrentness });
                    try { await checkEncryptedRows(secondDevice); } finally { await restored.dispose(); }
                } finally { bytes.fill(0); }
            }, signIn, async fixture => {
                await inTx(async tx => {
                    const refs = await materializePluginCollectionContractsFromManifestTx({ tx, manifest: {
                        schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Recovery Collection fixture',
                        engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: { accountCollections: [contribution] },
                    } });
                    await tx.accountPluginIntent.create({ data: {
                        accountId: fixture.scope.accountId, pluginId, desiredVersion: null, enabled: true,
                        offlineUiHosting: 'disabled', writableCollections: refs.map(ref => ({ ...ref })),
                    } });
                });
                const parent = await appTag(notes[0]!);
                originalIds = [parent, await appTag(notes[1]!, parent)];
                await expect(appCollection.mutate(notes.map((note, index) => ({
                    kind: 'put', expectedRevision: 'absent', value: { id: originalIds[index]!, note, ...(index === 1 ? { reference: { id: parent } } : {}) },
                })))).resolves.toMatchObject({ status: 'updated' });
                if (signIn === 'rotated-linked-device') {
                    email = await enrollPassword(fixture);
                    return { email, password: accountPassword };
                }
            });
        } finally { prompt.mockRestore(); }
    },
);

it.each(['rotated', 'reopened-recovery'] as const)('reads a hosted delivery alongside an ordinary row when Settings turns encryption off and on (%s)', async signIn => {
    await withCurrentAccount(async (fixture, backup) => {
        const recovery = backup ? parseRecoveryKey(backup) : undefined;
        if (signIn === 'rotated' && (!recovery || !recovery.ok || !recovery.locator)) throw new Error('Expected the rotated Recovery Key');
        const enterRecovery = recovery?.ok ? { enterRecovery: recovery.bytes, recoveryLocator: recovery.locator } : undefined;
        const { preparePluginCollectionWritableContractsTx } = await import('../../../../../server/sources/app/plugins/data/collections/contracts');
        const pluginId = CONVERSATION_CORE_PLUGIN_ID_V1;
        const contribution = {
            id: CHANNEL_DELIVERIES_COLLECTION_ID, schemaVersion: 1, rowIdField: 'id', identityFields: [],
            schema: {
                type: 'object', properties: { id: { type: 'string' }, note: { type: 'string' } },
                required: ['id', 'note'], additionalProperties: false,
            },
            serverReadable: ['id'], indexes: [{ id: 'by-id', fields: [{ field: 'id', direction: 'asc' }] }],
            uiQueries: [], relations: [], migrations: [],
        } satisfies PluginAccountCollectionContributionV1;
        const { accountId } = fixture.scope;
        await inTx(async tx => {
            const refs = await materializePluginCollectionContractsFromManifestTx({ tx, manifest: {
                schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Hosted deliveries fixture',
                engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: { accountCollections: [contribution] },
            } });
            const { contracts } = await preparePluginCollectionWritableContractsTx({ tx, accountId, pluginId, contracts: refs });
            await tx.accountPluginIntent.create({ data: {
                accountId, pluginId, desiredVersion: null, enabled: true,
                offlineUiHosting: 'disabled', writableCollections: contracts.map(ref => ({ ...ref })),
            } });
        });
        const contract = normalizePluginAccountCollectionContractV1({ pluginId, contribution });
        const collection = createActivePluginCollectionClient({ contract });
        const hosted = { id: 'hosted', note: 'Rendered by the Home' };
        const ordinary = { id: 'ordinary', note: 'Written by the App' };
        const delivery = createHostedChannelsDeliveryCollection({ accountId, collectionId: contract.collectionId,
            useCurrentScope: operation => inTx(tx => operation(tx, {
                connectionId: 'hosted-connection', connectionRevision: 1, rowId: hosted.id, resourceDataKey: nacl.randomBytes(32),
            })),
        });
        // The Home adapter validates against the reduced fixture contract installed above.
        await delivery.put(hosted as Parameters<typeof delivery.put>[0], { expectedRevision: 'absent' });
        await expect(collection.mutate([{ kind: 'put', expectedRevision: 'absent', value: ordinary }])).resolves.toMatchObject({ status: 'updated' });
        const expectBothRows = async () => {
            const page = await collection.query({ indexId: 'by-id', order: 'asc' });
            expect(page, JSON.stringify({ page, routes: homeRequests.slice(-8) })).toMatchObject({
                status: 'ready', rows: [{ value: hosted }, { value: ordinary }],
            });
        };
        try {
            await expectBothRows();
            await withEncryptionSettings(fixture, async (toggle, alert) => {
                await toggle(false, enterRecovery);
                expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200]);
                await expectBothRows();
                await toggle(true, enterRecovery);
                expect(migrations, JSON.stringify(alert.mock.calls)).toEqual([200, 200]);
                await expectBothRows();
            });
        } finally { enterRecovery?.enterRecovery.fill(0); }
    }, signIn);
});

it('leaves encryption off when the prepared recovery binding cannot be verified', async () => {
    await withCurrentAccount(async fixture => {
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            await toggle(false);
            expect(migrations).toEqual([200]);
            const seen = vi.fn();
            setRuntimeFetch(async (input, init) => {
                const response = await homeFetch(input, init);
                const path = new URL(String(input)).pathname;
                if (path !== '/v1/account/encryption' || init?.method !== 'PATCH' || !response.ok) return response;
                const body = await response.json();
                if (body.status !== 'enrolled' || body.enrollment.binding.v !== 2) return Response.json(body);
                seen();
                const signature = body.enrollment.possessionSignature;
                body.enrollment.possessionSignature = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
                return Response.json(body);
            });
            try {
                await toggle(true, { closeRecovery() {} });
                expect(seen).toHaveBeenCalledOnce();
                expect(alert).toHaveBeenCalled();
                expect(migrations).toEqual([200]);
                await expect(db.account.findUniqueOrThrow({
                    where: { id: fixture.scope.accountId }, select: { encryptionMode: true },
                })).resolves.toEqual({ encryptionMode: 'plain' });
            } finally { setRuntimeFetch(homeFetch); }
        });
    }, 'rotated');
});

const accountPassword = 'correct horse battery staple';

/** Add a password as Settings does. Only the mailbox click is replaced, by the Home's own verified-address writer. */
async function enrollPassword({ scope, credentials, request }: CurrentAccount): Promise<string> {
    installPasswordKdfWorkerBoundary();
    const { serverId, accountId } = scope;
    const email = normalizeVerifiedEmail(`${accountId}@example.test`);
    const expectedAudience = resolveHomeKeyChallengeExpectedAudience({ kind: 'saved_profile', profileRef: serverId });
    if (!email || !expectedAudience || !isLegacyAuthCredentials(credentials)) throw new Error('Expected a Recovery Key on a saved Home');
    await inTx(tx => upsertVerifiedMailboxEvidenceInTx(tx, { accountId, email }));
    await enrollAccountPassword(request, await prepareE2eeAccountPasswordEnroll(request, {
        accountId, email: email.address, normalizedNativeEmail: email.normalizedEmail, newPassword: accountPassword, expectedAudience,
        secret: decodeBase64(credentials.secret, 'base64url'),
        ...(credentials.recoveryLocator ? { recoveryLocator: decodeBase64(credentials.recoveryLocator, 'base64url') } : {}),
    }));
    return email.normalizedEmail;
}

it('names the pet and linked Doc, even with saved plugin data, before requesting the password', async () => {
    const prompt = vi.spyOn(Modal, 'prompt').mockResolvedValue(accountPassword);
    try {
        await withCurrentAccount(async fixture => {
            const { accountId } = fixture.scope;
            const email = normalizeVerifiedEmail(`${accountId}@example.test`);
            if (!email) throw new Error('Expected the fixture email');
            await inTx(tx => upsertVerifiedMailboxEvidenceInTx(tx, { accountId, email }));
            installPasswordKdfWorkerBoundary();
            await db.accountIdentity.create({ data: { accountId, provider: 'email', providerUserId: email.normalizedEmail } });
            await db.accountPasswordCredential.create({ data: { accountId, credential: await preparePlainAccountPasswordEnroll(fixture.request,
                { normalizedNativeEmail: email.normalizedEmail, newPassword: accountPassword }) } });

            const id = randomUUID();
            const created = await fixture.request('/v1/artifacts', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id, header: encodePlainArtifactStoredContent({ title: 'Release checklist' }),
                    body: encodePlainArtifactStoredContent({ body: 'Check the release' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER }) });
            expect(created.status, await created.clone().text()).toBe(200);
            await db.artifactSignedInLink.create({ data: { artifactId: id, createdByUserId: accountId, tokenHash: Buffer.from(id) } });
            await db.accountPetPackage.create({ data: {
                id: `pet-${accountId}`, accountId, packageFormat: 'codexAtlasV1', contentMode: 'plain', manifest: { id: 'pet' },
                digest: 'sha256:pet', sizeBytes: 1, origin: { kind: 'manualImport' },
            } });
            await expect(mutatePluginAccountStorage({ accountId, pluginId: 'example.preflight',
                expectedRevision: 'absent', envelope: { t: 'plain', v: { v: 1, values: { sample: { version: 1, value: 'saved' } } } },
            })).resolves.toMatchObject({ status: 'updated' });
            const blockers = await fixture.request('/v1/account/encryption/migrate/blockers');
            expect(blockers.status).toBe(200);
            expect(AccountEncryptionMigrateBlockersResponseSchema.parse(await blockers.json())).toEqual({
                pets: true, pluginWebhooks: false, linkedArtifactIds: [id],
            });
            await withEncryptionSettings(fixture, async (toggle, alert) => {
                await toggle(true, { refusesFirst: true });
                expect(prompt).not.toHaveBeenCalled();
                expect(alert).toHaveBeenCalledWith('settingsAccount.encryptionSwitchBlockedTitle',
                    expect.stringContaining('encryptionPetBlocks'));
                expect(alert).toHaveBeenCalledWith('settingsAccount.encryptionSwitchBlockedTitle',
                    expect.stringContaining('encryptionNamedLinksBlock(names=Release checklist)'));
                expect(migrations).toEqual([]);
            });
        }, 'plain-created');
    } finally { prompt.mockRestore(); }
});

it.each(['acknowledged', 'lost reply', 'pending storage failure'] as const)(
    'finishes a password-authorized first key (%s)', async settlement => {
        browser.activate();
        setRuntimeFetch(homeFetch);
        migrations.length = 0;
        homeRequests.length = 0;
        refusedPath = undefined;
        installPasswordKdfWorkerBoundary();
        const { id: accountId } = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const email = normalizeVerifiedEmail(`${accountId}@example.test`);
        if (!email) throw new Error('Expected the fixture email');
        const enrollmentToken = await serverAuth.createToken(accountId, undefined, {
            kind: 'account', authority: 'present_user', signIn: 'new',
        });
        const request = createServerFetchAtEndpoint({ endpointUrl: homeUrl, serverId: homeId, credentials: { token: enrollmentToken } });
        await inTx(tx => upsertVerifiedMailboxEvidenceInTx(tx, { accountId, email }));
        await db.accountIdentity.create({ data: { accountId, provider: 'email', providerUserId: email.normalizedEmail } });
        await db.accountPasswordCredential.create({ data: { accountId, credential: await preparePlainAccountPasswordEnroll(request, {
            normalizedNativeEmail: email.normalizedEmail, newPassword: accountPassword,
        }) } });
        const credentials = await loginEmailPassword({ email: email.normalizedEmail, password: accountPassword,
            target: { endpointUrl: homeUrl, canonicalServerUrl: homeUrl, addressAnchorUrl: homeUrl, serverId: homeId, serverIdentityId: homeId } });
        expect(isLegacyAuthCredentials(credentials)).toBe(false);

        let loseReply = settlement === 'lost reply';
        const account = await restoreServerAccountForTest({ serverUrl: homeUrl, serverIdentityId: homeId, accountId,
            credentials, configureSocket: configureConnectedServerSocketBoundaryWithoutInitialCurrentness,
            request: async (input, init) => {
                const response = await homeFetch(input, init);
                if (loseReply && response.ok && init?.method === 'POST' && new URL(String(input)).pathname === '/v1/account/encryption/migrate') {
                    loseReply = false;
                    throw new TypeError('Connection lost after the Home committed');
                }
                return response;
            },
        });
        const scope = { serverId: account.serverId, accountId };
        const target = { serverUrl: homeUrl, serverId: scope.serverId };
        const readPending = async () => (await TokenStorage.readPendingExternalAuthStateForServerUrl(homeUrl, target)).value;
        const prompt = vi.spyOn(Modal, 'prompt').mockResolvedValue(accountPassword);
        const storagePrototype: Storage = Object.getPrototypeOf(browser.storage);
        const removeItem = storagePrototype.removeItem;
        let failRemoval = settlement === 'pending storage failure';
        const remove = vi.spyOn(storagePrototype, 'removeItem').mockImplementation(function (this: Storage, key) {
            if (failRemoval && key.includes('pending_external_auth')) throw new Error('Device storage could not remove the pending record');
            removeItem.call(this, key);
        });
        try {
            storage.setState({ isDataReady: true });
            await withEncryptionSettings({ scope, credentials, request }, async (toggle, alert, screen) => {
                const convertWithMountedSignIn = async () => {
                    const auth = getCurrentAuth();
                    if (!auth) throw new Error('Expected the mounted sign-in');
                    await act(async () => {
                        await expect(convertAccountEncryptionMode({ credentials, profile: storage.getState().profile,
                            settingsScope: scope, accountEncryptionMode: 'plain', toMode: 'e2ee', admitSettings: async () => {},
                            persistCredentials: auth.loginWithCredentials })).resolves.toMatchObject({ mode: 'e2ee' });
                    });
                };
                if (settlement === 'acknowledged') await convertWithMountedSignIn();
                else await toggle(true);
                expect(migrations, JSON.stringify({ alerts: alert.mock.calls, requests: homeRequests.slice(-25) })).toContain(200);
                const committed = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { encryptionMode: true, publicKey: true } });
                expect(committed).toEqual({ encryptionMode: 'e2ee', publicKey: expect.any(String) });
                if (settlement === 'lost reply') {
                    expect((await readPending())?.accountEncryptionFirstKey?.migrationSubmissionAttempted).toBe(true);
                    const beforeReplay = await TokenStorage.getCredentialsForServerUrl(homeUrl, target);
                    expect(Boolean(beforeReplay && isLegacyAuthCredentials(beforeReplay))).toBe(false);
                    await convertWithMountedSignIn();
                    expect(prompt).toHaveBeenCalledTimes(1);
                } else if (settlement === 'pending storage failure') {
                    expect(alert).not.toHaveBeenCalled();
                    const control = screen.findAllByTestId('settings-account-encryption-mode-switch')
                        .find(node => typeof node.props.onValueChange === 'function');
                    expect(control?.props.value).toBe(true);
                }
                const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, target);
                expect(Boolean(stored && isLegacyAuthCredentials(stored))).toBe(true);
                if (settlement === 'pending storage failure') {
                    expect((await readPending())?.accountEncryptionFirstKey?.migrationSubmissionAttempted).toBe(true);
                    const auth = getCurrentAuth();
                    if (!stored || !auth) throw new Error('Expected the committed device credential');
                    const { retryPendingAccountEncryptionFirstKeyExternalAuth } = await import('@/sync/ops/account/accountEncryptionFirstKeyExternalAuth');
                    const retry = () => retryPendingAccountEncryptionFirstKeyExternalAuth({
                        currentCredentials: stored, target, persistCredentials: auth.loginWithCredentials,
                    });
                    const requestsBeforeRetry = migrations.length;
                    await expect(retry()).resolves.toMatchObject({ mode: 'e2ee' });
                    expect((await readPending())?.accountEncryptionFirstKey?.migrationSubmissionAttempted).toBe(true);
                    failRemoval = false;
                    await expect(retry()).resolves.toMatchObject({ mode: 'e2ee' });
                    expect(migrations).toHaveLength(requestsBeforeRetry);
                }
                expect(await readPending()).toBeNull();
                expect(await db.account.findUniqueOrThrow({ where: { id: accountId },
                    select: { encryptionMode: true, publicKey: true } })).toEqual(committed);
            });
        } finally {
            remove.mockRestore();
            prompt.mockRestore();
            await account.dispose();
            const saved = await TokenStorage.getCredentialsForServerUrl(homeUrl, target);
            if (saved?.token === credentials.token) {
                await TokenStorage.removeCredentialsForServerUrl(homeUrl, { ...target, expectedCredentials: saved });
            }
        }
    },
);

// 0.2 created such Accounts until February 2026: the Home knows the signing key, and no content key was ever stored.
it.each([false, true])('turns encryption on for a Plain Account whose content key was never stored, password %s', async password => {
    const prompt = vi.spyOn(Modal, 'prompt').mockResolvedValue(accountPassword);
    try {
        await withCurrentAccount(async fixture => {
            const { scope: { accountId, serverId }, request } = fixture;
            const stored = () => db.account.findUniqueOrThrow({ where: { id: accountId },
                select: { encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true } });
            const { contentPublicKey } = await stored();
            await db.account.update({ where: { id: accountId }, data: { contentPublicKey: null, contentPublicKeySig: null } });
            const email = password ? normalizeVerifiedEmail(`${accountId}@example.test`) : null;
            if (email) {
                await inTx(tx => upsertVerifiedMailboxEvidenceInTx(tx, { accountId, email }));
                installPasswordKdfWorkerBoundary();
                await db.accountIdentity.create({ data: { accountId, provider: 'email', providerUserId: email.normalizedEmail } });
                await db.accountPasswordCredential.create({ data: { accountId, credential: await preparePlainAccountPasswordEnroll(request,
                    { normalizedNativeEmail: email.normalizedEmail, newPassword: accountPassword }) } });
            }
            await withEncryptionSettings(fixture, async (toggle, alert) => {
                await toggle(true);
                expect(migrations, JSON.stringify({ alerts: alert.mock.calls, requests: homeRequests.slice(-30) })).toEqual([200]);
            });
            expect(prompt).toHaveBeenCalledTimes(password ? 1 : 0);
            expect(contentPublicKey).not.toBeNull();
            expect(await stored()).toEqual({ encryptionMode: 'e2ee', contentPublicKey, contentPublicKeySig: expect.any(Uint8Array) });
            if (email) {
                const signedIn = await loginEmailPassword({ email: email.normalizedEmail, password: accountPassword,
                    target: { endpointUrl: homeUrl, canonicalServerUrl: homeUrl, addressAnchorUrl: homeUrl, serverId, serverIdentityId: homeId } });
                expect(await serverAuth.verifyToken(signedIn.token)).toMatchObject({ userId: accountId });
            }
        }, 'plain-created');
    } finally { prompt.mockRestore(); }
});

// The Home checks a password change against the Account's original signing key, which a rotated secret no longer derives.
it.each([
    { signIn: 'recovery', address: homeUrl },
    { signIn: 'rotated', address: homeUrl },
    { signIn: 'recovery', address: '' },
] as const)('turns encryption off for an Account with a password: $signIn at the address "$address"', async ({ signIn, address }) => {
    database.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: address });
    const prompt = vi.spyOn(Modal, 'prompt').mockResolvedValue(accountPassword);
    try {
        await withCurrentAccount(async fixture => {
            const { scope, request } = fixture;
            const email = await enrollPassword(fixture);
            await withEncryptionSettings(fixture, async (toggle, alert) => {
                await toggle(false);
                expect(migrations, JSON.stringify({ alerts: alert.mock.calls, requests: homeRequests.slice(-30) })).toEqual([200]);
            });
            const downgraded = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: scope.serverId });
            if (!downgraded) throw new Error('Conversion did not retain the device credential');
            await expect(fetchAccountEncryptionCurrentness(downgraded, { request })).resolves.toMatchObject({ mode: 'plain' });
            const signedIn = await loginEmailPassword({ email, password: accountPassword, target: { endpointUrl: homeUrl,
                canonicalServerUrl: homeUrl, addressAnchorUrl: homeUrl, serverId: scope.serverId, serverIdentityId: homeId } });
            expect(await serverAuth.verifyToken(signedIn.token)).toMatchObject({ userId: scope.accountId });
        }, signIn);
    } finally { prompt.mockRestore(); database.resetEnv(); }
});

it.each(['recovery', 'rotated-linked-device'] as const)('checks the current password before turning encryption off: %s', async signIn => {
    database.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: homeUrl });
    const prompt = vi.spyOn(Modal, 'prompt').mockResolvedValue('correct horse battery stapel');
    let email: string;
    const enroll = async (fixture: CurrentAccount) => {
        email = await enrollPassword(fixture);
        return { email, password: accountPassword };
    };
    try {
        await withCurrentAccount(async fixture => {
            const { scope, request, credentials } = fixture;
            if (signIn === 'recovery') await enroll(fixture);
            const signInWithPassword = () => loginEmailPassword({ email, password: accountPassword, target: { endpointUrl: homeUrl,
                canonicalServerUrl: homeUrl, addressAnchorUrl: homeUrl, serverId: scope.serverId, serverIdentityId: homeId } });
            await withEncryptionSettings(fixture, async (toggle, alert) => {
                const recoveryOpened = vi.fn();
                await toggle(false, { closeRecovery: recoveryOpened });
                expect(migrations).toEqual([]);
                expect(alert).toHaveBeenCalledWith(expect.anything(), t('settingsAccount.nativePassword.signInFailed'));
                await expect(fetchAccountEncryptionCurrentness(credentials, { request })).resolves.toMatchObject({ mode: 'e2ee' });
                expect(await serverAuth.verifyToken((await signInWithPassword()).token)).toMatchObject({ userId: scope.accountId });

                prompt.mockResolvedValue(accountPassword);
                await toggle(false, { closeRecovery: recoveryOpened });
                expect(recoveryOpened).not.toHaveBeenCalled();
                expect(migrations).toEqual([200]);
            });
            const downgraded = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: scope.serverId });
            if (!downgraded) throw new Error('Conversion did not retain the device credential');
            await expect(fetchAccountEncryptionCurrentness(downgraded, { request })).resolves.toMatchObject({ mode: 'plain' });
            expect(await serverAuth.verifyToken((await signInWithPassword()).token)).toMatchObject({ userId: scope.accountId });
        }, signIn, enroll);
    } finally { prompt.mockRestore(); database.resetEnv(); }
});

async function createPlainSession({ credentials, request }: CurrentAccount, name: string) {
    const fields = buildSessionMetadataEnvelopeCreateFields({ credentials: { token: credentials.token, encryption: null },
        accountEncryptionMode: 'plain', storedContentMode: 'plain', agentState: null, metadata: { name, path: `/workspace/${name}` },
        writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }) });
    const response = await request('/v1/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag: name, encryptionMode: 'plain', dataEncryptionKey: null, ...fields }) });
    const body = await response.json();
    expect(response.status, JSON.stringify({ error: body.error, code: body.code })).toBe(200);
    return { id: V2SessionByIdResponseSchema.parse(body).session.id, path: `/workspace/${name}` };
}

/** A 0.2 schedule that writes to a Session, stored in the Account's own mode, with the Runs it already had on this version. */
async function createReleasedSessionSchedule(fixture: CurrentAccount, mode: 'plain' | 'e2ee', ranAs: readonly ('trigger' | 'manual')[], measuredRunCount?: number) {
    const { credentials, request, scope: { accountId } } = fixture;
    if (!isLegacyAuthCredentials(credentials)) throw new Error('The released schedule requires the fixture Recovery Key');
    const session = await (mode === 'e2ee' ? createLayoutOneSession : createPlainSession)(fixture, 'scheduled');
    const secret = decodeBase64(credentials.secret, 'base64url');
    const machineId = randomUUID();
    const machine = { host: 'scheduled-computer', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' };
    await db.machine.create({ data: { id: machineId, accountId, installationId: randomUUID(), metadataVersion: 1,
        ...(mode === 'e2ee' ? { metadata: encodeBase64(encryptLegacy(machine, secret)) } : { metadata: encodePlainMachineStoredContent(machine),
            dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)) }) } });
    await db.accessKey.create({ data: { accountId, machineId, sessionId: session.id, data: 'opaque-access' } });
    const payload = { directory: session.path, prompt: 'Scheduled message', agent: 'claude', existingSessionId: session.id };
    const template = JSON.stringify(mode === 'plain' ? { kind: 'happier_automation_template_plain_v1', existingSessionId: session.id, payload }
        : { kind: 'happier_automation_template_encrypted_v1', existingSessionId: session.id,
        payloadCiphertext: sealAccountScopedBlobCiphertext({ kind: 'automation_template_payload', material: { type: 'legacy', secret },
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), randomBytes: nacl.randomBytes,
            payload }) });
    const automation = await db.automation.create({ data: { accountId, name: 'Scheduled message', targetType: 'existing_session',
        templateVersion: 1, templateCiphertext: template, assignments: { create: { machineId } },
        triggers: { create: { id: randomUUID(), kind: 'schedule', scheduleKind: 'cron', scheduleExpr: '* * * * *' } } }, include: { triggers: true } });
    const triggerId = AutomationTriggerIdSchema.parse(automation.triggers[0]?.id);
    const { signedXWingRecipient } = await fetchAccountEncryptionCurrentness(credentials, { request });
    const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
        definition: { version: 1, inputs: [], defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            blocks: [{ kind: 'step', id: 'message', document: { text: 'Scheduled message', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] },
        context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId, directory: session.path, checkoutRootPath: session.path } },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } } });
    const at = Date.now() - 60_000;
    const runs: string[] = [];
    const causes = [
        { kind: 'trigger' as const, triggerId, triggerRevision: 0, triggerKind: 'schedule' as const, occurredAt: at, evidence: { scheduledFor: at },
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor: at } }) },
        { kind: 'manual' as const, invokedAt: at },
    ];
    const retainedCauses = measuredRunCount === undefined
        ? causes.filter(cause => ranAs.includes(cause.kind))
        : Array.from({ length: measuredRunCount }, () => causes[1]!);
    const measuredRuns: Extract<NonNullable<Parameters<typeof db.automationRun.createMany>[0]>['data'], unknown[]> = [];
    const measuredInvocations: Extract<NonNullable<Parameters<typeof db.workflowRunInvocation.createMany>[0]>['data'], unknown[]> = [];
    for (const cause of retainedCauses) {
        const runId = randomUUID();
        const [rootId, stepId] = [randomUUID(), randomUUID()];
        const key = mode === 'plain' ? null : await createResourceDataKey({ credentials: {
            encryptionUnavailable: undefined,
            encryption: { type: 'legacy' as const, secret } }, mode, suite: 'self', purpose: 'workflow-run' });
        const sealing = key?.mode === 'e2ee' ? { mode: 'e2ee' as const, runDataKey: key.dataKey, randomBytes: nacl.randomBytes }
            : { mode: 'plain' as const };
        const accepted = sealWorkflowRunAcceptedEnvelopesV1({ ...sealing, accountId, runId, acceptedSnapshot });
        const checkpoint = encodeStoredText(serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ ...sealing,
            binding: { v: 1, purpose: 'checkpoint', accountId, runId },
            checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '2', frontier: { nextBlockOrdinal: 1, paused: false } } })));
        const invocation = (id: string, sequence: number, parentRecordId: string | null) => ({ id, sequence: BigInt(sequence), parentRecordId,
            memberOrdinal: 0n, attempt: 0n, contentRevision: 3n, lifecycle: 'completed' as const,
            contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ ...sealing,
                binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: id, sequence: String(sequence), parentRecordId, memberOrdinal: '0', attempt: '0' },
                progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: parentRecordId ? 'message' : '$root', scope: [] },
                    blockKind: parentRecordId ? 'step' : 'root', attempt: '0', logicalInvocationRecordId: id } })) });
        const data = { id: runId, accountId, linkedAccountId: accountId, automationId: automation.id, state: 'succeeded' as const,
            scheduledAt: new Date(at), dueAt: new Date(at), finishedAt: new Date(), workflowCustodyState: 'settled' as const, revision: 6,
            ...encodeAutomationRunCause(cause), claimedByMachineId: machineId,
            executionInputEnvelope: JSON.stringify({ kind: 'happier_automation_run_execution_input_v1', targetType: 'existing_session',
                templateVersion: 1, templateCiphertext: template,
                origin: cause.kind === 'manual' ? { kind: 'manual', invokedAt: at } : { kind: 'scheduled', scheduledFor: at } }),
            workflowAcceptedSnapshotEnvelope: accepted.acceptedEnvelope, workflowDisplaySummaryEnvelope: accepted.displayEnvelope,
            workflowHasCleanup: accepted.hasCleanup,
            workflowCheckpointEnvelope: checkpoint.value, workflowCheckpointEnvelopeBytes: checkpoint.bytes };
        const invocations = [invocation(rootId, 0, null), invocation(stepId, 1, rootId)];
        if (measuredRunCount !== undefined && mode === 'plain') {
            measuredRuns.push(data);
            measuredInvocations.push(...invocations.map(row => ({ ...row, runId })));
        } else {
            await db.automationRun.create({ data: { ...data, workflowInvocations: { create: invocations } } });
        }
        if (key?.mode === 'e2ee' && signedXWingRecipient) await db.workflowRunDataKeyEnvelope.create({ data: { runId, recipientAccountId: accountId,
            recipientContentPublicKeyFingerprint: projectVerifiedOtherResourceRecipientV1(signedXWingRecipient.binding).bindingFingerprint,
            encryptedDataKey: new Uint8Array(decodeBase64(key.dataEncryptionKey)) } });
        runs.push(runId);
    }
    for (const rows of portableQueryChunks({ values: measuredRuns, bindingsPerValue: row => Object.keys(row).length })) {
        await db.automationRun.createMany({ data: [...rows] });
    }
    for (const rows of portableQueryChunks({ values: measuredInvocations, bindingsPerValue: row => Object.keys(row).length })) {
        await db.workflowRunInvocation.createMany({ data: [...rows] });
    }
    const readContent = async () => ({
        template: (await db.automation.findUniqueOrThrow({ where: { id: automation.id } })).templateCiphertext,
        snapshots: (await db.automationRun.findMany({ where: measuredRunCount === undefined ? { id: { in: runs } } : { automationId: automation.id },
            select: { workflowAcceptedSnapshotEnvelope: true } }))
            .map(run => JSON.parse(run.workflowAcceptedSnapshotEnvelope ?? 'null')?.t),
        runKeys: await db.workflowRunDataKeyEnvelope.count({ where: measuredRunCount === undefined ? { runId: { in: runs } } : { run: { automationId: automation.id } } }),
    });
    /** The next Run as the assigned computer gets it from the Home. */
    const startNextRun = async () => {
        const run = await runAutomationNow({ accountId, automationId: automation.id });
        if (!run) throw new Error('The schedule did not start a Run');
        const claimed = await claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000, scope: 'workflow' });
        const { state, errorCode } = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
        if (claimed.run) await db.automationRun.update({ where: { id: claimed.run.id }, data: { state: 'succeeded', finishedAt: new Date() } });
        return { started: claimed.run?.id === run.id, state, errorCode };
    };
    return { sessionId: session.id, automationId: automation.id, template, readContent, startNextRun };
}

it.skipIf(measureOnPostgres)('asks again in the switch review after the SQLite Home rolls back on its deadline', async () => {
    await withCurrentAccount(async fixture => {
        const schedule = await createReleasedSessionSchedule(fixture, 'plain', ['trigger', 'manual']);
        const previousTimeout = process.env.HAPPIER_DB_TX_TIMEOUT_MS;
        const previousMaxRetries = process.env.HAPPIER_DB_TX_MAX_RETRIES;
        let submissions = 0;
        let refusal: unknown;
        // Hold the real SQLite write in the transaction until it exceeds the operation's DB budget.
        await db.$executeRawUnsafe(`CREATE TRIGGER "slow_run_history_migration"
            AFTER UPDATE OF "workflowAcceptedSnapshotEnvelope" ON "AutomationRun"
            BEGIN
                SELECT SUM(length(randomblob(1048576))) FROM (
                    WITH RECURSIVE ticks(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM ticks WHERE i < 768)
                    SELECT i FROM ticks
                );
            END`);
        setRuntimeFetch(async (input, init) => {
            if (init?.method !== 'POST' || new URL(String(input)).pathname !== '/v1/account/encryption/migrate') {
                return homeFetch(input, init);
            }
            submissions++;
            process.env.HAPPIER_DB_TX_TIMEOUT_MS = '1000';
            process.env.HAPPIER_DB_TX_MAX_RETRIES = '0';
            try {
                const response = await homeFetch(input, init);
                expect(response.status).toBe(413);
                refusal = await response.clone().json();
                return response;
            } finally {
                if (previousTimeout === undefined) delete process.env.HAPPIER_DB_TX_TIMEOUT_MS;
                else process.env.HAPPIER_DB_TX_TIMEOUT_MS = previousTimeout;
                if (previousMaxRetries === undefined) delete process.env.HAPPIER_DB_TX_MAX_RETRIES;
                else process.env.HAPPIER_DB_TX_MAX_RETRIES = previousMaxRetries;
            }
        });
        try {
            await withEncryptionSettings(fixture, async (toggle, alert) => {
                let again: ReturnType<typeof holdNativeConfirmation> | undefined;
                let work: Promise<void> | undefined;
                await toggle(true, {
                    inspectReview: summary => {
                        expect(summary).not.toContain('settingsAccount.encryptionRetainedFinishedRunsPlain');
                        expect(submissions).toBe(0);
                        again = holdNativeConfirmation();
                    },
                    running: started => { work = started; },
                });
                try {
                    const outcome = await Promise.race([
                        work?.then(() => 'settled'),
                        vi.waitFor(() => {
                            expect(again?.presented).toEqual(['review']);
                            return 'reviewed';
                        }, { timeout: 30_000 }),
                    ]);
                    expect(outcome).toBe('reviewed');
                    const review = vi.mocked(Modal.show).mock.calls
                        .filter(([config]) => config.chrome?.testID === 'actions.confirmation-review.modal').at(-1)?.[0];
                    expect(review?.chrome).toMatchObject({
                        subtitle: expect.stringContaining('settingsAccount.encryptionRetainedFinishedRunsPlain'),
                    });
                    expect(submissions).toBe(1);
                } finally {
                    await act(async () => { again?.settle(false); await work; });
                }
                expect(alert).not.toHaveBeenCalled();
                expect(submissions).toBe(1);
                expect(refusal).toEqual({ error: 'migration_too_large', reason: 'transaction_deadline' });
            });
        } finally {
            setRuntimeFetch(homeFetch);
            await db.$executeRawUnsafe('DROP TRIGGER "slow_run_history_migration"');
        }
        expect((await schedule.readContent()).snapshots).toEqual(['plain', 'plain']);
        expect((await db.account.findUniqueOrThrow({ where: { id: fixture.scope.accountId } })).encryptionMode).toBe('plain');
    }, 'plain-created');
});

it.each([
    { from: 'e2ee', ranAs: [], session: 'kept', password: false },
    { from: 'e2ee', ranAs: ['trigger'], session: 'kept', password: false },
    { from: 'e2ee', ranAs: ['trigger', 'manual'], session: 'kept', password: true },
    { from: 'e2ee', ranAs: ['trigger'], session: 'deleted', password: false },
    { from: 'e2ee', ranAs: [], session: 'archived', password: false },
    { from: 'plain', ranAs: [], session: 'kept', password: false },
    { from: 'plain', ranAs: ['trigger'], session: 'kept', password: false },
] as const)('switches encryption both ways with a 0.2 schedule for a Session: from $from, Runs $ranAs, Session $session, password $password', async ({ from, ranAs, session, password }) => {
    database.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: '' });
    const prompt = vi.spyOn(Modal, 'prompt').mockResolvedValue(accountPassword);
    try {
        await withCurrentAccount(async fixture => {
            if (password) await enrollPassword(fixture);
            const schedule = await createReleasedSessionSchedule(fixture, from, ranAs);
            if (session === 'deleted') {
                expect((await fixture.request(`/v1/sessions/${schedule.sessionId}`, { method: 'DELETE' })).status).toBe(200);
            }
            if (session === 'archived') await db.session.update({ where: { id: schedule.sessionId }, data: { archivedAt: new Date() } });
            await withEncryptionSettings(fixture, async (toggle, alert) => {
                const directions = from === 'e2ee' ? ['plain', 'e2ee'] as const : ['e2ee', 'plain'] as const;
                for (const [index, mode] of directions.entries()) {
                    await toggle(mode === 'e2ee');
                    expect(migrations, JSON.stringify({ alerts: alert.mock.calls, requests: homeRequests.slice(-30) }))
                        .toEqual(directions.slice(0, index + 1).map(() => 200));
                    const content = await schedule.readContent();
                    expect(content).toMatchObject({ snapshots: ranAs.map(() => mode === 'e2ee' ? 'encrypted' : 'plain'),
                        runKeys: mode === 'e2ee' ? ranAs.length : 0 });
                    // An encrypted Session keeps its message encrypted in every Account mode.
                    if (from === 'e2ee') expect(content.template).toBe(schedule.template);
                    if (session !== 'kept') continue;
                    // On an unencrypted Account that message waits until the person saves the schedule again.
                    expect(await schedule.startNextRun()).toEqual(from === 'e2ee' && mode === 'plain'
                        ? { started: false, state: 'failed', errorCode: 'automation_rearm_required' }
                        : { started: true, state: 'claimed', errorCode: null });
                }
            });
        }, from === 'e2ee' ? 'recovery' : 'plain-created');
    } finally { prompt.mockRestore(); database.resetEnv(); }
});

it.each([
    { count: 2, decision: 'accept', attempts: [2, 1], expectedMode: 'plain' },
    { count: 2, decision: 'cancel', attempts: [2], expectedMode: 'e2ee' },
    { count: 2, decision: 'agent has no App confirmation', attempts: [2], expectedMode: 'e2ee' },
    { count: 4, decision: 'deadline at every size', attempts: [4, 2, 1, 0], expectedMode: 'e2ee' },
    { count: 1, decision: 'accept no finished Run conversion', attempts: [1, 0], expectedMode: 'plain' },
    { count: 0, decision: 'nothing to reduce', attempts: [0], expectedMode: 'e2ee' },
    { count: 2, decision: 'ordinary size refusal', attempts: [2], expectedMode: 'e2ee' },
] as const)('reduces converted Run history after a rolled-back deadline: $decision', async ({ count, decision, attempts, expectedMode }) => {
    await withCurrentAccount(async fixture => {
        const { credentials, scope, request } = fixture;
        await createReleasedSessionSchedule(fixture, 'e2ee', [], count);
        const counts: number[] = [];
        const confirmFinishedRunHistory = vi.fn(async ({ reason }: { reason: 'initial' | 'transaction_deadline' }) => {
            if (reason === 'initial') expect(counts).toEqual([]);
            else expect(counts.at(-1)).toBeGreaterThan(0);
            await expect(fetchAccountEncryptionCurrentness(credentials, { request })).resolves.toMatchObject({ mode: 'e2ee' });
            return reason === 'initial' || decision !== 'cancel';
        });
        setRuntimeFetch((input, init) => {
            if (init?.method !== 'POST' || new URL(String(input)).pathname !== '/v1/account/encryption/migrate') {
                return homeFetch(input, init);
            }
            const posted = JSON.parse(String(init.body));
            counts.push(posted.automations.runs.length);
            if (counts.length === 1 || decision === 'deadline at every size') {
                return Promise.resolve(Response.json({ error: 'migration_too_large',
                    ...(decision === 'ordinary size refusal' ? {} : { reason: 'transaction_deadline' }) }, { status: 413 }));
            }
            return homeFetch(input, init);
        });
        try {
            const options = { credentials, settingsScope: scope,
                profile: { connectedServicesV2: [], connectedAccountsV4: [], linkedProviders: [] },
                accountEncryptionMode: 'e2ee' as const, toMode: 'plain' as const,
                admitSettings: async () => {},
                ...(decision === 'agent has no App confirmation' ? {} : { confirmFinishedRunHistory }),
                persistCredentials: async (next: AuthCredentials) => {
                    const written = await TokenStorage.setCredentialsForServerUrlWithRollback(homeUrl, { serverId: scope.serverId }, next);
                    if (!written) throw new Error('Could not persist the fixture credentials');
                    return { kind: 'completed' as const };
                },
            };
            const result = convertAccountEncryptionMode(options);
            if (expectedMode === 'plain') await expect(result).resolves.toEqual({ mode: 'plain' });
            else if (decision === 'cancel') await expect(result).resolves.toBeNull();
            else if (decision === 'agent has no App confirmation') {
                await expect(result).rejects.toMatchObject({ code: 'confirmation_required' });
            } else await expect(result).rejects.toMatchObject({ status: 413 });
            expect(counts).toEqual(attempts);
            if (decision === 'agent has no App confirmation') {
                expect(confirmFinishedRunHistory).not.toHaveBeenCalled();
            } else if (count > 0 && decision !== 'ordinary size refusal') {
                const retainedCounts = decision === 'deadline at every size' ? [2, 3, 4] : [1];
                expect(confirmFinishedRunHistory.mock.calls).toEqual([
                    [{ retained: 0, reason: 'initial' }],
                    ...retainedCounts.map(retained => [{ retained, reason: 'transaction_deadline' }]),
                ]);
            } else {
                expect(confirmFinishedRunHistory.mock.calls).toEqual([[{ retained: 0, reason: 'initial' }]]);
            }
            await expect(db.account.findUniqueOrThrow({ where: { id: scope.accountId } })).resolves.toMatchObject({ encryptionMode: expectedMode });
            const rows = await db.automationRun.findMany({ where: { accountId: scope.accountId } });
            expect(rows).toHaveLength(count);
            expect(rows.filter(row => JSON.parse(row.workflowAcceptedSnapshotEnvelope!).t === 'plain'))
                .toHaveLength(decision === 'accept' ? 1 : 0);
            if (decision === 'accept') {
                const { confirmFinishedRunHistory: _confirm, ...unattended } = options;
                const currentCredentials = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: scope.serverId });
                if (!currentCredentials) throw new Error('Missing fixture credentials after switch');
                expect(isLegacyAuthCredentials(credentials)).toBe(true);
                if (!isLegacyAuthCredentials(credentials)) throw new Error('Missing fixture recovery key');
                setRuntimeFetch(homeFetch);
                const reopened = await restoreServerAccountForTest({ serverUrl: homeUrl, serverIdentityId: homeId,
                    accountId: scope.accountId, credentials: currentCredentials, request: homeFetch,
                    configureSocket: configureConnectedServerSocketBoundaryWithoutInitialCurrentness });
                storage.setState({ isDataReady: true });
                const show = vi.mocked(Modal.show);
                const originalShow = show.getMockImplementation();
                show.mockImplementation(config => {
                    const props = config.props;
                    if (props && typeof props === 'object' && 'onEntered' in props && typeof props.onEntered === 'function') {
                        const enter = props.onEntered;
                        queueMicrotask(() => enter({ secret: decodeBase64(credentials.secret, 'base64url') }));
                    }
                    return 'recovery-entered';
                });
                try {
                    await expect(convertAccountEncryptionMode({ ...unattended, credentials: currentCredentials,
                        settingsScope: { ...scope, serverId: reopened.serverId }, accountEncryptionMode: 'plain', toMode: 'e2ee',
                    })).resolves.toEqual({ mode: 'e2ee' });
                } finally {
                    if (originalShow) show.mockImplementation(originalShow);
                    else show.mockReset();
                    reopened.dispose();
                }
                await expect(db.account.findUniqueOrThrow({ where: { id: scope.accountId } }))
                    .resolves.toMatchObject({ encryptionMode: 'e2ee' });
            }
        } finally { setRuntimeFetch(homeFetch); }
    });
});

it('presents the restore step and leaves storage encrypted when a data-key device has no content root', async () => {
    await withCurrentAccount(async fixture => {
        const { scope, credentials, request } = fixture;
        await expect(convertAccountEncryptionMode({ credentials, settingsScope: scope,
            profile: { connectedServicesV2: [], connectedAccountsV4: [], linkedProviders: [] },
            accountEncryptionMode: 'e2ee', toMode: 'plain', admitSettings: async () => {},
            persistCredentials: async () => { throw new Error('A refused transition cannot persist credentials'); },
        })).rejects.toMatchObject({ code: 're_link_required' });
        await withEncryptionSettings(fixture, async (toggle, alert) => {
            await toggle(false, { refusesFirst: true });
            expect(alert).toHaveBeenCalledWith('common.error', 'machineSignIn.needsRecoveryKeyDevice');
            expect(migrations).toEqual([]);
            await expect(fetchAccountEncryptionCurrentness(credentials, { request })).resolves.toMatchObject({ mode: 'e2ee' });
        });
    }, 'data-key');
});


it.runIf(measure).each([501, 2_000, 5_000])('measures a populated Home switching %i Workflow Runs', async runCount => {
    database.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: '' });
    const automate = await import('@/sync/ops/account/buildAccountEncryptionMigrationAutomations');
    const build = automate.buildAccountEncryptionMigrationAutomations;
    let clientMs = 0;
    const sealing = vi.spyOn(automate, 'buildAccountEncryptionMigrationAutomations').mockImplementation(async input => {
        const startedAt = performance.now();
        try { return await build(input); }
        finally { clientMs += performance.now() - startedAt; }
    });
    const events: Array<Parameters<NonNullable<typeof observeHome>>[0]> = [];
    observeHome = event => {
        if (event.path === '/v1/account/encryption/migrate/automations/inventory'
            || event.path === '/v1/account/encryption/migrate') events.push(event);
    };
    try {
        await withCurrentAccount(async fixture => {
            const schedule = await createReleasedSessionSchedule(fixture, 'plain', [], runCount);
            const where = { id: fixture.scope.accountId };
            const provider = measureOnPostgres ? 'postgres' : 'sqlite';
            const { timeoutMs } = readDatabaseTransactionTimeoutsFromEnv(process.env, provider);
            const mayReachDeadline = measureOnPostgres && runCount === 5_000;
            const readRetainedRows = () => db.automationRun.findMany({
                where: { automationId: schedule.automationId },
                orderBy: { id: 'asc' },
                include: { workflowInvocations: { orderBy: { id: 'asc' } } },
            });
            await withEncryptionSettings(fixture, async (toggle, alert) => {
                for (const enable of [true, false]) {
                    events.length = 0;
                    clientMs = 0;
                    const before = mayReachDeadline ? await readRetainedRows() : undefined;
                    const source = mayReachDeadline ? await schedule.readContent() : undefined;
                    await toggle(enable);
                    const mode = enable ? 'e2ee' : 'plain';
                    const post = events.find(event => event.method === 'POST');
                    console.info(JSON.stringify({ db: provider, runCount, mode, timeoutMs, clientMs, events }));
                    expect(events.find(event => event.method === 'GET')?.status).toBe(200);
                    const account = await db.account.findUniqueOrThrow({ where, select: { encryptionMode: true } });
                    const content = await schedule.readContent();
                    if (mayReachDeadline && post?.status === 413) {
                        expect(alert).toHaveBeenCalledWith('common.error', 'settingsAccount.encryptionRequestTooLarge');
                        expect(account.encryptionMode).toBe(enable ? 'plain' : 'e2ee');
                        expect(content).toEqual(source);
                        expect(await readRetainedRows()).toEqual(before);
                        return;
                    }
                    expect(post?.status, JSON.stringify(alert.mock.calls)).toBe(200);
                    expect(post?.replay?.status).toBe(200);
                    expect(account.encryptionMode).toBe(mode);
                    expect(content.snapshots).toEqual(Array(runCount).fill(enable ? 'encrypted' : 'plain'));
                    expect(content.runKeys).toBe(enable ? runCount : 0);
                }
            });
        }, 'plain-created');
    } finally { observeHome = undefined; sealing.mockRestore(); database.resetEnv(); }
}, 300_000);
