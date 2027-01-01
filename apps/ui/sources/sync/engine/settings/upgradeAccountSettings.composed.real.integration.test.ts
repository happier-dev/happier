import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createReleasedTokenGenerator } from '../../../../../../packages/privacy-kit/src/modules/tokens/releasedToken.testkit';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountSettingsUpgradeInputV1Schema } from '@happier-dev/protocol/account/settings/accountSettingsUpgradeV1';
import { ACP_CATALOG_ROWS_ROUTE_V1, openAcpCatalogContentV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { accountSettingsParse, readAccountAttentionDeliveryPolicy } from '@happier-dev/protocol/account/settings/accountSettings';
import { openSessionStartPresetV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { NOTIFICATION_CHANNELS_ROUTE_V1, openNotificationChannelCatalogContentV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { resolveTerminalHost } from '@happier-dev/protocol/actions/settings/accountSettingBindings';
import { applyNotificationChannelPreferencePatchToRawSettings } from '@happier-dev/protocol/actions/settings/notificationPreferenceMutations';
import { deriveSavedSecretImportResourceIdV1, listAccountSettingsSavedSecretReferences, resolveAccountSettingsVoiceCredentialSource, type SavedSecretImportSourceV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { formatSharedSavedSecretRefV1, parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { buildMachineContentRootUpgradePathV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { SHARED_SAVED_SECRET_ACTION_PATHS_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION }
    from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { AccountSettingsStoredContentEnvelopeSchema } from '@happier-dev/protocol/account/settings/accountSettingsStoredContentEnvelope';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveSettingsSecretsKeySetV1, encryptSecretStringV1 } from '@happier-dev/protocol/crypto/settingsSecretStringsV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, openMcpServerCatalogContentV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { openConnectedAccountCatalogContentV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { isLaunchProfileV2 } from '@happier-dev/protocol/profiles/read';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';

import { authGetTokenAtEndpoint } from '@/auth/flows/getToken';
import { exchangeOpenHomeLegacyCredentialOnce } from '@/auth/flows/legacyHomeCredentialExchange';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { readOwnSignInId } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { finishLaunchCurtain, holdLaunchCurtain, resetLaunchCurtainForTests } from '@/boot/launchCurtain';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { resolveStrictV2ProfileSecretReadiness } from '@/components/sessions/new/modules/resolveStrictV2ProfileSecretReadiness';
import { encodeBase64 } from '@/encryption/base64';
import { readConnectedAccountCatalogRowInContext } from '@/sync/api/account/apiConnectedAccountCatalog';
import { deleteProfileRecord, readProfileCatalogInContext, writeProfileRecord } from '@/sync/api/account/apiProfileCatalog';
import { readSavedSecretCatalogLabelsInContext, readSavedSecretReferenceInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { createAccountSettingsStoredContentReader } from '@/sync/domains/settings/accountSettingsNormalization';
import { resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { mutateConnectedAccountPurposeDefaultsInContext } from '@/sync/ops/connectedAccounts/connectedAccountPurposeDefaults';
import { createUiProfileActionExecuteV1 } from '@/sync/ops/actions/profileActionDeps';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { storage } from '@/sync/domains/state/storage';
import { upsertSessionTag } from '@/sync/ops/sessionOrganization/upsertSessionTag';
import { getSavedSecretCatalogSnapshot } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { parseToken } from '@/utils/auth/parseToken';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { deriveLegacyAccountContentKey } from '@/sync/encryption/encryption';
import type { InvalidateSync } from '@/utils/sessions/sync';
import { deriveVoiceCredentialBindingIdentityV1, VoiceProviderContributionSchema } from '@happier-dev/protocol/plugins/contributions/voice';
import { readLocalConversationVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { normalizeVoiceSettingsLocalDelta } from '@/sync/domains/settings/voiceSettingsPersistence';
import { settingsDefaults, settingsParse } from '@/sync/domains/settings/settings';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import releasedSettings from './releasedAccountSettings.v0.2.28.fixture.json';
import releasedDefaults from './releasedAccountSettingsDefaults.v0.2.28.fixture.json';
import releasedVoiceDefault from './releasedVoiceDefault.v0.2.28.fixture.json';
import { readAccountSettingsUpgradeFailure, readRetainedAccountSettingsUpgradeCapture, readRetainedAccountSettingsUpgradeItems } from './accountSettingsUpgradeOpening';
import { deleteRetainedAccountSettingsUpgradeItem } from './upgradeAccountSettings';
import { restoreAccountSettingsFromHistorySnapshot } from './accountSettingsHistoryRestore';

import { resolveForegroundProfileSavedSecretEnvironment } from '../../../../../cli/src/daemon/agentRuntime/resolveForegroundProfileSavedSecretEnvironment';
import { resolveSpawnChildEnvironment } from '../../../../../cli/src/daemon/spawn/resolveSpawnChildEnvironment';
import { projectAdmittedSpawnProfileValues } from '../../../../../cli/src/daemon/spawn/resolveSpawnLaunchProfileDefaults';
import { createAdmittedPluginRuntimeFixture } from '../../../../../cli/src/plugins/testkit/admittedRuntime';
import { readProfilesFromAccountSettings } from '../../../../../cli/src/settings/profiles/readProfilesFromAccountSettings';
import { homeSavedSecretFixture, withSavedSecretMaterializer } from '../../../../../cli/src/settings/secrets/savedSecretCatalog.testkit';
import { readVoiceSpeechSettingsSnapshot } from '../../../../../cli/src/api/machine/voiceSpeechSettings';
import { createIsolatedFakeClaudeControlShim } from '../../../../../../packages/tests/src/testkit/fakeClaude';
import { releasedClaudePreset, releasedTypedClaudePreset } from '../../../../../../packages/tests/src/testkit/releasedClaudePreset';
import { PLUGIN_MANIFEST as GOOGLE_VOICE } from '../../../../../../packages/plugins/google/src/manifest';
import { PLUGIN_MANIFEST as OPENAI_COMPAT_VOICE } from '../../../../../../packages/plugins/openai-compat/src/manifest';
import { accountRoutes } from '../../../../../server/sources/app/api/routes/account/accountRoutes';
import { artifactsRoutes } from '../../../../../server/sources/app/api/routes/artifacts/artifactsRoutes';
import { authRoutes } from '../../../../../server/sources/app/api/routes/auth/authRoutes';
import { resolveLegacyServiceAccountTokenIdentityFields } from '../../../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/identity';
import { sessionRoutes } from '../../../../../server/sources/app/api/routes/session/sessionRoutes';
import { featuresRoutes } from '../../../../../server/sources/app/api/routes/features/featuresRoutes';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { db } from '../../../../../server/sources/storage/db';

installTokenStorageWebPlatformMocks();
installDisconnectedServerSocketBoundary();

const homeId = 'srv_released_account_upgrade';
const homeUrl = 'https://released-account-upgrade.test';
const cloudUrl = 'https://api-alpha.happier.dev';
let activeHomeUrl = homeUrl;
const promotePath = '/v1/account/saved-secrets/resources/promote';
const timeout = 180_000;
const bytes = (length: number) => new Uint8Array(randomBytes(length));

type Json = Record<string, unknown>;
type Mode = 'plain' | 'e2ee';
type Intercept = (path: string, init: RequestInit | undefined, forward: () => Promise<Response>) => Promise<Response | null>;

let database: LightSqliteHarness;
let app: ReturnType<typeof createAuthenticatedTestApp>;
let device: ReturnType<typeof installLocalStorageMock>;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let intercept: Intercept | null = null;
let releasedSignIns: Awaited<ReturnType<typeof createReleasedTokenGenerator>>;

beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'released-account-upgrade-', initAuth: true, initEncrypt: true, env: {
        AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_AUTH_REQUIRE_KEY_CHALLENGE_V2: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
        HAPPIER_PUBLIC_SERVER_URL: homeUrl, HAPPIER_SERVER_IDENTITY_ID: homeId,
    } });
    app = createAuthenticatedTestApp({ authentication: 'real' });
    authRoutes(app);
    accountRoutes(app);
    artifactsRoutes(app);
    featuresRoutes(app);
    sessionRoutes(app);
    await app.ready();
    // The released 0.2 signer: `createToken(accountId)` without a recorded sign-in.
    releasedSignIns = await createReleasedTokenGenerator({ service: 'handy', seed: process.env.HANDY_MASTER_SECRET! });
}, timeout);
beforeEach(() => { device = installLocalStorageMock(); intercept = null; });
afterEach(async () => {
    await connection?.dispose();
    connection = undefined;
    activeHomeUrl = homeUrl;
    database.resetEnv();
    resetRuntimeFetch();
    device.restore();
});
afterAll(async () => { await app?.close(); await database?.close(); });

// The Home's routes, services and database are real; only the network hop is replaced.
const requestHome: NonNullable<Parameters<typeof setRuntimeFetch>[0]> = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== activeHomeUrl) throw new Error('Unexpected Home');
    const forward = async () => {
        const result = await app.inject({ method: (init?.method ?? 'GET') as 'GET', url: url.pathname + url.search,
            headers: Object.fromEntries(new Headers(init?.headers)), ...(init?.body ? { payload: String(init.body) } : {}) });
        return new Response(result.rawPayload.length ? new Uint8Array(result.rawPayload) : null, { status: result.statusCode,
            headers: { 'Content-Type': String(result.headers['content-type'] ?? 'application/json') } });
    };
    return await intercept?.(url.pathname, init, forward) ?? forward();
};

async function createAccount(mode: Mode) {
    if (mode === 'plain') {
        const { id } = await db.account.create({ data: { encryptionMode: 'plain' } });
        return { id, mode, secret: null, credentials: { token: await createAccountTokenForTests(id, { kind: 'account', authority: 'present_user', signIn: 'new' }) } };
    }
    setRuntimeFetch(requestHome);
    const secret = bytes(32);
    const { token } = await authGetTokenAtEndpoint({ endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId, secret, requireKeyChallengeV2: true });
    const id = parseToken(token);
    // From before the upgrade: no post-quantum key yet, and a 0.2 sign-in the App still has to exchange.
    await db.account.update({ where: { id }, data: { legacySignInsRevoked: false } });
    const credentials = { token: await releasedSignIns.new({ user: id, extras: { tokenEpoch: 0 } }), secret: encodeBase64(secret, 'base64url') };
    return { id, mode, secret, credentials };
}
type TestAccount = Awaited<ReturnType<typeof createAccount>>;

/** A value the way 0.2 stored it in this kind of Account. */
function storedSecret(account: TestAccount, value: string) {
    return account.secret ? { _isSecretValue: true, encryptedValue: encryptSecretStringV1(value,
        deriveSettingsSecretsKeySetV1({ type: 'legacy', secret: account.secret }).writeKey, bytes) } : { _isSecretValue: true, value };
}
/** The same settings with their secrets as this kind of Account holds them. */
function withStoredSecrets(account: TestAccount, value: unknown): unknown {
    if (Array.isArray(value)) return value.map(entry => withStoredSecrets(account, entry));
    if (value === null || typeof value !== 'object') return value;
    if ('_isSecretValue' in value && 'value' in value) return storedSecret(account, String(value.value));
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withStoredSecrets(account, entry)]));
}
const codex = 'agent:happier.agent.codex/codex';
const { allowCrossMachine: _crossMachine, ...spawnPolicy } = releasedSettings.sessionAgentSpawnPolicyV1;
const calmSessionRow = { top: ['title', 'status'], middle: ['currentWork', 'spacer', 'agents', 'progress'], bottom: [] as string[],
    hidden: ['project', 'machine', 'branch', 'engine', 'pullRequest', 'changes', 'latestMessage', 'tags'], keepLines: false };
const sessionRowWithAgentCount = { preset: 'custom', custom: calmSessionRow };
const detailedSessionRowWithAgentCount = { preset: 'custom', custom: { ...calmSessionRow, bottom: ['branch', 'spacer', 'pullRequest', 'changes'],
    hidden: ['project', 'machine', 'engine', 'latestMessage', 'tags'] } };
const compactSessionRowWithAgentCount = { preset: 'custom', custom: { ...calmSessionRow, top: ['title', 'spacer', 'agents', 'progress', 'status'], middle: [],
    hidden: ['currentWork', ...calmSessionRow.hidden] } };
/** The upgrade takes these out of Settings; what stands here is what 0.3 Settings hold instead. The rest went into rows. */
const movedByUpgrade: Readonly<Record<string, Json>> = {
    sessionListAgentActivityCountEnabled: { collectionDisplayPreferencesV1: { sessionWork: { rowLayout: detailedSessionRowWithAgentCount } } },
    secrets: {}, profiles: {}, secretBindingsByProfileId: {}, profileEnabledById: {}, promptStacksV1: {}, inferenceOpenAIKey: {}, voice: {},
    acpCatalogSettingsV1: {}, connectedServicesDefaultAuthByAgentIdV1: {}, connectedServicesAdditionalDefaultAuthByAgentIdV1: {}, notificationChannelsV1: {},
    mcpServersSettingsV1: { mcpServersStrictMode: true },
    notificationsSettingsV1: { notificationsSettingsV1: { readyIncludeMessageText: true } },
    sessionExtendedTerminalHost: {}, sessionExtendedTerminalHostByMachineId: {},
    sessionTerminalHostByMachineId: { sessionTerminalHostByMachineId: { ...releasedSettings.sessionTerminalHostByMachineId, laptop: 'herdr_core' } },
    sessionAgentSpawnPolicyV1: { sessionAgentSpawnPolicyV1: spawnPolicy },
};
const addedByUpgrade = ['mcpServersStrictMode', 'attentionDeliveryPolicyV1', 'voiceSettingsV1'];
const actionChoice = { enabled: false, disabledSurfaces: ['ui', 'voice'], approvalRequiredSurfaces: ['agent', 'mcp'], enabledPlacements: ['agent_input_chips'],
    disabledPlacements: ['session_header'], toolExposureModes: { cli: 'discoverable_only', agent: 'direct' } };
/** 0.3 reads these from the same Settings under another name or spelling. */
const readDifferently: Readonly<Record<string, Json>> = {
    actionsSettingsV1: { actionsSettingsV1: { actions: { 'session.fork': actionChoice, 'subagents.delegate.start': actionChoice } } },
    backendEnabledByTargetKey: { backendEnabledByTargetKey: { [codex]: false } },
    favoriteBackendTargetKeysV1: { favoriteBackendTargetKeysV1: [codex] },
    sessionDefaultPermissionModeByTargetKey: { sessionDefaultPermissionModeByTargetKey: { [codex]: 'read-only' } },
    newSessionDefaultPersistenceModeByTargetKeyV1: { newSessionDefaultPersistenceModeByTargetKeyV1: { [codex]: 'direct' } },
    sessionReplaySummaryRunnerV1: { sessionReplaySummaryRunnerV1: { modelSelection: { agentTargetKey: codex, modelId: 'chosen' }, permissionMode: 'no_tools' } },
    sessionListDensity: { collectionDisplayPreferencesV1: { sessionWork: { rowLayout: detailedSessionRowWithAgentCount } } },
    sessionListSectionModeV1: { sessionListLayoutV1: 'recent_activity' }, sessionListActiveGroupingV1: {},
    sessionHandoffDefaultsV1: { sessionHandoffDefaultsV1: { workspaceSyncMode: 'keep_synced', includeIgnoredMode: 'include_selected', ignoredIncludeGlobs: ['chosen'],
        directTargetMode: 'convert_to_persisted' } },
    scmCommitMessageGeneratorBackendId: { scmCommitMessageGeneratorRunnerV1: { modelSelection: { agentTargetKey: codex } } },
    sessionListAttentionPromotionModeV1: { sessionListAttentionPlacementV1: 'top' }, sessionListWorkingPlacementModeV1: {},
};
const noLongerUsed: readonly string[] = [
    // Read from here once by the catalog, library or memory that owns them in 0.3.
    'promptFoldersV1', 'promptInvocationsV1', 'promptExternalLinksV1', 'promptRegistrySourcesV1', 'contextSelectionsV1', 'executionRunsGuidanceEntries',
    'recentMachinePaths', 'lastUsedProfile', 'lastEngineSelectionsByScopeV1', 'lastUsedPermissionMode', 'connectedServicesProfileLabelByKey',
    'connectedServicesCollapsedItemKeysV1', 'connectedServicesDefaultAuthPoolAdoptionDismissedByKey', 'dismissedCLIWarnings',
    // Kept by each device for itself.
    'lastUsedAgent', 'lastUsedBackendTarget', 'lastNewSessionAgentPickerViewV1', 'serverSelectionGroups', 'serverSelectionActiveTargetKind', 'serverSelectionActiveTargetId',
    'terminalConnectLegacySecretExportEnabled', 'clientEncryptionRequirementLocalV1',
    // Gone with the 0.3 Session list, header and shortcuts.
    'sessionListInactiveGroupingV1', 'sessionListOrderingModeV1', 'sessionListSeparateBackgroundWork', 'sessionFolderViewModeV1', 'groupInactiveSessionsByProject',
    'workspaceMachineSubtitlesEnabled', 'workspacePathDisplayModeV1', 'compactSessionView', 'compactSessionViewMinimal', 'showEnvironmentBadge',
    'commandPaletteEnabled', 'keyboardShortcutsV2Enabled', 'petsDesktopOverlayDefaultVisibilityMode', 'viewInline', 'expandTodos', 'usePickerSearch', 'lastUsedModelMode',
];
/** Without a declared setting in 0.3. The first three are read by name; nothing reads the others any more. */
const undeclaredSettings = ['backendCliSourcePreferenceById', 'scmIncludeCoAuthoredBy', 'executionRunsGuidanceEnabled',
    'connectedServicesAccountStatusByAgentIdV1', 'executionRunsGuidanceMaxChars', 'filesEditorMaxFileBytes', 'piNativeTerminalEnabled',
    'sessionListGroupGitWorktreesV1', 'usePathPickerSearch', 'useProfiles'].sort();
const listLeaves = (value: unknown, path = ''): Array<readonly [string, unknown]> => value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.entries(value).flatMap(([key, entry]) => listLeaves(entry, path ? `${path}.${key}` : key)) : [[path, value]];
/** Limits its server, but not in a way any version can read. */
const unreadableRule = { id: 'broken-rule', serverId: 'ruled-mcp', target: 7 };
const unopenable = { _isSecretValue: true, encryptedValue: { t: 'enc-v1', c: Buffer.from(new Uint8Array(60).fill(7)).toString('base64') } };

async function writeVersions(account: TestAccount, versions: readonly Json[], contentKey: Uint8Array | null = null) {
    const stored = versions.map(raw => {
        const content = AccountSettingsStoredContentEnvelopeSchema.parse(account.secret ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
            kind: 'account_settings', material: contentKey ? { type: 'dataKey', machineKey: contentKey } : { type: 'legacy', secret: account.secret },
            payload: raw, randomBytes: bytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) }) } : { t: 'plain', v: raw });
        return content.t === 'plain' ? JSON.stringify(content) : content.c;
    });
    await db.accountSettingsSnapshot.createMany({ data: stored.slice(0, -1).map((settingsDbValue, index) => ({ accountId: account.id,
        version: index + 1, settingsDbValue, encryptionMode: account.mode, contentKind: account.mode === 'plain' ? 'plain' : 'encrypted' })) });
    await db.account.update({ where: { id: account.id }, data: { settings: stored.at(-1)!, settingsVersion: stored.length } });
}

/** One 0.2 Account over nine Settings versions: every kind appears, changes and goes at its own time, and each has one broken entry. */
function releasedVersions(account: TestAccount): readonly Json[] {
    const token = (value: string) => ({ id: 'token', name: 'Token', kind: 'token', createdAt: 1, updatedAt: value.length, encryptedValue: storedSecret(account, value) });
    const gone = { ...token('gone-secret'), id: 'gone', name: 'Gone' };
    const topics = { ready: true, permissionRequest: true, userActionRequest: true };
    const webhook = (id: string, value: string | null) => ({ v: 1, id, kind: 'webhook', enabled: true, url: `https://${id}.example.test/hook`, topics,
        ...(value ? { signingSecret: storedSecret(account, value) } : {}) });
    const profile = (id: string, environmentVariables: readonly unknown[] = []) => ({ id, name: id, environmentVariables, isBuiltIn: false,
        compatibility: { claude: true, codex: true, gemini: true }, createdAt: 1, updatedAt: 1, version: '1.0.0',
        envVarRequirements: [{ name: 'TOKEN', kind: 'secret', required: true }] });
    const typed = (value: string) => profile('typed', [{ name: 'TOKEN', value, isSecret: true }]);
    const server = (id: string) => ({ id, name: id, transport: 'stdio', stdio: { command: 'echo', args: [] },
        env: { TOKEN: { t: 'savedSecret', secretId: 'token' } }, createdAt: 1, updatedAt: 1 });
    const agent = (id: string) => ({ id, name: id, title: id, command: id, args: [], env: { TOKEN: { t: 'savedSecret', secretId: 'token' } }, createdAt: 1, updatedAt: 1 });
    const mcp = (servers: readonly unknown[], bindings: readonly unknown[] = []) => ({ v: 1, strictMode: true, bindings, servers });
    const voice = (value: string, broken = false) => ({ providerId: 'realtime_elevenlabs', adapters: {
        realtime_elevenlabs: { billingMode: 'byo', byo: { agentId: 'kept-agent', apiKey: storedSecret(account, value) } },
        ...(broken ? { local_direct: { stt: { googleGemini: { apiKey: unopenable } } } } : {}) } });
    const bound = { secretBindingsByProfileId: { work: { TOKEN: 'token' } } };
    const v5 = { ...bound, secrets: [token('token-old'), gone], profiles: [profile('work')],
        notificationChannelsV1: [webhook('signed', 'signing-secret'), webhook('gone-hook', 'gone-signing')], mcpServersSettingsV1: mcp([server('gone-mcp'), server('mcp')]) };
    const v6 = { ...v5, inferenceOpenAIKey: 'inference-secret', voice: voice('voice-old'), profiles: [profile('work'), typed('typed-old')],
        notificationChannelsV1: [webhook('signed', 'signing-secret'), webhook('changed-hook', 'changed-signing-old')] };
    const v7 = { ...v6, secrets: [token('token-secret')], voice: voice('voice-secret'), profiles: [profile('work'), typed('typed-secret')],
        acpCatalogSettingsV1: { v: 2, backends: [agent('gone-agent'), agent('my-agent')] } };
    const v8 = { ...v7, secrets: [token('token-secret'), { ...token(''), id: 'broken-secret', name: 'Broken secret', encryptedValue: unopenable }],
        voice: voice('voice-secret', true), profiles: [profile('work'), typed('typed-secret'), { id: 'broken-profile', name: 'Broken profile', environmentVariables: 'unreadable' }],
        notificationChannelsV1: [webhook('signed', 'signing-secret'), { id: 'broken-hook', kind: 'webhook', url: 'unreadable' },
            webhook('changed-hook', 'changed-signing'), webhook('open-hook', null)],
        mcpServersSettingsV1: mcp([{ id: 'broken-mcp', name: 'Broken MCP', transport: 'unreadable' }, server('mcp'), server('ruled-mcp')], [unreadableRule]),
        acpCatalogSettingsV1: { v: 2, backends: [{ id: 'broken-agent', name: 'Broken Agent', command: 7 }, agent('my-agent')] } };
    return [{ analyticsOptOut: false }, { secrets: [token('token-old')] }, { ...bound, secrets: [token('token-old'), gone], profiles: [profile('work')] },
        { ...bound, secrets: [token('token-old'), gone], profiles: [profile('work')], notificationChannelsV1: [webhook('signed', 'signing-secret')] },
        v5, v6, v7, v8, { ...v8, analyticsOptOut: true, sessionListAgentActivityCountEnabled: true }];
}
/** Each converted secret in its last form; the older form of the same secret leaves with it. */
const convertedValues = ['token-secret', 'token-old', 'signing-secret', 'changed-signing"', 'inference-secret', 'voice-secret', 'voice-old', 'typed-secret', 'typed-old'];

/** Opens the App as it starts: the sign-in exchange and the Account's key setup run beside the first Settings read. */
async function startApp(account: TestAccount) {
    connection = await restoreServerAccountForTest({ serverUrl: activeHomeUrl, serverIdentityId: homeId, accountId: account.id,
        credentials: account.credentials, request: requestHome });
    if (account.mode === 'e2ee') void exchangeOpenHomeLegacyCredentialOnce(account.credentials);
    await getSyncSingleton().awaitBootstrapForegroundAcquisition();
}
async function openApp(account: TestAccount) {
    await startApp(account);
    if (account.mode === 'e2ee') await vi.waitFor(async () => {
        expect((await db.account.findUniqueOrThrow({ where: { id: account.id } })).pqSigningPublicKey).not.toBeNull();
        const stored = await TokenStorage.getCredentialsForServerUrl(activeHomeUrl, { serverId: connection!.serverId });
        expect(readOwnSignInId(stored!.token)).not.toBeNull();
        account.credentials = { ...account.credentials, token: stored!.token };
    }, { timeout: 30_000 });
    await nextSync();
}
async function closeApp() { await connection?.dispose(); connection = undefined; }
/** The wake every later Settings change uses. */
async function nextSync() { await (Reflect.get(getSyncSingleton(), 'settingsSync') as InvalidateSync).invalidateAndAwait(); }

async function read(account: TestAccount, typedProfileEnv = { profileId: 'typed', envName: 'TOKEN' }) {
    const scope = { serverId: connection!.serverId, accountId: account.id };
    const context = await captureLazyActionAccountContext(connection!.serverId);
    const { encryption } = getSyncSingleton();
    const reader = createAccountSettingsStoredContentReader(encryption, undefined);
    try {
        const { material } = await resolveAccountScopedStorageContext(context.credentials, { encryption, request: context.request,
            serverId: context.serverId, usage: 'identity' });
        const row = async (path: string) => await (await context.request(path)).json() as { status: string; content: never };
        const [profiles, mcp, acp, hooks, defaults] = await Promise.all([readProfileCatalogInContext(context), row(MCP_SERVER_CATALOG_ROWS_ROUTE_V1),
            row(ACP_CATALOG_ROWS_ROUTE_V1), row(NOTIFICATION_CHANNELS_ROUTE_V1), readConnectedAccountCatalogRowInContext(context, 'purposes')]);
        const open = { mode: account.mode, material };
        const servers = mcp.status === 'present' ? openMcpServerCatalogContentV1({ ...open, content: mcp.content }) : null;
        const agents = acp.status === 'present' ? openAcpCatalogContentV1({ ...open, content: acp.content }) : null;
        const channels = hooks.status === 'present' ? openNotificationChannelCatalogContentV1({ ...open, content: hooks.content }) : null;
        const purposes = defaults.status === 'present' ? openConnectedAccountCatalogContentV1({ ...open, key: 'purposes', content: defaults.content }) : null;
        const document = async (path: string) => await (await context.request(path)).json() as { version: number; content: unknown };
        const settings = await document('/v2/account/settings');
        const versions = await db.accountSettingsSnapshot.findMany({ where: { accountId: account.id }, orderBy: { version: 'asc' }, select: { version: true } });
        const openVersion = async (path: string) => (await reader.open({
            content: AccountSettingsStoredContentEnvelopeSchema.parse((await document(path)).content) })).raw as Json;
        const valueOf = async (source: SavedSecretImportSourceV1) => {
            const found = await readSavedSecretReferenceInContext(context, formatSharedSavedSecretRefV1(deriveSavedSecretImportResourceIdV1({ accountId: account.id, source })));
            return found.ok ? found.value : null;
        };
        return {
            settingsVersion: settings.version,
            current: await openVersion('/v2/account/settings'),
            history: await Promise.all(versions.map(({ version }) => openVersion(`/v2/account/settings/history/${version}`))),
            secrets: { rows: await db.savedSecretResource.count({ where: { ownerAccountId: account.id } }),
                token: await valueOf({ kind: 'personal-saved-secret', secretId: 'token' }),
                voice: await valueOf({ kind: 'personal-saved-secret', secretId: 'voice:realtime_elevenlabs:api_key' }),
                typed: await valueOf({ kind: 'profile-environment-variable', ...typedProfileEnv }),
                inference: await valueOf({ kind: 'legacy-inference-openai-key' }),
                signed: await valueOf({ kind: 'notification-channel-signing-secret', channelId: 'signed' }),
                changed: await valueOf({ kind: 'notification-channel-signing-secret', channelId: 'changed-hook' }) },
            profiles: profiles.status === 'ready' ? profiles.records.map(({ record }) => record.id).sort() : profiles.status,
            servers: servers?.status === 'opened' ? servers.catalog.servers.map(server => server.id) : servers,
            agents: agents?.status === 'opened' ? agents.record.definitions.map(agent => agent.id) : agents,
            channels: channels?.status === 'opened' ? channels.record.channels.map(channel => channel.id) : channels,
            rows: { profiles: profiles.status === 'ready' ? profiles.records.map(({ record }) => record) : [], mcp: servers?.status === 'opened' ? servers.catalog : null,
                agents: agents?.status === 'opened' ? agents.record.definitions : [], channels: channels?.status === 'opened' ? channels.record.channels : [],
                accounts: purposes?.status === 'opened' ? purposes.record : null },
            named: [...readRetainedAccountSettingsUpgradeItems(scope).map(item => `${item.kind}:${item.id}`),
                ...(getSavedSecretCatalogSnapshot(scope)?.unreadableOlderSecrets ?? []).map(secret => `secret:${secret.secretId}`)].sort(),
            failure: readAccountSettingsUpgradeFailure(scope),
        };
    } finally { reader.dispose(); context.dispose(); }
}

function expectConverted(result: Awaited<ReturnType<typeof read>>) {
    expect(result).toMatchObject({ failure: null, profiles: ['typed', 'work'], servers: ['mcp'], agents: ['my-agent'], channels: ['signed', 'changed-hook', 'open-hook'],
        secrets: { rows: 6, token: 'token-secret', voice: 'voice-secret', typed: 'typed-secret', inference: 'inference-secret', signed: 'signing-secret', changed: 'changed-signing' },
        named: ['acp:broken-agent', 'mcp:broken-mcp', 'mcp:ruled-mcp', 'notification:broken-hook', 'profile:broken-profile', 'secret:broken-secret', 'voice:voice:google_gemini:api_key'] });
    expect(result.current).toMatchObject({ analyticsOptOut: true, mcpServersStrictMode: true, secrets: [{ id: 'broken-secret' }], profiles: [{ id: 'broken-profile' }],
        notificationChannelsV1: [{ id: 'broken-hook' }], mcpServersSettingsV1: { servers: [{ id: 'broken-mcp' }, { id: 'ruled-mcp' }], bindings: [unreadableRule] }, acpCatalogSettingsV1: { backends: [{ id: 'broken-agent' }] } });
    expect(result.current.collectionDisplayPreferencesV1).toEqual({ sessionWork: { rowLayout: sessionRowWithAgentCount } });
}

it.each([homeUrl, cloudUrl])('upgrades a released plain Account and keeps a key whose custody is unavailable at %s', async serverUrl => {
    activeHomeUrl = serverUrl;
    database.resetEnv({ HAPPIER_CANONICAL_SERVER_URL: serverUrl, HAPPIER_PUBLIC_SERVER_URL: serverUrl });
    const account = await createAccount('plain');
    const secret = { id: 'token', name: 'Old key', kind: 'token', createdAt: 1, updatedAt: 1,
        encryptedValue: storedSecret(account, 'released-key-fixture') };
    await writeVersions(account, [{ ...releasedDefaults, secrets: [secret], mcpServersSettingsV1: {
        v: 1, strictMode: true, bindings: [], servers: [{ id: 'independent', name: 'independent',
            transport: 'stdio', stdio: { command: 'echo', args: [] }, env: {}, createdAt: 1, updatedAt: 1 }],
    } }]);

    const submitted: string[] = [];
    intercept = async (path, init) => {
        if (path === promotePath) submitted.push(String(init?.body));
        return null;
    };
    await openApp(account);
    const result = await read(account);
    if (serverUrl === cloudUrl) {
        // The key was already in the old Home Settings. The upgrade must leave it there and send no new row.
        expect(submitted.length).toBeGreaterThan(0);
        const packets = submitted.map(body => AccountSettingsUpgradeInputV1Schema.parse(JSON.parse(body)));
        expect(packets.flatMap(packet => packet.savedSecrets)).toEqual([]);
    }
    expect(result).toMatchObject({ failure: null, servers: ['independent'], current: { mcpServersStrictMode: true } });
    expect(result.current.mcpServersSettingsV1).toBeUndefined();
    if (serverUrl === cloudUrl) {
        expect(result.secrets.rows).toBe(0);
        expect(result.current.secrets).toEqual([secret]);
        expect(result.named).toContain('secret:token');
    } else {
        expect(result.secrets).toMatchObject({ rows: 1, token: 'released-key-fixture' });
        expect(result.current.secrets).toBeUndefined();
        expect(result.named).not.toContain('secret:token');
    }
}, timeout);

describe.each(['plain', 'e2ee'] as const)('opening one rich 0.2 Account at a real Home (%s)', mode => {
    const releasedRestoreShapes = mode === 'plain'
        ? ['without a preset', 'with a typed preset credential', 'with a selected Saved Secret'] as const
        : ['with a typed preset credential'] as const;
    it.each(releasedRestoreShapes)(
        'restores a full released Settings document %s after conversion and reopening', async shape => {
            const account = await createAccount(mode);
            const envName = 'ANTHROPIC_AUTH_TOKEN';
            const typedProfileEnv = { profileId: 'editor-preset', envName };
            const withPreset = shape !== 'without a preset';
            const currentCredential = withPreset ? randomBytes(24).toString('hex') : null;
            const released = (current: boolean, credential: string | null): Json => {
                // Captured from ui-web-v0.2.28 Settings defaults and its writeback projection.
                const settings = { ...releasedDefaults, ...(current ? {
                    wrapChatCodeBlocks: !releasedDefaults.wrapChatCodeBlocks,
                    showLineNumbers: !releasedDefaults.showLineNumbers,
                    ...(withPreset ? { avatarStyle: releasedSettings.avatarStyle, sessionNonSteerableSendPrompt: 'queue_silently' } : {}),
                } : {}) };
                if (credential === null) return settings;
                const usesSavedSecret = shape === 'with a selected Saved Secret';
                const profile = {
                    id: typedProfileEnv.profileId, name: current ? 'Current preset' : 'Historical preset',
                    createdAt: 1, updatedAt: current ? 2 : 1, version: '1.0.0', isBuiltIn: false, defaultEnabled: true,
                    compatibility: {}, compatibilityByTargetKey: { 'agent:claude': true, 'agent:codex': true, 'agent:gemini': true },
                    defaultPermissionModeByAgent: {}, defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByAgent: {}, defaultPersistenceModeByTargetKey: {},
                    environmentVariables: [{ name: envName, value: usesSavedSecret ? `\${${envName}}` : credential }],
                    envVarRequirements: usesSavedSecret ? [{ name: envName, kind: 'secret', required: true }] : [],
                };
                return {
                    ...settings, profiles: [profile],
                    secretBindingsByProfileId: usesSavedSecret ? { [profile.id]: { [envName]: 'token' } } : {},
                    ...(usesSavedSecret ? { secrets: [{ id: 'token', name: 'Personal', kind: 'token', createdAt: 1,
                        updatedAt: profile.updatedAt, encryptedValue: storedSecret(account, credential) }] } : {}),
                };
            };
            // Released Settings used the original content key for the outer Account blob.
            const contentKey = account.secret ? await deriveLegacyAccountContentKey(account.secret) : null;
            try {
                await writeVersions(account, [released(false, withPreset ? randomBytes(24).toString('hex') : null),
                    released(true, currentCredential)], contentKey);
            } finally { contentKey?.fill(0); }
            await openApp(account);
            const before = await read(account, typedProfileEnv);
            expect(before.failure).toBeNull();
            expect(before.current).toMatchObject({ wrapChatCodeBlocks: !releasedDefaults.wrapChatCodeBlocks, showLineNumbers: !releasedDefaults.showLineNumbers,
                avatarStyle: withPreset ? 'pixelated' : releasedDefaults.avatarStyle,
                sessionNonSteerableSendPrompt: withPreset ? 'queue_silently' : releasedDefaults.sessionNonSteerableSendPrompt });
            const currentPreferences = accountSettingsParse(before.current);
            expect(before.profiles).toEqual(withPreset ? [typedProfileEnv.profileId] : []);
            expect(before.secrets.rows).toBe(withPreset ? 1 : 0);
            if (withPreset) expect((shape === 'with a selected Saved Secret' ? before.secrets.token : before.secrets.typed) === currentCredential).toBe(true);

            await expect(restoreAccountSettingsFromHistorySnapshot({
                credentials: account.credentials, settingsScope: { serverId: connection!.serverId, accountId: account.id },
                resolveEncryption: async () => getSyncSingleton().encryption, historyVersion: 1, expectedSettingsVersion: before.settingsVersion,
            })).resolves.toMatchObject({ status: 'applied', settingsVersion: before.settingsVersion + 1 });

            await closeApp();
            await openApp(account);
            const after = await read(account, typedProfileEnv);
            expect(after.current).toMatchObject({ wrapChatCodeBlocks: releasedDefaults.wrapChatCodeBlocks, showLineNumbers: releasedDefaults.showLineNumbers,
                avatarStyle: currentPreferences.avatarStyle, sessionNonSteerableSendPrompt: currentPreferences.sessionNonSteerableSendPrompt });
            expect(sameStrictJsonValue(after.rows, before.rows)).toBe(true);
            expect(sameStrictJsonValue(after.secrets, before.secrets)).toBe(true);
        }, timeout,
    );

    it('keeps entries that are not moved yet after restoring and reopening Settings', async () => {
        const account = await createAccount(mode);
        const versions = releasedVersions(account);
        const historyVersion = 7;
        const history = versions[historyVersion - 1];
        const goneHook = (versions[4].notificationChannelsV1 as Json[]).find(hook => hook.id === 'gone-hook')!;
        const topics = { ready: false, permissionRequest: true };
        const seeded = versions.map((version, index) => {
            if (index === historyVersion - 1) return {
                ...history, analyticsOptOut: false, notificationChannelsV1: [...history.notificationChannelsV1 as Json[], goneHook],
                // An earlier version may hold the server nobody can move, and 0.2 kept a choice for an Agent 0.3 no longer has.
                mcpServersSettingsV1: versions[7].mcpServersSettingsV1, backendEnabledByTargetKey: { 'agent:codex': false, 'agent:customAcp': true },
            };
            if (index === versions.length - 1) return { ...version,
                notificationChannelsV1: (version.notificationChannelsV1 as Json[]).map(hook =>
                    hook.id === 'broken-hook' ? { ...hook, topics, signingSecret: unopenable } : hook),
            };
            return version;
        });
        await writeVersions(account, seeded);
        await openApp(account);
        const before = await read(account);
        expectConverted(before);
        const scope = { serverId: connection!.serverId, accountId: account.id };
        const result = await restoreAccountSettingsFromHistorySnapshot({
            credentials: account.credentials, settingsScope: scope, resolveEncryption: async () => getSyncSingleton().encryption,
            historyVersion, expectedSettingsVersion: before.settingsVersion,
        });
        expect(result.status).toBe('applied');
        await closeApp();
        await openApp(account);
        const reopened = await read(account);
        expect(reopened.current.analyticsOptOut).toBe(false);
        expect(reopened.current.backendEnabledByTargetKey).toEqual({ [codex]: false });
        expect(reopened.current.mcpServersSettingsV1).toEqual(before.current.mcpServersSettingsV1);
        expect(reopened.current.acpCatalogSettingsV1).toEqual(before.current.acpCatalogSettingsV1);
        expect(sameStrictJsonValue(reopened.current.notificationChannelsV1, before.current.notificationChannelsV1)).toBe(true);
        expect(reopened.named).toEqual(expect.arrayContaining([
            'acp:broken-agent', 'mcp:broken-mcp', 'mcp:ruled-mcp', 'notification:broken-hook',
        ]));
        expect(reopened.servers).toEqual(['mcp']);
        expect(reopened.agents).toEqual(['my-agent']);
        expect(reopened.channels).toEqual(['signed', 'changed-hook', 'open-hook']);
    }, timeout);

    it('moves everything readable once, names each broken entry and leaves no converted secret behind', async () => {
        const account = await createAccount(mode);
        await writeVersions(account, releasedVersions(account));
        await openApp(account);
        const first = await read(account);
        expectConverted(first);
        // 0.2 encrypted values are ciphertext inside the document, so what each version still holds is read by entry there.
        const left = [...first.history, first.current];
        if (mode === 'plain') for (const value of convertedValues) expect(JSON.stringify(left).includes(value), value).toBe(false);
        for (const version of left) {
            const ids = (list: unknown) => (Array.isArray(list) ? list : []).map(entry => (entry as { id: string }).id);
            expect(ids(version.secrets)).not.toContain('token');
            expect(ids(version.notificationChannelsV1)).not.toContain('signed');
            expect(version).not.toHaveProperty('inferenceOpenAIKey');
            expect(version).not.toHaveProperty('voice.adapters.realtime_elevenlabs.byo.apiKey');
            expect(JSON.stringify(version.profiles ?? [])).not.toContain('typed-');
        }
        expect(first.history).toHaveLength(10);
        expect(first.history[4]).toMatchObject({ secrets: [{ id: 'gone' }], notificationChannelsV1: [{ id: 'gone-hook' }] });

        await closeApp();
        await openApp(account);
        expect(await read(account)).toEqual(first);
        await closeApp();
        device.restore();
        device = installLocalStorageMock();
        await openApp(account);
        expect(await read(account)).toEqual(first);
    }, timeout);

    it('deletes retained items after another device changes Settings', async () => {
        const account = await createAccount(mode);
        await writeVersions(account, releasedVersions(account));
        await openApp(account);
        const scope = { serverId: connection!.serverId, accountId: account.id };
        const before = await read(account);
        expectConverted(before);
        const retained = readRetainedAccountSettingsUpgradeItems(scope);
        const profile = retained.find(item => item.kind === 'profile' && item.id === 'broken-profile')!;
        const mcp = retained.find(item => item.kind === 'mcp' && item.id === 'broken-mcp')!;
        const hook = retained.find(item => item.kind === 'notification' && item.id === 'broken-hook')!;

        const secondSignIn = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const secondCredentials = { ...account.credentials, token: secondSignIn };
        const secondRequest = (path: string, init?: RequestInit) => {
            const headers = new Headers(init?.headers);
            headers.set('authorization', `Bearer ${secondSignIn}`);
            return requestHome(new URL(path, homeUrl), { ...init, headers });
        };
        const writeFromSecondDevice = async (expectedVersion: number, raw: Json) => {
            const { material, writePolicy } = await resolveAccountScopedStorageContext(secondCredentials, {
                request: secondRequest, serverId: scope.serverId, usage: 'fresh-authority',
            });
            const content = material ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                kind: 'account_settings', material, payload: raw, randomBytes: bytes, writePolicy,
            }) } : { t: 'plain', v: raw };
            const response = await secondRequest('/v2/account/settings', {
                method: 'POST', body: JSON.stringify({ expectedVersion, content }),
                headers: { 'content-type': 'application/json',
                    ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) },
            });
            expect(response.status).toBe(200);
            expect(await response.json()).toMatchObject({ success: true, version: expectedVersion + 1 });
        };
        await writeFromSecondDevice(before.settingsVersion, { ...before.current, analyticsOptOut: false });
        const foreignScope = { ...scope, accountId: (await db.account.create({ data: { encryptionMode: 'plain' } })).id };
        await expect(deleteRetainedAccountSettingsUpgradeItem(foreignScope, profile)).resolves.toBe(false);

        await expect(deleteRetainedAccountSettingsUpgradeItem(scope, profile)).resolves.toBe(true);
        const afterProfile = await read(account);
        expect(afterProfile.current).toMatchObject({ analyticsOptOut: false, profiles: [] });
        expect(readRetainedAccountSettingsUpgradeCapture(scope)).toMatchObject({
            items: retained.filter(item => item !== profile), version: afterProfile.settingsVersion,
        });

        await expect(deleteRetainedAccountSettingsUpgradeItem(scope, mcp)).resolves.toBe(true);
        const afterMcp = await read(account);
        expect(afterMcp.current).toMatchObject({
            analyticsOptOut: false, profiles: [], mcpServersSettingsV1: { servers: [{ id: 'ruled-mcp' }], bindings: [unreadableRule] },
        });
        expect(afterMcp.rows).toEqual(before.rows);
        expect(readRetainedAccountSettingsUpgradeCapture(scope)).toMatchObject({
            items: retained.filter(item => item !== profile && item !== mcp), version: afterMcp.settingsVersion,
        });

        await writeFromSecondDevice(afterMcp.settingsVersion, { ...afterMcp.current, notificationChannelsV1: [] });
        await expect(deleteRetainedAccountSettingsUpgradeItem(scope, hook)).resolves.toBe(true);
        expect(readRetainedAccountSettingsUpgradeCapture(scope)).toMatchObject({
            items: retained.filter(item => item !== profile && item !== mcp && item !== hook), version: afterMcp.settingsVersion + 1,
        });
        expect((await read(account)).settingsVersion).toBe(afterMcp.settingsVersion + 1);
    }, timeout);

    it('brings the Session tags of two people who use the same names', async () => {
        const people = [await createAccount(mode), await createAccount(mode)];
        const brought = async (account: TestAccount) => {
            const sessions = await db.session.findMany({ where: { accountId: account.id }, orderBy: { tag: 'asc' }, select: { id: true } });
            const tags = await db.sessionOrganizationTag.findMany({ where: { accountId: account.id }, select: { id: true, tagKey: true, displayDbValue: true } });
            const assigned = await db.sessionTagAssignment.findMany({ where: { accountId: account.id }, select: { sessionId: true, tagId: true } });
            return { tags, perSession: sessions.map(({ id }) => assigned.filter(row => row.sessionId === id).map(row => row.tagId).sort()) };
        };
        // 0.2 used the name as the id. Whoever came second on the Home got nothing then, and still has the old Settings.
        const earlier = await createAccount('plain');
        await db.sessionOrganizationTag.upsert({ where: { id: 'urgent' }, update: {}, create: { id: 'urgent', accountId: earlier.id, tagKey: 'urgent', tagHash: 'released' } });
        for (const account of people) {
            const [first, second] = await Promise.all(['a', 'b'].map(tag => db.session.create({ data: { accountId: account.id, tag: `${account.id}-${tag}`,
                metadata: mode === 'plain' ? '{}' : 'sealed', encryptionMode: mode } })));
            await writeVersions(account, [{ sessionTagsV1: { [first!.id]: ['urgent', 'Launch plan'], [second!.id]: ['urgent'] } }]);
            // The Home saves the tags, and its first answer is lost on the way.
            let saves = 0;
            intercept = async (path, _init, forward) => {
                const response = await forward();
                if (path !== '/v2/session-organization/import') return response;
                saves += 1;
                return saves === 1 ? Response.json({ error: 'lost' }, { status: 502 }) : response;
            };
            await openApp(account);
            await vi.waitFor(async () => expect((await brought(account)).tags).toHaveLength(2), { timeout: 30_000 });
            const { tags, perSession } = await brought(account);
            expect(perSession.map(ids => ids.length)).toEqual([2, 1]);
            expect(perSession[0]).toContain(perSession[1]![0]);
            // The name stands in what the Account shows, never in what identifies the tag.
            expect(tags.map(tag => `${tag.id} ${tag.tagKey}`).join(' ')).not.toMatch(/urgent|launch/iu);
            expect(tags.filter(tag => /urgent|Launch plan/u.test(tag.displayDbValue ?? ''))).toHaveLength(mode === 'plain' ? 2 : 0);
            // The next sync finds them by name and brings nothing twice.
            await nextSync();
            expect(await brought(account)).toEqual({ tags, perSession });
            expect(await db.sessionOrganizationTag.count({ where: { accountId: account.id } })).toBe(2);
            const settled = saves;
            await nextSync();
            expect(saves).toBe(settled);
            intercept = null;
            await closeApp();
        }
    }, timeout);

    it('brings the Session tags 0.2 failed to bring and then dropped at a later change of Settings', async () => {
        const [failed, done] = [await createAccount(mode), await createAccount(mode)];
        const readTags = async (account: TestAccount) => ({
            tags: (await db.sessionOrganizationTag.findMany({ where: { accountId: account.id }, select: { id: true } })).map(({ id }) => id).sort(),
            assigned: await db.sessionTagAssignment.count({ where: { accountId: account.id } }), pins: await db.sessionPin.count({ where: { accountId: account.id } }),
        });
        for (const account of [failed, done]) {
            const session = await db.session.create({ data: { accountId: account.id, tag: `${account.id}-a`, metadata: mode === 'plain' ? '{}' : 'sealed', encryptionMode: mode } });
            // Every save of 0.2 took the old choices out of Settings, whether or not the Home had them by then.
            await writeVersions(account, [{ sessionTagsV1: { [session.id]: ['urgent', `Only ${account.id}`] }, pinnedSessionKeysV1: [session.id] }, { analyticsOptOut: true }]);
            if (account === done) await db.sessionOrganizationTag.create({ data: { id: `Only ${account.id}`, accountId: account.id, tagKey: `Only ${account.id}`, tagHash: 'released' } });
            const before = await readTags(account);
            if (account === failed && mode === 'e2ee') {
                // Settings this App can't open yet say nothing about tags: the device asks again at its next start.
                const [earlier] = await db.accountSettingsSnapshot.findMany({ where: { accountId: account.id } });
                const where = { id: earlier!.id };
                const other = await createAccount(mode);
                await writeVersions(other, [{ sessionTagsV1: {} }, {}]);
                const [unopened] = await db.accountSettingsSnapshot.findMany({ where: { accountId: other.id } });
                await db.accountSettingsSnapshot.update({ where, data: { settingsDbValue: unopened!.settingsDbValue } });
                await openApp(account);
                await nextSync();
                expect(await readTags(account)).toEqual(before);
                await closeApp();
                await db.accountSettingsSnapshot.update({ where, data: { settingsDbValue: earlier!.settingsDbValue } });
            }
            let saves = 0;
            intercept = async (path, _init, forward) => { if (path === '/v2/session-organization/import') saves += 1; return await forward(); };
            await openApp(account);
            await nextSync();
            if (account === failed) {
                await vi.waitFor(async () => expect(await readTags(account)).toMatchObject({ tags: [expect.any(String), expect.any(String)], assigned: 2, pins: 1 }), { timeout: 30_000 });
            } else {
                // Its tag is there, so 0.2 had brought them; what the person changed since then stays.
                expect(await readTags(account)).toEqual(before);
            }
            const settled = saves;
            await nextSync();
            expect(saves).toBe(settled);
            intercept = null;
            await closeApp();
        }
    }, timeout);

    it.each([
        { remade: ['urgent'], kind: 'one of the tags' },
        { remade: ['urgent', 'Launch plan'], kind: 'every tag' },
    ])('brings what 0.2 failed to bring after the person made $kind again by hand', async ({ remade }) => {
        const account = await createAccount(mode);
        const [first, second] = await Promise.all(['a', 'b'].map(tag => db.session.create({ data: { accountId: account.id, tag: `${account.id}-${tag}`,
            metadata: mode === 'plain' ? '{}' : 'sealed', encryptionMode: mode } })));
        const forgetDevice = () => {
            const kept = getPersistenceStorage();
            const marks = kept.getAllKeys().filter(key => key.startsWith('session-organization:legacy-import:') && key.includes(account.id));
            expect(marks).toHaveLength(1);
            marks.forEach(key => kept.delete(key));
        };
        const readState = async () => ({
            tags: (await db.sessionOrganizationTag.findMany({ where: { accountId: account.id }, select: { id: true } })).map(({ id }) => id).sort(),
            assigned: (await db.sessionTagAssignment.findMany({ where: { accountId: account.id }, select: { sessionId: true, tagId: true } }))
                .map(row => `${row.sessionId} ${row.tagId}`).sort(),
            pins: await db.sessionPin.count({ where: { accountId: account.id } }),
        });
        await writeVersions(account, [{ analyticsOptOut: false }]);
        await openApp(account);
        const made: string[] = [];
        for (const label of remade) {
            const { tagId } = await upsertSessionTag({ credentials: account.credentials, serverId: connection!.serverId,
                request: { tagId: `tag_by_hand_${made.length}_${account.id}`, tagKey: `tag_by_hand_${made.length}`, sortKey: null, display: { t: 'plain', v: { label } } } });
            made.push(tagId);
        }
        await closeApp();
        forgetDevice();
        await db.accountSettingsSnapshot.deleteMany({ where: { accountId: account.id } });
        await writeVersions(account, [{ sessionTagsV1: { [first!.id]: ['urgent', 'Launch plan'], [second!.id]: ['urgent'] }, pinnedSessionKeysV1: [second!.id] },
            { analyticsOptOut: true }]);
        await openApp(account);
        await vi.waitFor(async () => expect(await readState()).toMatchObject({ tags: [expect.any(String), expect.any(String)],
            assigned: [expect.any(String), expect.any(String), expect.any(String)], pins: 1 }), { timeout: 30_000 });
        const brought = await readState();
        expect(brought.tags).toEqual(expect.arrayContaining(made));
        await closeApp();
        // Accepted: with every tag made by hand nothing on the Home tells where they came from, so each further device brings the old choices once more.
        if (remade.length === 2) return;
        // Another device of the same person: what they took off since then stays off.
        await db.sessionTagAssignment.deleteMany({ where: { accountId: account.id, sessionId: second!.id } });
        await db.sessionPin.deleteMany({ where: { accountId: account.id } });
        const changed = await readState();
        forgetDevice();
        await openApp(account);
        await nextSync();
        expect(await readState()).toEqual(changed);
        // That device did look, and is finished.
        forgetDevice();
        await closeApp();
    }, timeout);

    it('applies the settings of the Home while the conversion still runs', async () => {
        const account = await createAccount(mode);
        await writeVersions(account, releasedVersions(account));
        const converting = Promise.withResolvers<void>();
        const goOn = Promise.withResolvers<void>();
        intercept = async path => {
            if (path === promotePath) { converting.resolve(); await goOn.promise; }
            return null;
        };
        const opened = openApp(account);
        try {
            await converting.promise;
            expect(storage.getState()).toMatchObject({ settingsVersion: 9, settings: { analyticsOptOut: true } });
        } finally { goOn.resolve(); await opened; }
        expectConverted(await read(account));
    }, timeout);

    it.each([
        ['503 for the conversion', promotePath, 503, false], ['429 for the conversion', promotePath, 429, false],
        ['503 while reading a row', MCP_SERVER_CATALOG_ROWS_ROUTE_V1, 503, false], ['503 while reading the history', '/v2/account/settings/history', 503, false],
        ['lost connection', promotePath, 'throw', false], ['lost answer after the Home committed', promotePath, 'throw', true],
    ] as const)('finishes at the next sync after a %s', async (_name, path, failure, committed) => {
        const account = await createAccount(mode);
        await writeVersions(account, releasedVersions(account));
        let remaining = 1;
        const restarting = vi.fn<Intercept>(async (requested, _init, forward) => {
            if (requested !== path || remaining === 0) return null;
            remaining--;
            if (committed) await forward();
            if (failure === 'throw') throw new TypeError('Failed to fetch');
            return Response.json({ error: 'unavailable' }, { status: failure });
        });
        intercept = restarting;
        await openApp(account);
        expect(remaining).toBe(0);
        await nextSync();
        expectConverted(await read(account));
    }, timeout);
});

describe.each(['plain', 'e2ee'] as const)('the choices a 0.2 Account made, on a second device (%s)', mode => {
    /** Opens the 0.2 Settings, then a device that knows nothing but the Home, which may not write them again. */
    async function openOnSecondDevice(raw: Json, account?: TestAccount) {
        account ??= await createAccount(mode);
        await writeVersions(account, [raw]);
        await openApp(account);
        const first = await read(account);
        await closeApp();
        device.restore();
        device = installLocalStorageMock();
        await openApp(account);
        const second = await read(account);
        expect(second).toEqual(first);
        return { ...second, app: storage.getState().settings, cli: accountSettingsParse(second.current), account };
    }

    it('launches the released editor’s typed, selected and computer credential sources', async () => {
        const account = await createAccount(mode);
        const auth = 'ANTHROPIC_AUTH_TOKEN';
        const secondAuth = 'MINIMAX_AUTH_TOKEN';
        const address = 'http://127.0.0.1:8765';
        const model = 'standin-model-28';
        const [typed, secondTyped, personal, machine] = Array.from({ length: 4 }, () => randomBytes(24).toString('hex'));
        const preset = releasedClaudePreset;
        const released = {
            profiles: [
                releasedTypedClaudePreset({ address, model, token: typed!, minimaxToken: secondTyped! }),
                { ...preset, id: 'editor-selected', environmentVariables: [{ name: auth, value: '${ANTHROPIC_AUTH_TOKEN}' }],
                    envVarRequirements: [{ name: auth, required: true, kind: 'secret' }] },
                { ...preset, id: 'editor-machine', environmentVariables: [{ name: auth, value: '${COMPUTER_TOKEN}' }],
                    envVarRequirements: [{ name: 'COMPUTER_TOKEN', required: false, kind: 'config' }] },
            ],
            secrets: [{ id: 'editor-personal', name: 'Selected key', kind: 'token', createdAt: 1, updatedAt: 1,
                encryptedValue: storedSecret(account, personal!) }],
            secretBindingsByProfileId: { 'editor-selected': { [auth]: 'editor-personal' } },
        };
        const { current, failure } = await openOnSecondDevice(released, account);
        expect(failure).toBeNull();
        const context = await captureLazyActionAccountContext(connection!.serverId);
        const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
        try {
            await runtime.registry.activateContributionsOnDemand([{ pluginId: 'happier.agent.claude', family: 'agents', localId: 'claude' }]);
            const fakeClaude = await createIsolatedFakeClaudeControlShim({
                testDir: join(runtime.happyHomeDir, 'claude'), captureEnvironmentKeys: [], logFullStdin: false,
            });
            const catalog = await readProfileCatalogInContext(context);
            if (catalog.status !== 'ready') throw new Error('Profile Catalog unavailable');
            const profiles = readProfilesFromAccountSettings(current, undefined, undefined, catalog);
            const profileActionExecute = createUiProfileActionExecuteV1(context);
            const launch = async (profileId: string, processEnv: NodeJS.ProcessEnv = {}) => {
                const profile = profiles.visibleProfiles.find(candidate => candidate.id === profileId);
                if (!profile || isLaunchProfileV2(profile)) throw new Error('Legacy preset unavailable');
                const bindings = profiles.secretBindingsByProfileId[profileId] ?? {};
                const openedBindings = await Promise.all(Object.values(bindings).map(async ref => {
                    const parsed = parseSavedSecretRefV1(ref);
                    const opened = await readSavedSecretReferenceInContext(context, ref);
                    if (parsed.kind !== 'shared_resource' || !opened.ok) throw new Error('Migrated Saved Secret unavailable');
                    const resource = homeSavedSecretFixture({ resourceId: parsed.resourceId, value: opened.value, revision: opened.revision }).resource;
                    return [ref, resource] as const;
                }));
                const resources = new Map(openedBindings);
                const readiness = resolveStrictV2ProfileSecretReadiness({
                    profile, defaultBindings: bindings, resolveSavedSecretReference: ref => ({
                        ref, kind: 'shared_resource', status: resources.has(ref) ? 'ready' : 'temporarily_unavailable',
                        entry: null, secret: null, revision: resources.get(ref)?.revision ?? null, fingerprint: null,
                    }),
                });
                if (!readiness.ok) throw new Error(readiness.reason);
                const options = { directory: runtime.happyHomeDir, profileId, secretReferenceOverlay: readiness.secretReferenceOverlay,
                    backendTarget: { kind: 'backend', sourceKind: 'built_in', backendId: 'claude' } as const };
                const admission = await openSessionStartPresetV1(options, { profileActionExecute }, {});
                if (!admission.ok || !('admittedPresetSecretBindingsV1' in admission)) throw new Error('App preset admission unavailable');
                const launch = projectAdmittedSpawnProfileValues(options, admission.admittedPresetSecretBindingsV1, profiles);
                if (!launch.ok || !launch.admittedPreset) throw new Error('Preset admission unavailable');
                const { savedSecretMaterializer } = withSavedSecretMaterializer({ savedSecretResources: [...resources.values()] });
                const saved = resolveForegroundProfileSavedSecretEnvironment({
                    admitted: launch.admittedPreset, foregroundSatisfiedSecretRequirementNames: [], savedSecretMaterializer,
                });
                const child = await resolveSpawnChildEnvironment({
                    options: launch.options, happyHomeDir: runtime.happyHomeDir, pluginRuntimeRegistry: runtime.registry,
                    daemonSpawnHooks: null,
                    processEnv: { PATH: process.env.PATH, HAPPIER_CLAUDE_PATH: fakeClaude.executablePath, ...processEnv },
                    profileEnvironmentVariables: { ...launch.environment, ...saved }, savedSecretEnvironmentNames: Object.keys(saved),
                    logDebug() {}, logInfo() {}, logWarn() {},
                });
                if (!child.ok) throw new Error(child.errorMessage, { cause: child.errorDetail ?? child.errorCode });
                await child.cleanupOnExit?.();
                return { environment: child.extraEnvForChild, profile, bindings, overlay: readiness.secretReferenceOverlay };
            };

            const started = await launch('editor-typed');
            expect(started.environment[auth] === typed, 'first typed credential is exact').toBe(true);
            expect(started.environment[secondAuth] === secondTyped, 'second typed credential is exact').toBe(true);
            expect(started.environment.ANTHROPIC_BASE_URL).toBe(address);
            expect(started.environment.ANTHROPIC_MODEL).toBe(model);
            expect(started.overlay).toBeUndefined();
            for (const name of [auth, secondAuth]) {
                expect(started.profile.envVarRequirements).toContainEqual({ name, kind: 'secret', required: true });
                const references = listAccountSettingsSavedSecretReferences(current, started.bindings[name]!, {
                    profileRecords: catalog.records.map(row => row.record),
                });
                expect(references).toContainEqual(expect.objectContaining({
                    referrer: { kind: 'profile', id: 'editor-typed', displayName: preset.name },
                }));
            }
            const selected = await launch('editor-selected');
            expect(selected.environment[auth] === personal, 'the selected personal credential is exact').toBe(true);
            expect(selected.overlay).toBeUndefined();
            const inherited = await launch('editor-machine', { COMPUTER_TOKEN: machine });
            expect(inherited.environment[auth] === machine, 'the computer supplies its credential').toBe(true);
            expect(inherited.bindings).toEqual({});
        } finally {
            context.dispose();
            await runtime.dispose();
        }
    }, timeout);

    const otherDisplay = { participantPicker: { presentation: 'table' } };
    const existingDisplay = { ...otherDisplay, sessionWork: { rowLayout: { preset: 'detailed' } } };
    it.each([
        ['with the old count enabled', { sessionListAgentActivityCountEnabled: true, collectionDisplayPreferencesV1: otherDisplay },
            { ...otherDisplay, sessionWork: { rowLayout: sessionRowWithAgentCount } }, 2],
        ['with the old count in detailed rows', { sessionListAgentActivityCountEnabled: true, sessionListDensity: 'detailed' },
            { sessionWork: { rowLayout: detailedSessionRowWithAgentCount } }, 2],
        ['with the old count in narrow rows', { sessionListAgentActivityCountEnabled: true, sessionListDensity: 'narrow' },
            { sessionWork: { rowLayout: compactSessionRowWithAgentCount } }, 2],
        ['with the old count disabled', { sessionListAgentActivityCountEnabled: false, collectionDisplayPreferencesV1: otherDisplay }, otherDisplay, 1],
        ['without the old setting', { collectionDisplayPreferencesV1: otherDisplay }, otherDisplay, 1],
        ['with an existing row layout', { sessionListAgentActivityCountEnabled: true, collectionDisplayPreferencesV1: existingDisplay }, existingDisplay, 1],
    ] as const)('keeps the Session row choice %s', async (_name, raw, expected, version) => {
        const { app, current, settingsVersion } = await openOnSecondDevice(raw);
        expect(current.collectionDisplayPreferencesV1).toEqual(expected);
        expect(app.collectionDisplayPreferencesV1).toEqual(expected);
        expect(settingsVersion).toBe(version);
    }, timeout);

    // What the 0.2.28 App writes with any change on its Notifications page: both parts, every field.
    const notifications = { v: 1, pushEnabled: true, ready: true, readyIncludeMessageText: true, requestIncludeMessageText: true, permissionRequest: true, userActionRequest: false,
        connectedServiceAccountSwitch: true, connectedServiceQuotaBlocked: true, connectedServiceQuotaRecovered: true, foregroundBehavior: 'silent', mutePhoneWhenComputerFocused: true };
    const push = { v: 1, id: 'builtin:expo_push', kind: 'expo_push', enabled: true, readyIncludeMessageText: true, requestIncludeMessageText: true, topics: { ready: true, permissionRequest: true,
        userActionRequest: false, connectedServiceAccountSwitch: true, connectedServiceQuotaBlocked: true, connectedServiceQuotaRecovered: true } };

    const quiet = { ...notifications, readyIncludeMessageText: false, requestIncludeMessageText: false, userActionRequest: true };
    const readChoices = (settings: unknown) => {
        const { foregroundBehavior, mutePhoneWhenComputerFocused = false, channels, events } = readAccountAttentionDeliveryPolicy(settings);
        return { foregroundBehavior, mutePhoneWhenComputerFocused, push: channels.expo_push, events };
    };

    it.each([
        ['as an older 0.2 wrote them', { notificationsSettingsV1: notifications }, 'silent', true],
        ['as an older 0.2 wrote them, with nothing else changed', { notificationsSettingsV1: quiet }, 'silent', true],
        ['as 0.2.28 writes them', { notificationsSettingsV1: notifications, notificationChannelsV1: [push] }, 'silent', true],
        ['beside a webhook nobody can read', { notificationsSettingsV1: notifications, notificationChannelsV1: [push, { id: 'broken-hook', kind: 'webhook', url: 'unreadable' }] }, 'silent', true],
        ['beside a 0.3 choice that leaves the phone open', { notificationsSettingsV1: notifications, attentionDeliveryPolicyV1: { v: 1, foregroundBehavior: 'off' } }, 'off', true],
        ['beside a 0.3 choice for the phone', { notificationsSettingsV1: notifications, attentionDeliveryPolicyV1: { v: 1, foregroundBehavior: 'off', mutePhoneWhenComputerFocused: false } }, 'off', false],
    ] as const)('keeps the notification choices %s', async (_name, raw, foregroundBehavior, mutePhoneWhenComputerFocused) => {
        const { app, cli, current, channels, failure } = await openOnSecondDevice(raw);
        expect(failure).toBeNull();
        expect(channels).toEqual([push.id]);
        const choices = { ...readChoices(raw), foregroundBehavior, mutePhoneWhenComputerFocused };
        expect([readChoices(app), readChoices(cli)]).toEqual([choices, choices]);
        // The CLI puts an answer's text into a notification only with this choice.
        expect(cli.notificationsSettingsV1.readyIncludeMessageText).toBe(raw.notificationsSettingsV1.readyIncludeMessageText);
        // The first change on 0.3 resets nothing else.
        expect(readChoices(applyNotificationChannelPreferencePatchToRawSettings(current, { enabled: false })))
            .toEqual({ ...choices, push: { ...choices.push, enabled: false } });
    }, timeout);

    it('leaves an old notification part alone that nobody can read', async () => {
        const unreadable = { ...notifications, foregroundBehavior: 'loud' };
        const { current, channels } = await openOnSecondDevice({ notificationsSettingsV1: unreadable, notificationChannelsV1: [push] });
        expect(channels).toEqual([push.id]);
        expect(current).toEqual({ notificationsSettingsV1: unreadable });
    }, timeout);

    it('keeps the notification choices, and one another App makes, while the conversion runs', async () => {
        const account = await createAccount(mode);
        const raw = { notificationsSettingsV1: notifications, notificationChannelsV1: [push] };
        await writeVersions(account, [raw]);
        const seen: unknown[] = [];
        intercept = async path => {
            if (path === promotePath && !seen.length) {
                seen.push(readChoices(storage.getState().settings));
                await writeVersions(account, [raw, { ...raw, attentionDeliveryPolicyV1: { ...readAccountAttentionDeliveryPolicy(raw), foregroundBehavior: 'off' } }]);
            }
            return null;
        };
        await openApp(account);
        await nextSync();
        expect(seen).toEqual([readChoices(raw)]);
        const { current, channels } = await read(account);
        const choices = { ...readChoices(raw), foregroundBehavior: 'off' };
        expect(channels).toEqual([push.id]);
        expect([readChoices(current), readChoices(storage.getState().settings)]).toEqual([choices, choices]);
    }, timeout);

    it('keeps the terminal host of the Account and of each computer', async () => {
        const plain = { useTmux: false, sessionName: '', isolated: false, tmpDir: null };
        const { app, cli, current, failure } = await openOnSecondDevice({ sessionTerminalHost: 'legacy', sessionUseTmux: false, sessionExtendedTerminalHost: 'agent_manager',
            sessionTmuxByMachineId: { core: plain, tmux: { ...plain, useTmux: true }, off: plain }, sessionTerminalHostByMachineId: { newer: 'zellij' },
            sessionExtendedTerminalHostByMachineId: { core: 'herdr_core', tmux: 'herdr_core', newer: 'herdr_core' } });
        expect(failure).toBeNull();
        for (const settings of [app, cli]) expect([null, 'core', 'tmux', 'newer', 'off'].map(machineId => resolveTerminalHost({ settings, machineId })))
            .toEqual(['agent_manager', 'herdr_core', 'tmux', 'zellij', 'none']);
        expect(current).not.toHaveProperty('sessionExtendedTerminalHost');
        expect(current).not.toHaveProperty('sessionExtendedTerminalHostByMachineId');
    }, timeout);

    it.each([
        ['another host', { sessionTerminalHost: 'zellij' }, 'zellij'], ['no host', { sessionTerminalHost: 'none' }, 'none'],
        ['tmux', { sessionTerminalHost: 'legacy', sessionUseTmux: true }, 'tmux'],
    ] as const)('keeps %s chosen after the old terminal host', async (_name, chosen, host) => {
        const { app } = await openOnSecondDevice({ ...chosen, sessionExtendedTerminalHost: 'herdr_core' });
        expect(resolveTerminalHost({ settings: app, machineId: null })).toBe(host);
    }, timeout);

    const spoken = { conversationMode: 'direct_session', transcriptDelivery: 'composer', stt: { provider: 'openai_compat', openaiCompat: { baseUrl: 'https://stt.example.test/v1', model: 'spoken' } } };
    it.each([
        ['without a Voice key', () => spoken, null],
        ['beside a Voice key and a chat credential that move', (key: (value: string) => unknown) => ({ ...spoken,
            stt: { ...spoken.stt, openaiCompat: { ...spoken.stt.openaiCompat, apiKey: key('stt-secret') } },
            agent: { backend: 'openai_compat', openaiCompat: { chatBaseUrl: 'https://chat.example.test/v1', chatModel: 'chat', commitModel: 'commit', chatApiKey: key('chat-secret') } } }), 2],
    ] as const)('keeps spoken words in the composer %s', async (_name, conversation, moved) => {
        const account = await createAccount(mode);
        const { app, current, secrets, failure, named } = await openOnSecondDevice({ analyticsOptOut: true,
            voice: { providerId: 'local_conversation', adapters: { local_conversation: conversation(value => storedSecret(account, value)) } } }, account);
        expect({ failure, named, rows: secrets.rows }).toEqual({ failure: null, named: [], rows: moved ?? 0 });
        expect(readLocalConversationVoiceSettings(app.voice)).toMatchObject({ conversationMode: 'direct_session', transcriptDelivery: 'composer',
            stt: { provider: 'happier.voice.openai-compat/stt' } });
        if (moved) {
            expect(current).not.toHaveProperty('voice.adapters.local_conversation.agent.openaiCompat.chatApiKey');
            expect(current).not.toHaveProperty('voice.adapters.local_conversation.stt.openaiCompat.apiKey');
        }
    }, timeout);

    /** What the computer itself reads for speech, or why it refuses. */
    const readOnComputer = (settings: ReturnType<typeof accountSettingsParse>, providerId: string) => {
        const contribution = [GOOGLE_VOICE, OPENAI_COMPAT_VOICE].flatMap(({ id, contributes }) => contributes.voiceProviders
            .flatMap(value => `${id}/${value.id}` === providerId ? [VoiceProviderContributionSchema.parse(value)] : []))[0];
        if (contribution?.kind !== 'speech') throw new Error(`no speech service ${providerId}`);
        try {
            return readVoiceSpeechSettingsSnapshot({ providerId, contribution, isRuntimeCurrent: () => true,
                readSnapshot: () => ({ source: 'network', settings, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [] }) }).settings;
        } catch (error) { return (error as Error).message; }
    };
    const speech = (sttKey: unknown) => ({ providerId: 'local_conversation', adapters: { local_conversation: { conversationMode: 'direct_session',
        stt: { provider: 'openai_compat', openaiCompat: { baseUrl: 'https://stt.example.test/v1', model: 'spoken', apiKey: sttKey } },
        tts: { provider: 'google_cloud', googleCloud: { apiKey: null, voiceName: 'de-DE-Wavenet-B', languageCode: 'de-DE', format: 'wav', speakingRate: 1.5, pitch: 2 } } } } });
    const stt = 'happier.voice.openai-compat/stt';
    const tts = 'happier.voice.google/google-cloud-tts';
    it.each([['without a Voice key', false], ['beside a Voice key that moves', true]] as const)('lets the computer read the speech settings %s', async (_name, withKey) => {
        const account = await createAccount(mode);
        const { app, cli, secrets, failure, named } = await openOnSecondDevice({ voice: speech(withKey ? storedSecret(account, 'stt-secret') : null) }, account);
        expect({ failure, named, rows: secrets.rows }).toEqual({ failure: null, named: [], rows: withKey ? 1 : 0 });
        expect.soft(readOnComputer(cli, stt)).toMatchObject({ baseUrl: 'https://stt.example.test/v1', model: 'spoken' });
        expect.soft(readOnComputer(cli, tts)).toEqual({ voiceName: 'de-DE-Wavenet-B', languageCode: 'de-DE', format: 'wav', speakingRate: 1.5, pitch: 2 });
        expect.soft((cli.voiceSettingsV1 as { credentialBindings?: unknown[] }).credentialBindings ?? []).toHaveLength(withKey ? 1 : 0);
        expect.soft(cli.voiceSettingsV1).toEqual(app.voiceSettingsV1);
        // The first change on 0.3 stays, on this device and for the computer.
        const change = await getSyncSingleton().mutateAccountSettingsOnce({ expectedSettingsScope: storage.getState().settingsScope, expectedSettingsVersion: storage.getState().settingsVersion!,
            mutate: raw => {
                const settings = settingsParse(raw);
                const { [stt]: envelope, ...others } = settings.voice.providers;
                const voice = { ...settings.voice, providers: { ...others, [stt]: { ...envelope!, config: { ...envelope!.config as Json, model: 'later' } } } };
                return { settings: { ...raw, ...normalizeVoiceSettingsLocalDelta({ voice }, settings) }, value: undefined };
            } });
        expect(change.status).toBe('applied');
        expect(readOnComputer(accountSettingsParse((await read(account)).current), stt)).toMatchObject({ model: 'later' });
        await nextSync();
        expect(storage.getState().settings.voice.providers[stt]?.config).toMatchObject({ model: 'later' });
    }, timeout);

    it('leaves a Voice choice made on 0.3 and an Account without any alone', async () => {
        const account = await createAccount(mode);
        const old = speech(null);
        const chosen = settingsParse({ voice: { ...old, adapters: { local_conversation: { ...old.adapters.local_conversation, stt: { provider: 'openai_compat', openaiCompat: { baseUrl: 'https://new.example.test/v1', model: 'new' } } } } } });
        const { voiceSettingsV1 } = normalizeVoiceSettingsLocalDelta({ voice: chosen.voice }, {}) as unknown as Json;
        const stored = { sessionExtendedTerminalHost: 'herdr_core', voiceSettingsV1 };
        const kept = await openOnSecondDevice(stored, account);
        expect(kept.current.voiceSettingsV1).toEqual(JSON.parse(JSON.stringify(voiceSettingsV1)));
        expect(readOnComputer(kept.cli, stt)).toMatchObject({ model: 'new' });
        await closeApp();
        const { current } = await openOnSecondDevice({ sessionExtendedTerminalHost: 'herdr_core' });
        expect(current).toEqual({ sessionTerminalHost: 'herdr_core' });
    }, timeout);

    const elevenLabs = 'happier.voice.elevenlabs/realtime-elevenlabs';
    it.each([
        ['the standard voice of 0.2', 'EST9Ui6982FZPSi7gCHi', 'hpp4J3VqNfWAUOO0d1Us'], ['another voice', 'my-voice', 'my-voice'],
    ])('uses a voice the ElevenLabs Account has for %s', async (_name, voiceId, expected) => {
        const account = await createAccount(mode);
        const voice = { providerId: 'realtime_elevenlabs', adapters: { realtime_elevenlabs: { billingMode: 'byo', tts: { voiceId, modelId: 'my-model' },
            byo: { agentId: 'my-agent', apiKey: storedSecret(account, 'voice-secret') } } } };
        const { app, current, failure } = await openOnSecondDevice({ voice }, account);
        expect(failure).toBeNull();
        const config = { agentId: 'my-agent', tts: { voiceId: expected, modelId: 'my-model' } };
        expect.soft(app.voice.providers[elevenLabs]?.config).toMatchObject(config);
        expect.soft(current).toMatchObject({ voiceSettingsV1: { providers: { [elevenLabs]: { config } } } });
        await closeApp();
        // An earlier 0.3 may have written the voice of 0.2 into its own settings.
        const { voiceSettingsV1 } = current as { voiceSettingsV1: { providers: Record<string, { config: Json }> } };
        const own = voiceSettingsV1.providers[elevenLabs]!;
        const earlier = { ...voiceSettingsV1, credentialBindings: [], providers: { ...voiceSettingsV1.providers, [elevenLabs]: { ...own, config: { ...own.config, tts: { ...own.config.tts as Json, voiceId } } } } };
        const again = await openOnSecondDevice({ voiceSettingsV1: earlier });
        expect(again.app.voice.providers[elevenLabs]?.config).toMatchObject(config);
    }, timeout);

    // What each means is the Voice reader's decision; the conversion only stores its answer.
    it.each([
        ['Hosted with a saved agent and key', 'happier', 'my-agent', true, null],
        ['own ElevenLabs Account', 'byo', 'my-agent', true, elevenLabs],
        ['Hosted with default settings', 'happier', null, false, null],
    ])('upgrades the 0.2 choice for %s', async (_name, billingMode, agentId, hasKey, providerId) => {
        const account = await createAccount(mode);
        const voice = { ...releasedVoiceDefault, adapters: { ...releasedVoiceDefault.adapters, realtime_elevenlabs: { ...releasedVoiceDefault.adapters.realtime_elevenlabs,
            billingMode, byo: { agentId, apiKey: hasKey ? storedSecret(account, 'voice-secret') : null } } } };
        const { app, current, secrets, failure } = await openOnSecondDevice({ voice }, account);
        expect({ failure, rows: secrets.rows }).toEqual({ failure: null, rows: hasKey ? 1 : 0 });
        expect.soft(app.voice.providerId).toBe(providerId);
        expect.soft(current).toMatchObject({ voiceSettingsV1: { providerId, providers: { [elevenLabs]: { config: { billingMode: 'byo', agentId: agentId ?? '' } } } } });
        expect.soft(current.voice).toMatchObject({
            providerId: 'realtime_elevenlabs',
            adapters: { realtime_elevenlabs: { billingMode } },
        });
    }, timeout);

    it.each([
        { name: 'same key', direct: 'selected-fixture', selected: 'selected-fixture', extra: false, chat: false },
        { name: 'different keys', direct: 'other-fixture', selected: 'selected-fixture', extra: true, chat: false },
        { name: 'unreadable selected key', direct: 'other-fixture', selected: null, extra: false, chat: false },
        { name: 'different keys with Chat', direct: 'other-fixture', selected: 'selected-fixture', extra: true, chat: true },
    ])('moves speech keys through an ordinary settings write ($name)', async ({ direct, selected, extra, chat }) => {
        const account = await createAccount(mode);
        const directKey = storedSecret(account, direct);
        const selectedKey = selected === null ? unopenable : storedSecret(account, selected);
        if (mode === 'e2ee' && direct === selected) expect(sameStrictJsonValue(directKey, selectedKey)).toBe(false);
        const conversation = speech(selectedKey).adapters.local_conversation;
        const voice = { providerId: 'local_conversation', adapters: {
            local_direct: { stt: speech(directKey).adapters.local_conversation.stt },
            local_conversation: chat ? { ...conversation, agent: {
                backend: 'openai_compat', openaiCompat: { chatBaseUrl: 'https://chat.example.test/v1',
                    chatModel: 'chat', commitModel: 'commit', chatApiKey: storedSecret(account, 'chat-fixture') },
            } } : conversation,
        } };
        await writeVersions(account, [{ voice }]);
        await openApp(account);
        const before = await read(account);
        const expectComplete = (raw: Json) => {
            expect.soft(raw.voiceSettingsV1).not.toHaveProperty('adapters');
            expect.soft(raw.voiceSettingsV1).not.toHaveProperty('happierLegacyCredentialRecoveryV1');
        };
        expectComplete(before.current);
        expect.soft(before.failure).toBeNull();
        expect.soft(before.secrets.rows).toBe(1 + Number(extra) + Number(chat));
        expect.soft(before.named).toEqual(selected === null ? [`voice:voice:${stt}:api_key`] : []);
        expect.soft(before.current).not.toHaveProperty('voice.adapters.local_direct.stt.openaiCompat.apiKey');
        expect.soft(sameStrictJsonValue(
            (before.current.voice as typeof voice).adapters.local_conversation.stt.openaiCompat.apiKey ?? null,
            selected === null ? selectedKey : null,
        )).toBe(true);
        if (chat) expect.soft(readLocalConversationVoiceSettings(storage.getState().settings.voice).agent.providerChat)
            .toMatchObject({ status: 'needs_selection', chatModelId: 'chat' });
        await closeApp();
        device.restore();
        device = installLocalStorageMock();
        await openApp(account);
        expect.soft((await read(account)).settingsVersion).toBe(before.settingsVersion);
        getSyncSingleton().applySettings({ analyticsOptOut: !storage.getState().settings.analyticsOptOut },
            { expectedSettingsScope: storage.getState().settingsScope });
        await nextSync();
        const after = await read(account);
        expect.soft(after.settingsVersion).toBeGreaterThan(before.settingsVersion);
        expectComplete(after.current);
        const cli = accountSettingsParse(after.current);
        expect.soft(readOnComputer(cli, stt)).toMatchObject({ model: 'spoken' });
        const identity = deriveVoiceCredentialBindingIdentityV1({ pluginId: OPENAI_COMPAT_VOICE.id,
            contribution: VoiceProviderContributionSchema.parse(OPENAI_COMPAT_VOICE.contributes.voiceProviders.find(provider => provider.id === 'stt')) })!;
        const bound = resolveAccountSettingsVoiceCredentialSource(cli, { ...identity, machineId: null }).savedSecret?.secretId;
        const context = await captureLazyActionAccountContext(connection!.serverId);
        const resolves = async (ref: string | undefined, expected: string) => {
            const result = ref ? await readSavedSecretReferenceInContext(context, ref) : null;
            return result?.ok === true && result.value === expected;
        };
        expect.soft(await resolves(bound, selected ?? direct), 'computer resolves the bound key').toBe(true);
        if (extra) {
            // An encrypted Account keeps the names in the encrypted content, so look as the App does.
            const catalog = await readSavedSecretCatalogLabelsInContext(context);
            const other = catalog.ok ? catalog.resources.find(({ name }) => name === `Voice: ${stt} (Local Direct)`) : undefined;
            expect.soft(await resolves(other?.ref, direct),
                'the additional key opens as a Saved Secret').toBe(true);
        }
    }, timeout);

    it('keeps the ElevenLabs setup beside a promoted speech key when its own key stays behind', async () => {
        const account = await createAccount(mode);
        const unopened = { _isSecretValue: true, encryptedValue: encryptSecretStringV1('unopened-fixture', bytes(32), bytes) };
        const predecessor = speech(storedSecret(account, 'stt-fixture'));
        const voice = { ...predecessor, adapters: { ...predecessor.adapters, realtime_elevenlabs: {
            billingMode: 'byo', byo: { agentId: 'old-agent', apiKey: unopened },
            tts: { voiceId: 'own-voice', modelId: 'own-model' },
        } } };
        const { app, cli, current, secrets, failure } = await openOnSecondDevice({ voice }, account);
        expect({ failure, resources: secrets.rows }).toEqual({ failure: null, resources: 1 });
        const retained = (current.voice as typeof voice).adapters.realtime_elevenlabs.byo.apiKey;
        expect(sameStrictJsonValue(retained, unopened)).toBe(true);
        const root = current.voiceSettingsV1 as { providers: typeof app.voice.providers; credentialBindings: unknown[] };
        expect(root.credentialBindings).toEqual([expect.objectContaining({
            contribution: { pluginId: 'happier.voice.openai-compat', localId: 'stt' },
        })]);
        expect(readOnComputer(cli, stt)).toMatchObject({ model: 'spoken' });
        const config = { agentId: 'old-agent', billingMode: 'byo', tts: { voiceId: 'own-voice', modelId: 'own-model' } };
        expect(root.providers[elevenLabs]?.config).toMatchObject(config);
        expect(app.voice.providers[elevenLabs]?.config).toMatchObject(config);
    }, timeout);

    it('promotes both Google speech keys from Local Conversation for the computer', async () => {
        const account = await createAccount(mode);
        const predecessor = speech(null);
        const conversation = predecessor.adapters.local_conversation;
        const voice = { ...predecessor, adapters: { local_conversation: {
            ...conversation,
            stt: { provider: 'google_gemini', googleGemini: {
                model: 'gemini-2.0-flash', apiKey: storedSecret(account, 'gemini-fixture'),
            } },
            tts: { ...conversation.tts, googleCloud: {
                ...conversation.tts.googleCloud, apiKey: storedSecret(account, 'cloud-fixture'),
            } },
        } } };
        const { current, cli, secrets, failure } = await openOnSecondDevice({ voice }, account);
        expect({ failure, resources: secrets.rows }).toEqual({ failure: null, resources: 2 });
        const root = current.voiceSettingsV1 as { credentialBindings: unknown[] };
        const providers = [['gemini-stt', 'google_gemini'], ['google-cloud-tts', 'google_cloud']];
        expect(root.credentialBindings).toEqual(expect.arrayContaining(providers.map(([localId, provider]) => expect.objectContaining({
            contribution: { pluginId: 'happier.voice.google', localId },
            credentialSlotId: 'api_key',
            credentialSource: { kind: 'savedSecret' },
            credentialBindings: { account: { api_key: formatSharedSavedSecretRefV1(deriveSavedSecretImportResourceIdV1({
                accountId: account.id, source: { kind: 'personal-saved-secret', secretId: `voice:${provider}:api_key` },
            })) } },
        }))));
        expect(readOnComputer(cli, 'happier.voice.google/gemini-stt')).toMatchObject({ model: 'gemini-2.0-flash' });
        expect(readOnComputer(cli, tts)).toMatchObject({ voiceName: 'de-DE-Wavenet-B' });
        const retained = (current.voice as typeof voice).adapters.local_conversation;
        expect({
            hasGeminiKey: Object.hasOwn(retained.stt.googleGemini, 'apiKey'),
            hasCloudKey: Object.hasOwn(retained.tts.googleCloud, 'apiKey'),
        }).toEqual({ hasGeminiKey: false, hasCloudKey: false });
    }, timeout);

    // Every Account setting of 0.2.28 with another value than its default, as that release's own schemas accept it.
    // Left out: `themeProfiles`, which the theme library moves (syncSettings.themeProfiles.test.ts).
    it('uses every other choice of a 0.2.28 Account as before', async () => {
        const account = await createAccount(mode);
        const { clientEncryptionRequirementV1, clientEncryptionRequirementLocalV1, ...common } = releasedSettings;
        // Their only other value shuts the App out of an unencrypted Account.
        const released = withStoredSecrets(account, mode === 'plain' ? common : releasedSettings) as Json;
        const { app, cli, current, rows, secrets, failure, named } = await openOnSecondDevice(released, account);
        expect({ failure, named }).toEqual({ failure: null, named: [] });
        const without = (value: Json, keys: readonly string[]) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
        expect(without(current, [...Object.keys(movedByUpgrade), ...addedByUpgrade, 'collectionDisplayPreferencesV1']))
            .toEqual(without(released, Object.keys(movedByUpgrade)));
        const unchanged = without(released, [...Object.keys(movedByUpgrade), ...Object.keys(readDifferently), ...noLongerUsed]);
        expect.soft(app.favoriteModelSelectionsV1).toMatchObject([{ selection: { ref: { agentTargetKey: 'chosen', modelId: 'chosen' } } }]);
        for (const settings of [{ ...app, favoriteModelSelectionsV1: releasedSettings.favoriteModelSelectionsV1 }, cli]) {
            expect.soft(settings).toMatchObject(unchanged);
            expect.soft(settings).toMatchObject(Object.assign({}, ...Object.values(movedByUpgrade), ...Object.values(readDifferently)));
        }
        expect.soft(noLongerUsed.filter(key => sameStrictJsonValue(app[key as keyof typeof app], released[key]))).toEqual([]);
        // The plugins of these Agents declare their own settings; this App runs without them.
        expect.soft(Object.keys(unchanged).filter(key => !Object.hasOwn(settingsDefaults, key) && !/^(claude|codex|cursor|opencode)/.test(key)).sort()).toEqual(undeclaredSettings);

        const saved = expect.stringMatching(/^happier:shared-secret:v1:/);
        const savedSecret = { t: 'savedSecret', secretId: saved };
        const { defaultPermissionModeByTargetKey: _keys, defaultPersistenceModeByTargetKey: _modes, defaultBackendTargetKey: _target, compatibilityByTargetKey: _fits, ...profile } = releasedSettings.profiles[0]!;
        const { defaultPermissionModeByAgent, requiresMachineLoginTargetKey: _login, ...machineLogin } = releasedSettings.profiles[1]!;
        const [local, remote] = releasedSettings.mcpServersSettingsV1.servers;
        const [{ overrides, ...rule }, { overrides: remoteOverrides, ...remoteRule }] = releasedSettings.mcpServersSettingsV1.bindings as [Json, Json];
        const { command, args, transportProfile: _kiro, auth: { statusCommand, parser, ...auth }, ...agentFields } = releasedSettings.acpCatalogSettingsV1.backends[0]!;
        const [pushChannel, { signingSecret: _signing, ...hook }] = releasedSettings.notificationChannelsV1 as [Json, Json];
        const [{ editPolicy: _policy, ...rules }] = releasedSettings.promptStacksV1.surfaces.profilesById.work as [Json];
        expect.soft(rows).toMatchObject({
            profiles: [{ id: 'home', enabled: true, definition: { profile: { ...machineLogin, defaultPermissionModeByAgent, requiresMachineLoginTargetKey: codex } } },
                { id: 'work', enabled: false, promptStack: [rules], secretBindings: { TOKEN: saved }, definition: { profile: { ...profile, defaultBackendTargetKey: codex,
                defaultPermissionModeByTargetKey: { [codex]: 'read-only' }, defaultPersistenceModeByTargetKey: { [codex]: 'direct' },
                compatibilityByTargetKey: { [codex]: true, 'agent:happier.agent.claude/claude': false } } } }],
            mcp: { bindings: [rule, remoteRule], servers: [{ ...local, env: { ...local!.env, TOKEN: savedSecret }, configOverrides: [{ ...overrides as Json, target: rule.target }] },
                { ...remote, remote: { ...remote!.remote, headers: { Authorization: savedSecret } }, configOverrides: [{ ...remoteOverrides as Json, target: remoteRule.target }] }] },
            agents: [{ ...agentFields, launch: { kind: 'command', command, args }, env: { TOKEN: savedSecret }, auth, compatibility: { authStatus: { statusCommand, parser } },
                runtime: { stderrRules: { suppress: [{ includes: expect.arrayContaining(['_kiro.dev/']) }] } } }],
            channels: [pushChannel, { ...hook, signingSecretRef: saved }],
            accounts: { value: { bindings: [{ purpose: { consumer: { localId: 'codex' } }, target: { kind: 'group', groupId: 'work-pool' } },
                { purpose: { consumer: { localId: 'antigravity' } }, target: { kind: 'account', account: { accountId: 'second' } } }] } },
        });
        expect.soft(secrets).toMatchObject({ rows: 4, token: 'token-secret', voice: 'voice-secret', inference: 'inference-secret' });
        const { apiKey: _key, ...voiceAgent } = releasedSettings.voice.adapters.realtime_elevenlabs.byo;
        expect.soft(current.voice).toEqual({ ...releasedSettings.voice, adapters: { ...releasedSettings.voice.adapters,
            realtime_elevenlabs: { ...releasedSettings.voice.adapters.realtime_elevenlabs, byo: voiceAgent } } });
        expect.soft(app.voice).toEqual(settingsParse(released).voice);
        // Compared with what 0.2 stored, not with 0.3's own reading of it.
        const { realtime_elevenlabs: eleven, local_conversation: conversation, local_direct: direct } = releasedSettings.voice.adapters;
        const { style: _style, useSpeakerBoost: _boost, ...voiceSettings } = eleven.tts.voiceSettings;
        const { apiKey: _sttKey, ...stt } = conversation.stt.openaiCompat;
        const { apiKey: _ttsKey, voice: voiceName, ...tts } = conversation.tts.openaiCompat;
        const { apiKey: _geminiKey, ...gemini } = conversation.stt.googleGemini;
        const { apiKey: _cloudKey, androidCertSha1: _cert, ...cloud } = conversation.tts.googleCloud;
        const { shareFilePaths: _paths, shareToolArgs: _args, ...privacy } = releasedSettings.voice.privacy;
        expect.soft(app.voice).toMatchObject({
            providerId: 'happier.voice.elevenlabs/realtime-elevenlabs', assistantLanguage: releasedSettings.voice.assistantLanguage,
            ui: releasedSettings.voice.ui, privacy, welcome: eleven.welcome,
            executionMachine: { mode: conversation.agent.machineTargetMode, machineId: conversation.agent.machineTargetId },
            providers: {
                'happier.voice.elevenlabs/realtime-elevenlabs': { config: { billingMode: eleven.billingMode, agentId: eleven.byo.agentId, tts: { ...eleven.tts, voiceSettings } } },
                'happier.voice.openai-compat/stt': { config: stt }, 'happier.voice.openai-compat/tts': { config: { ...tts, voiceName } },
                'happier.voice.google/gemini-stt': { config: gemini }, 'happier.voice.google/google-cloud-tts': { config: cloud },
                local_conversation: { config: { agent: { permissionIntent: 'read-only' }, stt: { provider: 'happier.voice.openai-compat/stt' }, tts: { provider: 'happier.voice.openai-compat/tts' } } },
            },
        });
        const elsewhere = Object.entries({ local_conversation: conversation, local_direct: direct }).flatMap(([provider, stored]) => {
            const held = new Map(listLeaves(app.voice.providers[provider]!.config));
            return listLeaves(stored).filter(([path, value]) => !sameStrictJsonValue(held.get(path), value)
                && !/^(stt|tts)\.(openaiCompat|googleGemini|googleCloud|provider)/.test(path)).map(([path]) => `${provider}.${path}`);
        });
        expect.soft(elsewhere.map(path => path.replace('local_conversation.agent.', '')).sort()).toEqual([
            // Read above under their 0.3 names.
            'machineTargetId', 'machineTargetMode', 'permissionPolicy',
            // The own chat service waits for its address to become a Provider; "chosen" is none.
            'backend', 'openaiCompat.chatApiKey', 'openaiCompat.chatBaseUrl', 'openaiCompat.chatModel', 'openaiCompat.commitModel', 'openaiCompat.maxTokens', 'openaiCompat.temperature',
            // The greeting of the selected voice service counts; this one belongs to the other.
            'welcome.enabled', 'welcome.mode', 'welcome.templateId',
            // Without a place in 0.3, as are voiceSettings.style and useSpeakerBoost of ElevenLabs.
            'autoTargetMachineId', 'maxWarmRoots', 'rootSessionPolicy', 'transcript.epoch',
        ].sort());
        const policy = readChoices(released);
        expect.soft([readChoices(app), readChoices(cli)]).toEqual([policy, policy]);
        const off = { enabled: false };
        expect.soft(policy).toMatchObject({ foregroundBehavior: 'silent', mutePhoneWhenComputerFocused: true,
            events: { ready: off, permission_request: off, user_action_request: off, connected_service_account_switch: off, connected_service_quota_blocked: off, connected_service_quota_recovered: off },
            push: { enabled: false, previewBehavior: 'include_preview', events: { permission_request: { enabled: false, previewBehavior: 'status_only' }, user_action_request: { enabled: false, previewBehavior: 'status_only' } } } });
        expect.soft(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toMatchObject({ machineDriveReach: { kind: 'own_machine' } });
        expect.soft(current.promptStacksV1).toEqual({ v: 1, surfaces: { coding: releasedSettings.promptStacksV1.surfaces.coding, voice: releasedSettings.promptStacksV1.surfaces.voice } });
    }, timeout);

    it.each([
        ['no server', []],
        ['one server nobody can read', [{ id: 'broken-mcp', name: 'Broken MCP', transport: 'unreadable' }]],
        ['one server whose secret cannot be opened', [{ id: 'held-mcp', name: 'held-mcp', transport: 'stdio', stdio: { command: 'echo', args: [] },
            env: { TOKEN: { t: 'savedSecret', secretId: 'lost' } }, createdAt: 1, updatedAt: 1 }]],
    ] as const)('keeps the strict MCP choice with %s', async (_name, servers) => {
        const { app, cli, current, failure } = await openOnSecondDevice({ mcpServersSettingsV1: { v: 1, strictMode: true, servers, bindings: [] },
            secrets: [{ id: 'lost', name: 'Lost', kind: 'token', createdAt: 1, updatedAt: 1, encryptedValue: unopenable }] });
        expect(failure).toBeNull();
        expect([app.mcpServersStrictMode, cli.mcpServersStrictMode]).toEqual([true, true]);
        if (servers.length) expect(current).toMatchObject({ mcpServersSettingsV1: { servers } });
    }, timeout);

    it('lets the person create, edit and delete Profiles beside one that could not move', async () => {
        const account = await createAccount(mode);
        const released = releasedVersions(account);
        const last = released.at(-1)! as Json & { profiles: Json[]; secretBindingsByProfileId: Json };
        const held = { ...last.profiles[0], id: 'held', name: 'held' };
        await writeVersions(account, [...released, { ...last, profiles: [...last.profiles, held],
            secretBindingsByProfileId: { ...last.secretBindingsByProfileId, held: { TOKEN: 'broken-secret' } } }]);
        await openApp(account);
        const scope = { serverId: connection!.serverId, accountId: account.id };
        const context = await captureLazyActionAccountContext(scope.serverId);
        const catalog = await readProfileCatalogInContext(context).finally(() => context.dispose());
        if (catalog.status !== 'ready') throw new Error(catalog.status);
        const [typed, work] = ['typed', 'work'].map(id => catalog.records.find(row => row.record.id === id)!);
        const definition = work!.record.definition;
        if (definition.kind !== 'legacy') throw new Error(definition.kind);
        const named = (id: string, name: string) => ({ ...work!.record, id, definition: { ...definition, profile: { ...definition.profile, id, name } } });
        expect(await writeProfileRecord(scope, { record: named('work', 'Edited'), expectedRevision: work!.revision, operation: 'update' })).toMatchObject({ status: 'updated' });
        expect(await writeProfileRecord(scope, { record: { v: 1, id: 'created', enabled: true, promptStack: [], skillSeeds: [], secretBindings: {},
            definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: 'created', name: 'Created', createdAt: 1, updatedAt: 1 } } }, expectedRevision: 'absent', operation: 'create' })).toMatchObject({ status: 'updated' });
        expect(await deleteProfileRecord(scope, { id: 'typed', expectedRevision: typed!.revision, previousDefinition: typed!.record.definition })).toMatchObject({ status: 'updated' });
        await closeApp();
        device.restore();
        device = installLocalStorageMock();
        await openApp(account);
        const result = await read(account);
        expect(result).toMatchObject({ failure: null, profiles: ['created', 'work'], current: {
            profiles: [{ id: 'broken-profile', environmentVariables: 'unreadable' }, held], secretBindingsByProfileId: { held: { TOKEN: 'broken-secret' } } } });
        expect(result.named).toEqual(expect.arrayContaining(['profile:broken-profile', 'profile:held']));
    }, timeout);
});

describe('the first opening of an encrypted 0.2 Account', () => {
    const setupPath = '/v1/account/encryption';
    const keyRequestPath = buildMachineContentRootUpgradePathV1('waiting-computer');
    const settingsVersion = async (account: TestAccount) => (await db.account.findUniqueOrThrow({ where: { id: account.id } })).settingsVersion;

    /** One computer waits for its key; `deliveries` holds the Settings version it would have read with that key. */
    async function openWithWaitingComputer(answer: Intercept) {
        const account = await createAccount('e2ee');
        await writeVersions(account, releasedVersions(account));
        const deliveries: number[] = [];
        intercept = async (path, init, forward) => {
            if (path === '/v1/account/profile') return Response.json({ ...await (await forward()).json() as Json, pendingMachineContentRootIds: ['waiting-computer'] });
            if (path === keyRequestPath) { deliveries.push(await settingsVersion(account)); return Response.json({}, { status: 409 }); }
            return await answer(path, init, forward);
        };
        await startApp(account);
        return { account, deliveries };
    }

    it.each(['key setup first', 'setup request arrives after the new sign-in', 'sign-in during the key setup'] as const)('converts before a computer gets its key (%s)', async order => {
        const setUp = Promise.withResolvers<void>();
        const signedIn = Promise.withResolvers<void>();
        const { account, deliveries } = await openWithWaitingComputer(async (path, init, forward) => {
            if (path === setupPath && init?.method === 'PATCH') {
                if (order === 'setup request arrives after the new sign-in') await signedIn.promise;
                const answer = await forward();
                if (order === 'sign-in during the key setup') await signedIn.promise;
                if (String(init.body).includes('enroll_pq"')) setUp.resolve();
                return answer;
            }
            if (path === '/v1/auth/challenge' && order === 'key setup first') await setUp.promise;
            if (path === '/v1/auth') { const answer = await forward(); setTimeout(signedIn.resolve, 50); return answer; }
            return null;
        });
        await vi.waitFor(() => expect(deliveries).not.toEqual([]), { timeout: 30_000 });
        // Nothing asked for another sync: the finished setup did.
        expect(deliveries).toEqual([10]);
        expect(readAccountSettingsUpgradeFailure({ serverId: connection!.serverId, accountId: account.id })).toBeNull();
        expectConverted(await read(account));
    }, timeout);

    it.each(['refused', 'offline'] as const)('gives the computers their key and says so when the key setup is %s, then converts at the next opening', async failure => {
        const { account, deliveries } = await openWithWaitingComputer(async (path, init) => {
            if (path !== setupPath || init?.method !== 'PATCH') return null;
            if (failure === 'offline') throw new TypeError('Failed to fetch');
            return Response.json({ error: 'refused' }, { status: 400 });
        });
        await vi.waitFor(() => expect(deliveries).toEqual([9]), { timeout: 30_000 });
        expect(readAccountSettingsUpgradeFailure({ serverId: connection!.serverId, accountId: account.id })).toBe('unavailable');
        const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: connection!.serverId });
        account.credentials = { ...account.credentials, token: stored!.token };
        await closeApp();
        intercept = null;
        await openApp(account);
        expectConverted(await read(account));
    }, timeout);
});

/** Every first page but `/` keeps the loading mark until the Settings are open, and the key setup otherwise waits for that page. */
describe('a first page that waits for the Settings of an encrypted 0.2 Account', () => {
    it.each(['works', 'is offline'] as const)('opens when the key setup %s', async keySetup => {
        const account = await createAccount('e2ee');
        await writeVersions(account, releasedVersions(account));
        if (keySetup === 'is offline') intercept = async (path, init) => {
            if (path === '/v1/account/encryption' && init?.method === 'PATCH') throw new TypeError('Failed to fetch');
            return null;
        };
        vi.stubGlobal('document', { documentElement: { classList: { contains: (name: string) => name === 'launch-planet', remove() {} } } });
        resetLaunchCurtainForTests();
        const releaseLoadingMark = holdLaunchCurtain();
        try {
            storage.setState({ isDataReady: false });
            const opening = startApp(account);
            try {
                await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true), { timeout: 30_000 });
            } finally {
                releaseLoadingMark();
                finishLaunchCurtain();
                await opening;
            }
            // A conversion refused to the 0.2 sign-in goes on by itself with the new one.
            if (keySetup === 'works') await vi.waitFor(async () => expectConverted(await read(account)), { timeout: 30_000 });
        } finally {
            vi.unstubAllGlobals();
        }
    }, timeout);
});

describe('an Account that already has something in 0.3', () => {
    const agent = (id: string, name: string, secretId?: string) => ({ id, name, title: name, capabilities: {}, env: secretId ? { TOKEN: { t: 'savedSecret', secretId } } : {},
        createdAt: 1, updatedAt: 1 });

    const post = async (account: TestAccount, url: string, payload: Json) => {
        const response = await app.inject({ method: 'POST', url, payload, headers: { authorization: `Bearer ${account.credentials.token}`,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) } });
        expect(response.statusCode, response.body).toBe(200);
    };
    const createSecret = (owner: TestAccount, resourceId: string) => post(owner, SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'], {
        resourceId, displayName: 'Shared', kind: 'apiKey', encryptionMode: 'plain', accountGrants: [], teamGrants: [], groupGrants: [],
        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content: { v: 1, name: 'Shared', kind: 'apiKey', value: 'their-key' } }) });

    it('opens other presets while recording a conflicting Provider takeover for review', async () => {
        const account = await createAccount('plain');
        const legacyKey = 'legacy-openai';
        const incumbentKey = 'incumbent-openai';
        await createSecret(account, incumbentKey);
        const incumbentRef = formatSharedSavedSecretRefV1(incumbentKey);
        const readHeaders = { authorization: `Bearer ${account.credentials.token}`,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
        const openAi = { id: 'openai', name: 'OpenAI', isBuiltIn: true, createdAt: 1, updatedAt: 1,
            environmentVariables: [{ name: 'OPENAI_BASE_URL', value: 'https://api.openai.com/v1' }, { name: 'OPENAI_MODEL', value: 'gpt-5-codex-high' }],
            envVarRequirements: [{ name: 'OPENAI_API_KEY', kind: 'secret', required: true }] };
        await writeVersions(account, [{
            profiles: [openAi, { id: 'personal', name: 'Personal', createdAt: 1, updatedAt: 1 }],
            secrets: [{ id: legacyKey, name: 'Legacy', kind: 'apiKey', createdAt: 1, updatedAt: 1, encryptedValue: storedSecret(account, 'legacy-key') }],
            secretBindingsByProfileId: { openai: { OPENAI_API_KEY: legacyKey } },
            favoriteProfiles: ['openai'],
        }]);
        const existing = { v: 1, id: 'pc-existing', source: { kind: 'contribution', contributionKey: 'happier.provider.openai/openai' },
            role: 'default', displayName: 'OpenAI', displayNameMode: 'automatic', deployment: { kind: 'external' }, revision: 0, createdAt: 1, updatedAt: 1 };
        const catalog = { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [existing],
            secretBindingsByConnectionId: { 'pc-existing': { account: { apiKey: incumbentRef } } } };
        const resource = await db.savedSecretResource.findUniqueOrThrow({ where: { id: incumbentKey } });
        const installed = await app.inject({ method: 'POST', url: PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, headers: readHeaders,
            payload: { expectedRevision: 'absent', sourceSettingsVersion: 1, referencedSavedSecretIds: [incumbentRef],
                savedSecretRevisions: [{ resourceId: incumbentKey, expectedRevision: resource.revision }], content: { t: 'plain', v: catalog } } });
        expect(installed.json()).toMatchObject({ status: 'updated' });

        await openApp(account);
        expect(await read(account)).toMatchObject({ failure: null, rows: { profiles: expect.arrayContaining([
            expect.objectContaining({ id: 'openai', definition: expect.objectContaining({ kind: 'legacy' }) }),
            expect.objectContaining({ id: 'personal' }),
        ]) } });
        const reopened = await app.inject({ method: 'GET', url: PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, headers: readHeaders });
        expect(reopened.json()).toMatchObject({ status: 'present', content: { t: 'plain', v: {
            connections: [existing],
            secretBindingsByConnectionId: catalog.secretBindingsByConnectionId,
            migration: { pendingConflicts: [{ sourceProfileId: 'openai', existingConnectionId: 'pc-existing', kinds: ['credential_binding'] }] },
        } } });
    }, timeout);

    it('keeps the own Voice key when another person shared a secret under its id', async () => {
        const account = await createAccount('plain');
        const other = await createAccount('plain');
        const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: account.id, source: { kind: 'personal-saved-secret', secretId: 'voice:realtime_elevenlabs:api_key' } });
        await createSecret(other, resourceId);
        await db.savedSecretAccountGrant.create({ data: { resourceId, accountId: account.id, createdByAccountId: other.id } });
        await writeVersions(account, releasedVersions(account));
        await openApp(account);
        const result = await read(account);
        expect(result.current).toHaveProperty('voice.adapters.realtime_elevenlabs.byo.apiKey.value', 'voice-secret');
        expect(JSON.stringify(result.current)).not.toContain(resourceId);
        expect(result.named).toContain('voice:voice:realtime_elevenlabs:api_key');
        expect(result).toMatchObject({ failure: null, secrets: { token: 'token-secret' }, profiles: ['typed', 'work'], servers: ['mcp'], agents: ['my-agent'] });
    }, timeout);

    it('converts when a returning webhook finds its signing secret changed in 0.3', async () => {
        const account = await createAccount('plain');
        await createSecret(account, deriveSavedSecretImportResourceIdV1({ accountId: account.id, source: { kind: 'notification-channel-signing-secret', channelId: 'signed' } }));
        await writeVersions(account, releasedVersions(account));
        await openApp(account);
        expect(await read(account)).toMatchObject({ failure: null, channels: ['signed', 'changed-hook', 'open-hook'], secrets: { signed: 'their-key', token: 'token-secret' } });
    }, timeout);

    it.each(['same name', 'unusable secret'] as const)('keeps and names an older custom Agent beside a 0.3 row with %s', async conflict => {
        const account = await createAccount('plain');
        const definition = { ...agent('new-agent', conflict === 'same name' ? 'my-agent' : 'other', conflict === 'same name' ? undefined : formatSharedSavedSecretRefV1('gone-resource')),
            launch: { kind: 'command', command: 'agent', args: [] } };
        if (conflict === 'unusable secret') await createSecret(account, 'gone-resource');
        await post(account, ACP_CATALOG_ROWS_ROUTE_V1, { expectedRevision: 'absent', source: 'fresh', sourceSettingsVersion: 0,
            content: { t: 'plain', v: { v: 1, definitions: [definition] } },
            ...(conflict === 'unusable secret' ? { referencedSavedSecretIds: [formatSharedSavedSecretRefV1('gone-resource')],
                savedSecretRevisions: [{ resourceId: 'gone-resource', expectedRevision: 1 }] } : { referencedSavedSecretIds: [] }) });
        if (conflict === 'unusable secret') await db.savedSecretResource.delete({ where: { id: 'gone-resource' } });
        await writeVersions(account, releasedVersions(account));
        await openApp(account);
        const result = await read(account);
        expect(result.agents).toEqual(['new-agent']);
        expect(result.current).toMatchObject({ acpCatalogSettingsV1: { backends: [{ id: 'broken-agent' }, { id: 'my-agent' }] } });
        expect(result.named).toEqual(expect.arrayContaining(['acp:broken-agent', 'acp:my-agent']));
        expect(result).toMatchObject({ failure: null, secrets: { token: 'token-secret' }, profiles: ['typed', 'work'], servers: ['mcp'] });
    }, timeout);
});

describe.each(['plain', 'e2ee'] as const)('the GitHub account 0.2 used by itself (%s)', mode => {
    const settings: Json = { analyticsOptOut: true };
    const choice = (accountId: string) => ({ purpose: { consumer: { pluginId: 'happier.scm.forge.github', localId: 'github' }, purpose: 'authentication' },
        target: { kind: 'account', account: { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId } } });
    /** One stored account, in the form 0.2 left it or as 0.3 connects one. */
    async function connectGithub(account: TestAccount, profileId: string, stored: 'released' | 'expired' | 'connected in 0.3' = 'released', savedAt = new Date(), createdAt = savedAt) {
        const credentialRevision = `csr_${randomBytes(24).toString('base64url')}`;
        const metadata = stored === 'connected in 0.3'
            ? { v: 4, storage: 'stored_envelope_v1', values: { kind: 'token', displayName: 'octocat', scopes: [] }, credentialRevision }
            : { ...(mode === 'plain' ? { v: 3, storage: 'plain_json_v1' } : { v: 2, format: 'account_scoped_v1' }), kind: 'token', providerAccountId: '1', credentialRevision,
                ...(stored === 'expired' ? { health: { v: 1, status: 'needs_reauth', reconnectRequired: true, lastRefreshFailureKind: 'invalid_grant' } } : {}) };
        await db.serviceAccountToken.create({ data: { accountId: account.id, vendor: 'github', profileId, token: bytes(8), metadata, createdAt, updatedAt: savedAt,
            ...resolveLegacyServiceAccountTokenIdentityFields({ serviceId: 'github', profileId, credentialKind: 'token' }) } });
    }
    const readChoices = async (account: TestAccount) => {
        const context = await captureLazyActionAccountContext(connection!.serverId);
        try {
            const { material } = await resolveAccountScopedStorageContext(context.credentials, { encryption: getSyncSingleton().encryption, request: context.request,
                serverId: context.serverId, usage: 'identity' });
            const row = await readConnectedAccountCatalogRowInContext(context, 'purposes', undefined, { fresh: true });
            const opened = row.status === 'present' ? openConnectedAccountCatalogContentV1({ mode, material, key: 'purposes', content: row.content }) : null;
            return { failure: readAccountSettingsUpgradeFailure({ serverId: connection!.serverId, accountId: account.id }),
                settingsVersion: (await db.account.findUniqueOrThrow({ where: { id: account.id } })).settingsVersion,
                bindings: opened?.status === 'opened' && opened.record.key === 'purposes' ? opened.record.value.bindings : opened };
        } finally { context.dispose(); }
    };
    /** Until the start-up profile has arrived and the sync it may ask for is over. */
    async function open(account: TestAccount) {
        await openApp(account);
        await vi.waitFor(() => expect(storage.getState().profile.id).toBe(account.id), { timeout: 30_000 });
        await nextSync();
        return await readChoices(account);
    }
    async function reopen(account: TestAccount) { await closeApp(); return await open(account); }

    it.each([['nothing else to convert', settings], ['no Settings saved yet', null]] as const)('keeps it chosen with %s, until the person takes it back', async (_name, raw) => {
        const account = await createAccount(mode);
        await connectGithub(account, 'pat');
        if (raw) await writeVersions(account, [raw]);
        const first = await open(account);
        expect(first).toMatchObject({ failure: null, bindings: [choice('pat')] });
        expect(await reopen(account)).toEqual(first);

        const context = await captureLazyActionAccountContext(connection!.serverId);
        try { await mutateConnectedAccountPurposeDefaultsInContext(context, value => ({ purposeBindings: { ...value, bindings: [] } })); }
        finally { context.dispose(); }
        expect(await reopen(account)).toMatchObject({ failure: null, bindings: [] });
    }, timeout);

    const agentDefault = { ...settings, connectedServicesDefaultAuthByAgentIdV1: releasedSettings.connectedServicesDefaultAuthByAgentIdV1 };
    it('moves it together with the accounts chosen for Agents, also when the Home gives no answer at first', async () => {
        const account = await createAccount(mode);
        await connectGithub(account, 'pat');
        await writeVersions(account, [agentDefault]);
        intercept = async path => path === '/v1/account/profile' ? new Response('{}', { status: 503 }) : null;
        await openApp(account);
        expect(await readChoices(account)).toMatchObject({ bindings: null });
        intercept = null;
        await nextSync();
        const { bindings, failure } = await readChoices(account);
        expect(failure).toBeNull();
        expect(bindings).toContainEqual(choice('pat'));
        expect(bindings!.length).toBeGreaterThan(1);
    }, timeout);

    it.each([
        ['no account', []],
        ['an account connected in 0.3', [['new', 'connected in 0.3']]],
        ['an account that needs a new sign-in', [['old', 'expired']]],
    ] as const)('chooses nothing with %s', async (_name, accounts) => {
        const account = await createAccount(mode);
        for (const [profileId, stored] of accounts) await connectGithub(account, profileId, stored);
        await writeVersions(account, [settings]);
        expect(await open(account)).toEqual({ failure: null, settingsVersion: 1, bindings: null });
    }, timeout);

    it('waits while an older choice for an Agent cannot be read', async () => {
        const account = await createAccount(mode);
        await connectGithub(account, 'pat');
        const unknown = { ...settings, connectedServicesDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: { 'gone-agent':
            { v: 1, bindingsByServiceId: { 'openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' } } } } } };
        await writeVersions(account, [unknown]);
        expect(await open(account)).toMatchObject({ failure: null, bindings: null });
        expect((await read(account)).current).toMatchObject(unknown);
    }, timeout);

    it('uses the one saved last of those that still work', async () => {
        const account = await createAccount(mode);
        // Neither the first nor the last one created.
        await connectGithub(account, 'first', 'released', new Date('2026-12-02'), new Date('2026-11-01'));
        await connectGithub(account, 'work', 'released', new Date('2026-12-04'), new Date('2026-11-02'));
        await connectGithub(account, 'private', 'released', new Date('2026-12-03'), new Date('2026-11-03'));
        await connectGithub(account, 'old', 'expired', new Date('2026-12-05'), new Date('2026-11-04'));
        await writeVersions(account, [settings]);
        expect(await open(account)).toMatchObject({ failure: null, bindings: [choice('work')] });
    }, timeout);

    it('asks the Home for it only while it is not stored', async () => {
        const countOpenings = async (stored: 'none' | 'released') => {
            const account = await createAccount(mode);
            if (stored === 'released') await connectGithub(account, 'pat');
            await writeVersions(account, [settings]);
            const openings: Array<Record<string, number>> = [];
            for (let opening = 0; opening < 3; opening++) {
                const requests: Record<string, number> = {};
                intercept = async (path, init) => { const key = `${init?.method ?? 'GET'} ${path}`; requests[key] = (requests[key] ?? 0) + 1; return null; };
                await openApp(account);
                await vi.waitFor(() => expect(storage.getState().profile.id).toBe(account.id), { timeout: 30_000 });
                await nextSync();
                intercept = null;
                await closeApp();
                openings.push(requests);
            }
            return openings;
        };
        const lookups = ['GET /v4/connect/qualified/accounts', 'GET /v1/account/entity-rows/connected-accounts/purposes', `POST ${promotePath}`];
        const about = (requests: Record<string, number>) => lookups.map(key => requests[key] ?? 0);
        const without = await countOpenings('none');
        const withAccount = await countOpenings('released');
        expect(without.map(about)).toEqual([[0, 0, 0], [0, 0, 0], [0, 0, 0]]);
        expect(withAccount.map(about)).toEqual([[0, expect.any(Number), expect.any(Number)], [0, 0, 0], [0, 0, 0]]);
        expect(withAccount[0]![`POST ${promotePath}`]).toBeGreaterThan(0);
        expect(withAccount.map(requests => requests['GET /v1/account/profile'])).toEqual(without.map(requests => requests['GET /v1/account/profile']));
    }, timeout);
});
