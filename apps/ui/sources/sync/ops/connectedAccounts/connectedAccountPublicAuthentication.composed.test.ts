import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { Platform } from 'react-native';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { encodeBase64 } from '@/encryption/base64';
import { PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import type { ConnectedAccountAttemptTransactionRecord } from '@happier-dev/cli-common/connectedAccounts';
import type { ConnectedAccountInvocationPurposeBinding } from '@happier-dev/cli-common/connectedAccounts';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { buildDeferredDaemonProjectionSections, PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';

const packaged = vi.hoisted(() => ({
    artifacts: [] as unknown[], declarations: [] as unknown[],
    files: new Map<number, Uint8Array>(), reads: 0,
}));
// Existing direct Account-runtime cases exercise the desktop native HTTP host.
// The browser placement case below disables that physical adapter explicitly.
const nativeHttpHost = vi.hoisted(() => ({ available: false }));
vi.mock('@/utils/platform/tauri/transferFetch', () => ({
    resolveTauriRuntimeFetch: async () => nativeHttpHost.available
        ? (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init) : null,
}));
vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
// Only packaged inventory, native asset IO and OS randomness leave the real
// compiler → availability → activation → Action → credential/resource path.
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => ({
    get BUNDLED_PLUGIN_UI_APP_ARTIFACTS() { return packaged.artifacts; },
    get BUNDLED_PLUGIN_UI_APP_DECLARATIONS() { return packaged.declarations; },
    BUNDLED_PLUGIN_BRAND_MARKS: [], BUNDLED_PLUGIN_PACKAGED_RESOURCES: [],
}));
vi.mock('expo-asset', () => ({ Asset: { fromModule: (asset: number) => ({ localUri: `file:///public-auth-fixture/${asset}`, downloadAsync: async () => {} }) } }));
vi.mock('expo-file-system', () => ({ File: class {
    exists = true;
    constructor(private readonly uri: string) {}
    async bytes() {
        packaged.reads += 1;
        const file = packaged.files.get(Number(this.uri.split('/').at(-1)));
        if (!file) throw new Error('Missing packaged fixture asset');
        return file;
    }
} }));
vi.mock('expo-crypto', async original => ({ ...await original<typeof import('expo-crypto')>(),
    randomUUID: (await import('node:crypto')).randomUUID }));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
// Cold source-graph loading belongs to collection after transport installation;
// the test's own timeout measures the composed operation rather than transforms.
const [{ createDefaultActionExecutor }, { reconcileProjectedPluginUiClientExecutables },
    { preparePublicAuthorInventory, prepareAuthenticationInventory, answerAttemptTransaction }, { definePlugin }] = await Promise.all([
    import('@/sync/ops/actions/defaultActionExecutor'),
    import('@/components/plugins/reactNative/clientExecutableActivation'),
    import('@/dev/testkit/fixtures/connectedAccountAuthentication'),
    import('../../../../../../packages/plugin-sdk/src/definePlugin'),
]);

// These host journeys answer the native human-confirmation boundary; review rendering has its own surface tests.
const acceptedUserConfirmation = { presentUserActionConfirmation: async () => true };

afterEach(async () => {
    const { getInstalledPluginUiClientExecutableComposition } = await import('@/components/plugins/reactNative/clientExecutableContributions');
    await getInstalledPluginUiClientExecutableComposition().unload();
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
    vi.restoreAllMocks();
    vi.useRealTimers();
    packaged.reads = 0;
    nativeHttpHost.available = false;
});

async function prepareDeviceInventory() {
    const { deviceAuthentication } = await import('@/dev/testkit/fixtures/connectedAccountDeviceAuthentication');
    const target = { artifactId: 'private-device-auth', exportName: 'activate' };
    const authored = definePlugin({ id: 'acme.device-auth', version: '1.0.0', connectedAccountDescriptors: {
        example: { declaration: { title: 'Device example', accountQuota: true, recoveryCredits: { supported: true }, authentication: { account: target, defaultModeId: 'device', modes: [{
            id: 'device', kind: 'oauthDeviceCode', outcomeReconciliation: 'none',
        }, {
            id: 'configured-device', kind: 'oauthDeviceCode', outcomeReconciliation: 'none',
            configuration: { scope: 'service', changeBehavior: 'reconnect', fields: [{
                id: 'region', title: 'Region', schema: { type: 'string' }, required: false, default: 'fixture',
            }] },
        }] } }, accountRuntime: deviceAuthentication, runtime: { ...deviceAuthentication,
            async refresh() { return { status: 'connected' as const }; },
            async revoke() { return { status: 'remoteUnsupported' as const }; },
            async status() { return { status: 'connected' as const }; },
            async materialize() { return { kind: 'httpHeaders' as const, headers: {} }; },
        } },
    } });
    return prepareAuthenticationInventory(packaged, { manifest: authored.manifest, target, projectPath: 'apps/ui',
        entryPath: 'apps/ui/sources/dev/testkit/fixtures/connectedAccountDeviceAuthentication.ts', packageName: '@acme/device-auth' });
}

async function prepareVercelInventory() {
    const [{ PLUGIN_MANIFEST }, { ACCOUNT_ID }] = await Promise.all([
        import('../../../../../../packages/plugins/machine-vercel/src/manifest'),
        import('../../../../../../packages/plugins/machine-vercel/src/account'),
    ]);
    const descriptor = PLUGIN_MANIFEST.contributes.connectedAccountDescriptors?.find(value => value.id === ACCOUNT_ID);
    const target = descriptor?.authentication.account;
    if (!descriptor || !target) throw new Error('Actual Vercel descriptor has no Account authentication artifact');
    await prepareAuthenticationInventory(packaged, { manifest: PLUGIN_MANIFEST, target,
        projectPath: 'packages/plugins/machine-vercel', entryPath: 'packages/plugins/machine-vercel/src/account.ts',
        packageName: '@happier-dev/plugins-machine-vercel' });
    return { pluginId: PLUGIN_MANIFEST.id, localId: ACCOUNT_ID };
}

async function prepareMachineOAuthInventory(provider: 'railway' | 'digitalocean') {
    const { PLUGIN_MANIFEST } = provider === 'railway'
        ? await import('../../../../../../packages/plugins/machine-railway/src/manifest')
        : await import('../../../../../../packages/plugins/machine-digitalocean/src/manifest');
    const service = { pluginId: PLUGIN_MANIFEST.id, localId: `${provider}-account` };
    // The RED fixture can load the incumbent token-only declaration.
    const authentication = PLUGIN_MANIFEST.contributes.connectedAccountDescriptors
        ?.find(value => value.id === service.localId)?.authentication;
    const target = authentication?.account;
    if (target) await prepareAuthenticationInventory(packaged, { manifest: PLUGIN_MANIFEST, target,
        projectPath: `packages/plugins/machine-${provider}`,
        entryPath: `packages/plugins/machine-${provider}/src/${provider === 'railway' ? 'account' : 'accountRuntime'}.ts`,
        packageName: `@happier-dev/plugins-machine-${provider}`,
        ...(provider === 'railway' ? { additionalArtifacts: [
            { target: { artifactId: 'account-runtime', exportName: 'activateAccount' },
                entryPath: 'packages/plugins/machine-railway/src/manifest.ts' },
        ] } : {}),
    });
    const mode = authentication?.modes.find(mode => mode.id === authentication.defaultModeId);
    return { service, scopes: mode?.kind === 'oauthAuthorizationCode' ? mode.scopes ?? [] : [] };
}

async function prepareCloudflareInventory() {
    const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/deploy-cloudflare/src/manifest');
    const descriptor = PLUGIN_MANIFEST.contributes.connectedAccountDescriptors?.find(value => value.id === 'cloudflare');
    const target = descriptor?.authentication.account;
    if (!descriptor || !target) throw new Error('Actual Cloudflare descriptor has no Account authentication artifact');
    await prepareAuthenticationInventory(packaged, { manifest: PLUGIN_MANIFEST, target,
        projectPath: 'packages/plugins/deploy-cloudflare',
        entryPath: 'packages/plugins/deploy-cloudflare/src/connectedAccounts/portableAuthentication.ts',
        packageName: '@happier-dev/plugins-deploy-cloudflare',
        additionalArtifacts: [{ target: { artifactId: 'account-runtime', exportName: 'activateAccount' },
            entryPath: 'packages/plugins/deploy-cloudflare/src/accountRuntime.ts' }] });
    return { pluginId: PLUGIN_MANIFEST.id, localId: descriptor.id };
}

async function prepareClaudeInventory() {
    const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/claude/src/manifest');
    const descriptor = PLUGIN_MANIFEST.contributes.connectedAccountDescriptors?.find(value => value.id === 'claude-subscription');
    const target = descriptor?.authentication.account;
    if (!descriptor || !target) throw new Error('Actual Claude descriptor has no Account authentication artifact');
    await prepareAuthenticationInventory(packaged, { manifest: PLUGIN_MANIFEST, target,
        projectPath: 'packages/plugins/claude', entryPath: 'packages/plugins/claude/src/connectedAccounts/account.ts',
        packageName: '@happier-dev/plugins-claude' });
    const declaration = packaged.declarations.at(-1);
    if (!declaration || typeof declaration !== 'object' || !('normalizedManifest' in declaration)
        || !('entriesById' in declaration)) throw new Error('Missing compiled Claude declaration');
    const { projectBundledPluginUiFirstPaintDeclaration } = await import('../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs');
    packaged.declarations[packaged.declarations.length - 1] = {
        ...await projectBundledPluginUiFirstPaintDeclaration(declaration),
        loadDeclaration: async () => declaration,
    };
    return { pluginId: PLUGIN_MANIFEST.id, localId: descriptor.id };
}

async function prepareOtherOAuthInventory(provider: 'antigravity' | 'codex') {
    const { PLUGIN_MANIFEST } = provider === 'antigravity'
        ? await import('../../../../../../packages/plugins/antigravity/src/manifest')
        : await import('../../../../../../packages/plugins/codex/src/manifest');
    const descriptor = PLUGIN_MANIFEST.contributes.connectedAccountDescriptors?.find(value => value.authentication.account);
    const target = descriptor?.authentication.account;
    if (!descriptor || !target) throw new Error('Missing actual OAuth Account artifact');
    await prepareAuthenticationInventory(packaged, { manifest: PLUGIN_MANIFEST, target,
        projectPath: `packages/plugins/${provider}`, entryPath: `packages/plugins/${provider}/src/connectedAccounts/account.ts`,
        packageName: `@happier-dev/plugins-${provider}` });
    return { service: { pluginId: PLUGIN_MANIFEST.id, localId: descriptor.id }, modeId: descriptor.authentication.defaultModeId };
}

const manualProviderFixtures = {
    OpenAI: {
        directory: 'openai', id: 'openai', entry: 'auth/account', modeId: 'api-key',
        load: () => import('../../../../../../packages/plugins/openai/src/manifest'),
    },
    Anthropic: {
        directory: 'claude', id: 'anthropic', entry: 'connectedAccounts/account', modeId: 'api-key',
        load: () => import('../../../../../../packages/plugins/claude/src/manifest'),
        probe: { origin: 'https://api.anthropic.com', path: '/v1/models', method: 'GET', body: { data: [] } },
    },
    OpenRouter: {
        directory: 'openrouter', id: 'openrouter-api-key', entry: 'auth/account', modeId: 'token',
        load: () => import('../../../../../../packages/plugins/openrouter/src/manifest'),
        probe: { origin: 'https://openrouter.ai', path: '/api/v1/key', method: 'GET', body: { data: { usage: 0 } } },
    },
    Telegram: {
        directory: 'channel-telegram', id: 'telegram-bot', entry: 'auth/account', modeId: 'bot-token', custody: 'connection',
        load: () => import('../../../../../../packages/plugins/channel-telegram/src/manifest'),
        probe: { origin: 'https://api.telegram.org', path: '/botfixture-bot-token/getMe', method: 'POST',
            body: { ok: true, result: { id: 123, username: 'fixture_bot', first_name: 'Fixture bot', is_bot: true } } },
    },
} as const;

type ManualProvider = keyof typeof manualProviderFixtures;

const manualProviders = Object.keys(manualProviderFixtures) as ManualProvider[];

async function prepareManualProviderInventory(provider: ManualProvider) {
    const { directory, id, entry, load } = manualProviderFixtures[provider];
    const { PLUGIN_MANIFEST: manifest } = await load();
    const target = manifest.contributes.connectedAccountDescriptors?.find(item => item.id === id)?.authentication.account;
    if (target && directory !== 'claude') await prepareAuthenticationInventory(packaged, {
        manifest, target, projectPath: `packages/plugins/${directory}`,
        entryPath: `packages/plugins/${directory}/src/${entry}.ts`, packageName: `@happier-dev/plugins-${directory}`,
    });
    return { pluginId: manifest.id, localId: id };
}

type TransactionRecord = ConnectedAccountAttemptTransactionRecord;

// Host bundles are immutable for the loaded process, just like the real app.
// Prepare every artifact before the first Home can acquire that inventory.
let coldDeclarationLoads = 0;
const inventories = {
    device: await prepareDeviceInventory(),
    public: await preparePublicAuthorInventory(packaged),
    staging: await preparePublicAuthorInventory(packaged, false, { requireAccountConfiguration: true }),
    materialization: await preparePublicAuthorInventory(packaged, true),
    cold: await preparePublicAuthorInventory(packaged, false, { deferDeclaration: true,
        onDeclarationLoad: () => { coldDeclarationLoads += 1; } }),
    // Authentication description and Action materialization each need a
    // provider that has never been demanded in this loaded process.
    coldMaterialization: await preparePublicAuthorInventory(packaged, false, {
        deferDeclaration: true, pluginId: 'acme.portable-cold-materialization-auth' }),
    cloudflare: await prepareCloudflareInventory(),
    vercel: await prepareVercelInventory(),
    railway: await prepareMachineOAuthInventory('railway'),
    digitalocean: await prepareMachineOAuthInventory('digitalocean'),
    claude: await prepareClaudeInventory(),
    antigravity: await prepareOtherOAuthInventory('antigravity'),
    codex: await prepareOtherOAuthInventory('codex'),
};

it.each([
    { relayFailure: false, mountedCaller: false },
    { relayFailure: true, mountedCaller: false },
    { relayFailure: false, mountedCaller: true },
])('places a browser Cloudflare Account Action on an own Machine relay (failure=$relayFailure, mounted=$mountedCaller)', async ({ relayFailure, mountedCaller }) => {
    nativeHttpHost.available = false;
    const [{ answerExternalActionAccountForHome }, { createAnsweredMachineFixture }, { publishMachineInventoryForTest },
        { captureActiveServerAccountScopeLifetime }, { replacePluginAccountAvailabilityProjection, readPluginAccountAvailability },
        { createPluginUiCommonJsLoaderBackend }, { dispatchAppPageAction: dispatchPluginSurfaceAction }] = await Promise.all([
        import('@/dev/testkit/harness/externalActionAccountHttpBoundary'),
        import('@/dev/testkit/fixtures/machineFixtures'), import('@/dev/testkit/harness/machinePresence'),
        import('@/sync/domains/scope/activeServerAccountScope'), import('@/sync/domains/plugins/availability/projection'),
        import('@/components/plugins/reactNative/commonJsLoaderBackend'),
        import('@/dev/testkit/harness/appPluginPage'),
    ]);
    const accountId = 'browser-action-account';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const serverUrl = 'https://browser-action-home.test';
    const serverIdentityId = 'srv_browser_action';
    const serverId = await homes.addHome({ name: 'Browser Action', serverUrl, serverIdentityId,
        accountId, credentials, accountEncryptionMode: 'plain' });
    const action = { pluginId: inventories.cloudflare.pluginId, localId: 'cloudflare-named/selections-read' };
    const input = { credentialRef: { service: inventories.cloudflare, accountId: 'selected-cloudflare' }, hostname: 'example.test' };
    homes.answer(serverId, 'GET /v4/connect/qualified/accounts', { body: { service: inventories.cloudflare,
        accounts: [{ ref: input.credentialRef, status: 'connected', authenticationModeId: 'token', configurationReady: true,
            configurationRevision: null, revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', scopes: [] }] } });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
    let browserCredentialReads = 0;
    let browserVendorRequests = 0;
    let describeRelayActions: ReturnType<typeof buildDeferredDaemonProjectionSections> | undefined;
    connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId, credentials,
        configureSocket: socket => {
            configureConnectedServerSocketBoundary(socket);
            vi.spyOn(socket, 'timeout').mockReturnValue(socket);
            // The relay computer answers which Actions it offers; every other question it does not know.
            vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event: string, packet?: { method?: string; params?: unknown }) => {
                if (event !== SOCKET_RPC_EVENTS.CALL) return { ok: true };
                if (!describeRelayActions || !packet?.method?.endsWith(`:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`)) {
                    return { ok: false, error: 'RPC method not available', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
                }
                const read = (packet.params as { sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] } }).sectionRead;
                return { ok: true, result: read
                    ? describeRelayActions.read(read.digest, read.offset, read.includeDigests) : describeRelayActions.manifest };
            });
        },
        request: async (input, init) => {
            const url = new URL(String(input));
            if (url.origin !== serverUrl) {
                browserVendorRequests += 1;
                throw new TypeError('Provider does not permit browser CORS');
            }
            if (url.pathname === '/v4/connect/qualified/credential') {
                browserCredentialReads += 1;
                throw new Error('Selected credential belongs at the daemon');
            }
            return homes.request(input, init);
        } });
    const result = { kind: 'ready', zones: [{ zoneId: 'zone-selected', name: 'example.test' }], options: [],
        defaults: { connector: { imageRef: 'cloudflare/cloudflared', version: 'fixture' } },
        connectorDiscovery: { kind: 'unavailable', reason: 'connector_discovery_unavailable' } };
    const failureCause = { phase: 'plugin.http.execute', errorClass: 'TypeError', errorCode: null, httpStatus: null };
    const relayRefusal = { errorCode: 'plugin_fetch_adapter_unavailable', error: 'plugin_fetch_adapter_unavailable', failureCause };
    let received: unknown;
    const relay = await answerExternalActionAccountForHome(homes, serverId, { machineId: 'browser-action-machine',
        installationId: 'browser-action-installation', actionId: 'action.invoke', tokenEpoch: 0,
        // The HTTP boundary owns the execution envelope. Returning another
        // envelope here would conceal placement decoding a bare plugin result.
        execute: (value) => { received = value; return relayFailure ? relayRefusal : result; },
        failure: value => value === relayRefusal ? relayRefusal : null });
    const machine = createAnsweredMachineFixture({ id: 'browser-action-machine', activeAt: Date.now(),
        installationId: relay.machineProjection.installationId, installationMlDsa65PublicKey: relay.machineProjection.installationMlDsa65PublicKey,
        access: { custodian: { accountId, displayName: 'Test Account' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Missing browser Account lifetime');
    await publishMachineInventoryForTest(lifetime.scope, [machine]);
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope,
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const reader = readPluginAccountAvailability(lifetime.scope);
    const selected = await reader.ensureCurrentAccountExecution(action.pluginId);
    expect(selected.kind).toBe('available');
    const projection = reader.readAccountUiProjection();
    if (!projection) throw new Error('Missing browser Account projection');
    describeRelayActions = buildDeferredDaemonProjectionSections({ protocolVersion: 1, projectionDigest: 'a'.repeat(64), projection: {
        v: 2, generation: 1, installedPackagesById: {}, agentsById: {}, resourcesById: {}, settingsById: {}, familiesById: {}, diagnostics: [],
        actionsById: Object.fromEntries(Object.entries(projection.actionsById).map(([id, declared]) => [id,
            PluginProjectedActionV2Schema.parse(Object.fromEntries(Object.entries(declared)
                .filter(([key]) => Object.hasOwn(PluginProjectedActionV2Schema.shape, key))))])),
    } });
    await reconcileProjectedPluginUiClientExecutables({ actionProjection: { projection }, platform: 'web', reader,
        accountLifetime: lifetime, loaderBackend: createPluginUiCommonJsLoaderBackend() });
    const callerAction = projection.actionsById[`${action.pluginId}/${action.localId}`];
    if (!callerAction?.hostAccountOrigin) throw new Error('Missing Account caller custody');
    const outcome = await dispatchPluginSurfaceAction({ action, input, clientAction: {}, pluginUiProjection: projection,
        ...(mountedCaller ? { callerPluginId: action.pluginId, callerContributionLocalId: action.localId,
            callerBinding: { pluginId: action.pluginId, contributionLocalId: action.localId,
                occurrenceId: callerAction.occurrenceId, sourceCustody: callerAction.hostAccountOrigin.sourceCustody } } : {}),
        invocationSurface: 'ui', originSurface: 'ui',
        resolveContributedAction: identity => projection.actionsById[`${identity.pluginId}/${identity.localId}`] ?? null,
        hostAction: { execute: createDefaultActionExecutor(acceptedUserConfirmation).execute,
            context: { serverId, expectedAccountId: accountId, surface: 'ui', authority: 'present_user' } } });
    expect(outcome, JSON.stringify(outcome)).toMatchObject(relayFailure
        ? { ok: false, reason: 'plugin_fetch_adapter_unavailable', failureCause } : { ok: true, result });
    expect(received).toEqual({ action, input });
    expect(browserCredentialReads).toBe(0);
    expect(browserVendorRequests).toBe(0);
});

const otherProviderFixtures = [
    { directory: 'channel-slack', entry: 'auth/account', services: [{ id: 'slack-bot', modeIds: ['bot-tokens', 'events-api-bot-token'], native: true }],
        load: () => import('../../../../../../packages/plugins/channel-slack/src/manifest') },
    { directory: 'channel-discord', entry: 'auth/account', services: [{ id: 'discord-bot', modeIds: ['bot-token'] }],
        load: () => import('../../../../../../packages/plugins/channel-discord/src/manifest') },
    { directory: 'machine-crabbox', entry: 'machine/connection', services: [{ id: 'coordinator', modeIds: ['token'], native: true }],
        load: () => import('../../../../../../packages/plugins/machine-crabbox/src/manifest') },
    { directory: 'machine-fly', entry: 'account', services: [{ id: 'fly-account', modeIds: ['token'], native: true }],
        load: () => import('../../../../../../packages/plugins/machine-fly/src/manifest') },
    { directory: 'machine-modal', entry: 'machine/connectedAccount', services: [{ id: 'modal-account', modeIds: ['token'] }],
        load: () => import('../../../../../../packages/plugins/machine-modal/src/manifest') },
    { directory: 'opencode', entry: 'agent/usage/goQuota', services: [{ id: 'opencode-go', modeIds: ['token'], native: true }],
        load: () => import('../../../../../../packages/plugins/opencode/src/manifest') },
    { directory: 'seo', entry: 'bing', services: [{ id: 'bing', modeIds: ['manual'] }],
        load: () => import('../../../../../../packages/plugins/seo/src/manifest') },
    { directory: 'social', entry: 'accounts', services: [
        ...['x', 'linkedin', 'instagram', 'facebook-pages', 'threads'].map(id => ({ id, modeIds: ['oauth'], native: true })),
        { id: 'mastodon', modeIds: ['oauth', 'token'], native: true },
        { id: 'devto', modeIds: ['token'], native: true },
        { id: 'bluesky', modeIds: ['app-password', 'custom-service'], native: true },
    ], load: () => import('../../../../../../packages/plugins/social/src/manifest') },
] as const;

const otherProviderCases = (await Promise.all(otherProviderFixtures.map(async ({ directory, entry, services, load }) => {
    const { PLUGIN_MANIFEST: manifest } = await load();
    const target = manifest.contributes.connectedAccountDescriptors?.find(item => item.id === services[0]?.id)?.authentication.account;
    if (target) await prepareAuthenticationInventory(packaged, { manifest, target,
        projectPath: `packages/plugins/${directory}`, entryPath: `packages/plugins/${directory}/src/${entry}.ts`,
        packageName: `@happier-dev/plugins-${directory}` });
    return services.map(service => ({
        provider: service.id, service: { pluginId: manifest.id, localId: service.id },
        defaultModeId: service.modeIds[0]!, modeIds: service.modeIds, declarationLoads: 0,
        native: 'native' in service && service.native,
    }));
}))).flat();

it.each([
    ...otherProviderCases,
    { provider: 'cold public-author', service: inventories.cold, defaultModeId: 'manual', modeIds: ['manual'], declarationLoads: 1 },
    { provider: 'Cloudflare', service: inventories.cloudflare, defaultModeId: 'oauth',
        modeIds: ['oauth'], machineModeIds: ['token'], declarationLoads: 0 },
    { provider: 'Cloudflare native', service: inventories.cloudflare, defaultModeId: 'oauth',
        modeIds: ['token', 'oauth'], declarationLoads: 0, native: true },
    { provider: 'Antigravity', service: inventories.antigravity.service, defaultModeId: inventories.antigravity.modeId,
        modeIds: [], machineModeIds: [inventories.antigravity.modeId, 'native-import'], declarationLoads: 0 },
    { provider: 'Codex', service: inventories.codex.service, defaultModeId: inventories.codex.modeId,
        modeIds: ['device'], machineModeIds: [inventories.codex.modeId, 'native-import'], declarationLoads: 0 },
    { provider: 'Vercel', service: inventories.vercel, defaultModeId: 'oauth', modeIds: ['oauth', 'token'], declarationLoads: 0,
        beginStatus: 'awaitingOAuth', publicClient: 'fixture-vercel-client' },
    { provider: 'Railway', service: inventories.railway.service, defaultModeId: 'oauth', modeIds: ['oauth'],
        machineModeIds: ['token'], declarationLoads: 0, beginStatus: 'awaitingOAuth', publicClient: 'fixture-railway-client' },
    { provider: 'Railway native', service: inventories.railway.service, defaultModeId: 'oauth', modeIds: ['oauth', 'token'], declarationLoads: 0,
        beginStatus: 'awaitingOAuth', publicClient: 'fixture-railway-client', native: true },
    { provider: 'Railway without a Home client', service: inventories.railway.service, defaultModeId: 'oauth', modeIds: ['oauth', 'token'],
        declarationLoads: 0, unavailableCode: 'railway_oauth_public_client_unavailable', native: true },
    { provider: 'DigitalOcean', service: inventories.digitalocean.service, defaultModeId: 'oauth', modeIds: ['oauth', 'token'], declarationLoads: 0,
        beginStatus: 'awaitingOAuth', publicClient: 'fixture-digitalocean-client' },
    { provider: 'DigitalOcean without a Home client', service: inventories.digitalocean.service, defaultModeId: 'oauth', modeIds: ['oauth', 'token'],
        declarationLoads: 0, unavailableCode: 'digitalocean_oauth_public_client_unavailable' },
])('demands $provider Account authentication through the service description wrapper', async testCase => {
    const { service, defaultModeId, modeIds, declarationLoads } = testCase;
    const publicClient = 'publicClient' in testCase ? testCase.publicClient : undefined;
    nativeHttpHost.available = 'native' in testCase && testCase.native === true;
    const railway = service === inventories.railway.service;
    const digitalocean = service === inventories.digitalocean.service;
    const hostScopes = railway
        ? inventories.railway.scopes
        : digitalocean ? ['account:read', 'droplet:create', 'droplet:delete'] : ['openid', 'offline_access'];
    const oauthScopeOverride = railway ? null : hostScopes;
    const vendorOrigin = railway ? 'https://backboard.railway.com'
        : digitalocean ? 'https://cloud.digitalocean.com' : 'https://api.vercel.com';
    const authorizeUrl = railway ? 'https://backboard.railway.com/oauth/auth'
        : digitalocean ? 'https://cloud.digitalocean.com/v1/oauth/authorize' : 'https://vercel.com/oauth/authorize';
    const { resolveConnectedAccountOAuthCallbackUrlV1 } = await import('@happier-dev/protocol/connect/oauthAuthorizationResponse');
    const priorDeclarationLoads = coldDeclarationLoads;
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { replacePluginAccountAvailabilityProjection, readPluginAccountAvailability } = await import('@/sync/domains/plugins/availability/projection');
    const { createPluginUiCommonJsLoaderBackend } = await import('@/components/plugins/reactNative/commonJsLoaderBackend');
    const { describeConnectedAccountAuthenticationService, runConnectedAccountAuthenticationAction } = await import('./connectedAccountDaemon');
    const { QualifiedConnectedAccountListResponseV4Schema, QualifiedConnectedAccountCredentialMutationV4Schema } =
        await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4');
    let savedConnection: ReturnType<typeof QualifiedConnectedAccountCredentialMutationV4Schema.parse> | undefined;
    const accountId = 'public-auth-cold';
    const credentials = { token: createAccountTokenForTests(accountId) };
    const url = `https://${testCase.provider.toLowerCase().replaceAll(' ', '-')}.public-auth-cold.test`;
    const serverId = await homes.addHome({ name: 'Cold public authentication', serverUrl: url,
        accountId, credentials, accountEncryptionMode: 'plain' });
    if (publicClient !== undefined || 'unavailableCode' in testCase) {
        const baseline = createRootLayoutFeaturesResponse();
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            server: { webappUrl: url },
            connectedServices: { ...baseline.capabilities.connectedServices, ...(publicClient ? { publicOAuthClients: [{
                service, clientId: publicClient, scopesByMode: { oauth: oauthScopeOverride },
            }] } : {}) },
        } });
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
    }
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
    const bootstrapMachineRead = createDeferred<void>();
    let machineReads = 0;
    let machineRpcs = 0;
    let accountListReads = 0;
    let vendorRequests = 0;
    let exchange: URLSearchParams | undefined;
    const transactions: Parameters<typeof answerAttemptTransaction>[2] = new Map();
    connection = await restoreServerAccountForTest({ serverUrl: url, accountId, credentials,
        ...(publicClient ? { additionalRequestOrigins: [vendorOrigin] } : {}),
        configureSocket: socket => {
            configureConnectedServerSocketBoundary(socket);
            vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event: string) => {
                if (event.includes('rpc')) { machineRpcs += 1; throw new Error('Cold Account authentication must not invoke Machine RPC'); }
                return { ok: true };
            });
        },
        request: async (input, init) => {
            const request = new URL(String(input));
            if (request.origin !== url) {
                vendorRequests += 1;
                switch (request.pathname) {
                    case '/oauth/token':
                    case '/v1/oauth/token':
                        exchange = new URLSearchParams(await new Response(init?.body).text());
                        expect(new Headers(init?.headers).get('authorization')).toBeNull();
                        return Response.json({
                            token_type: 'Bearer', access_token: 'fixture-access', refresh_token: 'fixture-refresh',
                            expires_in: 3600, scope: hostScopes.join(' '),
                            ...(digitalocean ? { info: { uuid: 'user-fixture', team_uuid: 'team-fixture', team_name: 'Fixture team' } } : {}),
                        });
                    case '/oauth/me': return Response.json({ sub: 'fixture-subject', name: 'Fixture user' });
                    case '/graphql/v2': {
                        const { query } = await new Response(init?.body).json();
                        if (query.includes('externalWorkspaces')) return Response.json({ data: { externalWorkspaces: [{
                            id: 'ws_fixture', name: 'Fixture workspace', projects: [{ id: 'prj_fixture', name: 'Fixture project' }],
                        }] } });
                        if (query.includes('workspaces')) return Response.json({ data: { me: { workspaces: [] } } });
                        if (query.includes('environments')) return Response.json({ data: { project: { environments: {
                            edges: [{ node: { id: 'env_fixture', name: 'Fixture environment' } }],
                            pageInfo: { endCursor: null, hasNextPage: false },
                        } } } });
                        throw new Error('Unexpected Railway inventory request');
                    }
                    case '/login/oauth/token': return Response.json({
                        token_type: 'Bearer', access_token: 'fixture-access', refresh_token: 'fixture-refresh',
                        expires_in: 3600, scope: 'openid offline_access',
                    });
                    case '/login/oauth/userinfo': return Response.json({ sub: 'fixture-subject' });
                    case '/v2/teams': return Response.json({
                        teams: [{ id: 'team_fixture', name: 'Fixture' }], pagination: { next: null },
                    });
                    case '/v2/teams/team_fixture': return Response.json({ id: 'team_fixture', name: 'Fixture' });
                    case '/v10/projects': return Response.json({
                        projects: [{ id: 'prj_fixture', name: 'Fixture' }], pagination: { next: null },
                    });
                    default: return new Response('{}', { status: 503 });
                }
            }
            if (publicClient && request.pathname === '/v4/connect/qualified/credential') {
                if (init?.method !== 'POST') return Response.json({ error: 'connect_credential_not_found' }, { status: 404 });
                savedConnection = QualifiedConnectedAccountCredentialMutationV4Schema.parse(await new Response(init.body).json());
                return Response.json({ success: true, credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
                    configurationRevision: 'initialConfiguration' in savedConnection && savedConnection.initialConfiguration
                        ? 'oauth-configuration' : null });
            }
            const transaction = await answerAttemptTransaction(request, init, transactions);
            if (transaction) return transaction;
            if (request.pathname.startsWith('/v1/machines')) {
                machineReads += 1;
                if (request.pathname === '/v1/machines') bootstrapMachineRead.resolve();
                return Response.json([]);
            }
            if (request.pathname === '/v4/connect/qualified/accounts') {
                accountListReads += 1;
                return Response.json(QualifiedConnectedAccountListResponseV4Schema.parse({ service, accounts: [] }));
            }
            return homes.request(input, init);
        } });
    await bootstrapMachineRead.promise;
    if (publicClient !== undefined || 'unavailableCode' in testCase) {
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const snapshot = await getServerFeaturesSnapshot({ serverId, force: true });
        expect(snapshot.status).toBe('ready');
        if (snapshot.status !== 'ready') throw new Error('Missing Home features');
        const advertised = snapshot.features.capabilities.connectedServices?.publicOAuthClients;
        if (publicClient) expect(advertised).toMatchObject([{ service, clientId: publicClient, scopesByMode: { oauth: oauthScopeOverride } }]);
        else expect(advertised ?? []).toEqual([]);
    }
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Missing cold Account lifetime');
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope,
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const reader = readPluginAccountAvailability(lifetime.scope);
    const projection = reader.readAccountUiProjection();
    if (!projection) throw new Error('Missing cold presentation projection');
    const [{ projectConnectedServiceRegistryEntries }, { createConnectedAccountDescriptorProjectionLoadingState },
        { projectConnectedAccountDescriptorV1 }, { buildConnectedServicesIndexModel }, { buildConnectedServiceSetupCatalog },
        { presentConnectedServiceIndexDiagnostics }] = await Promise.all([
        import('@/sync/domains/connectedServices/connectedServiceRegistry'),
        import('@/sync/domains/connectedServices/connectedAccountDescriptorProjection'),
        import('@happier-dev/protocol/connect/connectedAccountUiProjectionV1'),
        import('@/components/settings/connectedServices/model/buildConnectedServicesIndexModel'),
        import('@/components/settings/connectedServices/setup/buildConnectedServiceSetupCatalog'),
        import('@/components/settings/connectedServices/model/presentConnectedServiceIndexDiagnostics'),
    ]);
    const descriptors = Object.values(projection.connectedAccountDescriptorsById ?? {}).map(({ pluginId, definition }) =>
        projectConnectedAccountDescriptorV1({ descriptor: definition, pluginId, serviceId: definition.id,
            provenance: 'first_party', sourceKind: 'bundled', availability: { state: 'available', reason: 'account_declaration' }, diagnostics: [] }));
    const catalog = buildConnectedServiceSetupCatalog(buildConnectedServicesIndexModel({
        transport: 'advertised-v4', registryStatus: 'loading',
        entries: projectConnectedServiceRegistryEntries(createConnectedAccountDescriptorProjectionLoadingState('catalog'), descriptors),
        qualifiedAccounts: [], qualifiedGroups: [], legacyServices: [], defaultAccountByServiceKey: {},
        resolveLabel: (_entry, identity) => identity.localId, resolveFallbackEntry: () => null,
        presentDiagnostics: entry => presentConnectedServiceIndexDiagnostics({ entry }), loadingLabel: 'Loading', agentUses: [],
    }));
    expect(catalog.find(entry => entry.serviceKey === `${service.pluginId}/${service.localId}`))
        .toMatchObject({ service, canAdd: true });
    // AppShell publishes the complete presentation-derived set before demand.
    // Neither full declaration admission nor a second reconciliation is seeded.
    await reconcileProjectedPluginUiClientExecutables({ actionProjection: { projection }, platform: 'web',
        reader, accountLifetime: lifetime, loaderBackend: createPluginUiCommonJsLoaderBackend() });
    expect(coldDeclarationLoads).toBe(priorDeclarationLoads);
    expect(packaged.reads).toBe(0);
    machineReads = 0;
    machineRpcs = 0;
    const described = await describeConnectedAccountAuthenticationService({ serverId, expectedAccountId: accountId, service });
    expect(described, JSON.stringify(described)).toMatchObject({
        description: { status: 'described', service, descriptor: { authentication: { defaultModeId } }, accounts: [] },
        accountAuthenticationModes: { status: 'available' },
    });
    expect(described.accountAuthenticationModes.status === 'available'
        ? [...described.accountAuthenticationModes.modeIds].sort() : []).toEqual([...modeIds].sort());
    if ('machineModeIds' in testCase) {
        const machineModes = described.accountAuthenticationModes.status === 'available'
            ? described.accountAuthenticationModes.machineRequiredModeIds ?? [] : [];
        expect([...machineModes].sort()).toEqual([...testCase.machineModeIds].sort());
    } else expect(described.accountAuthenticationModes).not.toHaveProperty('machineRequiredModeIds');
    expect(coldDeclarationLoads).toBe(priorDeclarationLoads + declarationLoads);
    // Description exposes modes without activating executable authentication.
    expect(packaged.reads).toBe(0);
    expect(accountListReads).toBe(1);
    if ('unavailableCode' in testCase) {
        const result = await runConnectedAccountAuthenticationAction({ serverId, expectedAccountId: accountId,
            command: { operation: 'beginConnect', service, modeId: defaultModeId } });
        expect(result).toMatchObject({ status: 'unavailable', code: testCase.unavailableCode });
        expect(vendorRequests).toBe(0);
        expect(savedConnection).toBeUndefined();
    }
    if ('beginStatus' in testCase) {
        const begin = await createDefaultActionExecutor(acceptedUserConfirmation).execute('connectedServices.authentication.beginConnect', {
            service, modeId: defaultModeId,
        }, { surface: 'ui', authority: 'present_user', serverId, expectedAccountId: accountId });
        const result = begin.ok && begin.result && typeof begin.result === 'object' ? begin.result : {};
        expect({ ok: begin.ok, status: 'status' in result ? result.status : undefined,
            ...('code' in result ? { code: result.code } : {}) }).toEqual({ ok: true, status: testCase.beginStatus });
        if (publicClient !== undefined) {
            if (!('attemptId' in result) || typeof result.attemptId !== 'string') throw new Error('Missing OAuth attempt');
            const attemptId = result.attemptId;
            const read = () => runConnectedAccountAuthenticationAction({ serverId, expectedAccountId: accountId,
                command: { operation: 'read', attemptId } });
            await expect.poll(async () => (await read()).status).toBe('awaitingOAuth');
            const pending = await read();
            if (pending.status !== 'awaitingOAuth' || !pending.authorizationUrl) throw new Error('Missing authorize URL');
            const authorize = new URL(pending.authorizationUrl);
            expect(`${authorize.origin}${authorize.pathname}`).toBe(authorizeUrl);
            expect(authorize.searchParams.get('client_id')).toBe(publicClient);
            expect(authorize.searchParams.get('redirect_uri')).toBe(resolveConnectedAccountOAuthCallbackUrlV1({ homeWebappUrl: url }));
            expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
            expect(authorize.searchParams.get('scope')?.split(' ')).toEqual(expect.arrayContaining(hostScopes));
            expect(authorize.searchParams.get('prompt')).toBe(railway ? 'consent' : null);
            expect(transactions.get(attemptId)?.scope.phase).toBe('awaitingOAuth');
            const state = authorize.searchParams.get('state');
            if (!state) throw new Error('Missing OAuth state');
            const callback = await runConnectedAccountAuthenticationAction({ serverId, expectedAccountId: accountId,
                command: { operation: 'completeOAuth', attemptId, completion: { state, code: 'fixture-code', callbackUrl: pending.callbackUrl } } });
            if (railway || digitalocean) {
                expect(Object.fromEntries(exchange ?? [])).toEqual({
                    grant_type: 'authorization_code', client_id: publicClient,
                    code: 'fixture-code', redirect_uri: pending.callbackUrl, code_verifier: expect.any(String),
                });
            }
            if (digitalocean) {
                expect(callback).toMatchObject({ status: 'connected' });
                expect(savedConnection).toMatchObject({ ref: { service }, metadata: {
                    providerIdentity: { accountId: 'user-fixture', organizationId: 'team-fixture' },
                } });
                expect(transactions.has(attemptId)).toBe(false);
                expect(machineReads).toBe(0);
                expect(machineRpcs).toBe(0);
                return;
            }
            expect(callback.status).toBe('configurationRequired');
            expect(transactions.get(attemptId)?.scope.phase).toBe('configurationRequired');

            const context = { surface: 'ui', authority: 'present_user', serverId, expectedAccountId: accountId } as const;
            const presentUserActionConfirmation = vi.fn(async () => true);
            const executor = createDefaultActionExecutor({ presentUserActionConfirmation });
            const target = { kind: 'attempt', attemptId } as const;
            const { CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1: outputs } = await import('@happier-dev/protocol/connect/configurationActionsV1');
            const continueWith = async (values: Record<string, string>) => {
                const configuration = await executor.execute('connectedServices.configuration.get', { target }, context);
                if (!configuration.ok) throw new Error(configuration.errorCode);
                const view = outputs['connectedServices.configuration.get'].parse(configuration.result);
                const replacement = await executor.execute('connectedServices.configuration.replace', {
                    target, expectedRevision: view.configuration.revision, values, secretValues: {},
                }, context);
                if (!replacement.ok) throw new Error(replacement.errorCode);
                const { revision } = outputs['connectedServices.configuration.replace'].parse(replacement.result);
                return runConnectedAccountAuthenticationAction({ serverId, expectedAccountId: accountId,
                    command: { operation: 'continueConnect', attemptId, expectedConfigurationRevision: revision } });
            };
            if (railway) {
                expect((await continueWith({ workspaceId: 'ws_fixture' })).status).toBe('configurationRequired');
                expect((await continueWith({ workspaceId: 'ws_fixture', projectId: 'prj_fixture' })).status).toBe('configurationRequired');
                const values = { workspaceId: 'ws_fixture', projectId: 'prj_fixture', environmentId: 'env_fixture' };
                expect((await continueWith(values)).status).toBe('connected');
                expect(savedConnection).toMatchObject({ ref: { service }, initialConfiguration: {
                    replacementContentEnvelope: { t: 'plain', v: { values } },
                } });
                expect(transactions.has(attemptId)).toBe(false);
                expect(machineReads).toBe(0);
                expect(machineRpcs).toBe(0);
                return;
            }
            const configuration = await executor.execute('connectedServices.configuration.get', { target }, context);
            if (!configuration.ok) throw new Error(configuration.errorCode);
            const view = outputs['connectedServices.configuration.get'].parse(configuration.result);
            expect(view.configuration.values).toMatchObject({ teamId: 'team_fixture' });
            const connected = await continueWith({ teamId: 'team_fixture' });
            expect({ status: connected.status, code: 'code' in connected ? connected.code : undefined,
                credentialWrite: savedConnection !== undefined }).toMatchObject({ status: 'connected', credentialWrite: true });
            expect(transactions.has(attemptId)).toBe(false);
            expect(savedConnection).toMatchObject({ ref: { service }, initialConfiguration: {
                replacementContentEnvelope: { t: 'plain', v: { values: { teamId: 'team_fixture' } } },
            } });
            expect(savedConnection).not.toHaveProperty('initialConfiguration.replacementContentEnvelope.v.values.projectId');
            expect(presentUserActionConfirmation).not.toHaveBeenCalled();

        }
        if (!publicClient) expect([...transactions.values()].map(value => value.scope.machineId)).toEqual([undefined]);
    }
    if (!publicClient) expect(vendorRequests).toBe(0);
    expect(machineReads).toBe(0);
    expect(machineRpcs).toBe(0);
});

it.each([
    { provider: 'device', service: inventories.device, modeId: 'configured-device', homeClient: false },
    { provider: 'Cloudflare without a Home client', service: inventories.cloudflare, modeId: 'oauth', homeClient: false },
    { provider: 'Cloudflare with a Home client', service: inventories.cloudflare, modeId: 'oauth', homeClient: true },
])('reads effective $provider configuration through the native-HTTP Account authentication host without a Machine', async ({ service, modeId, homeClient }) => {
    nativeHttpHost.available = true;
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { createUiConnectedAccountAuthenticationHost } = await import('./connectedAccountAuthenticationHost');
    const { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1, ConnectedAccountCatalogRecordV1Schema,
        ConnectedAccountCatalogRowReadResponseV1Schema, sealConnectedAccountCatalogContentV1 } =
        await import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { replacePluginAccountAvailabilityProjection, readPluginAccountAvailability } = await import('@/sync/domains/plugins/availability/projection');
    const { createPluginUiCommonJsLoaderBackend } = await import('@/components/plugins/reactNative/commonJsLoaderBackend');
    const accountId = 'portable-configuration-reader';
    const credentials = { token: createAccountTokenForTests(accountId) };
    const url = 'https://portable-configuration-reader.test';
    const serverId = await homes.addHome({ name: 'Portable configuration', serverUrl: url, accountId, credentials, accountEncryptionMode: 'plain' });
    const features = createRootLayoutFeaturesResponse({ capabilities: { connectedServices: {
        ...createRootLayoutFeaturesResponse().capabilities.connectedServices,
        ...(homeClient ? { publicOAuthClients: [{ service, clientId: 'home-cloudflare-client',
            scopesByMode: { oauth: ['account:read'] } }] } : {}),
    } } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
    const record = ConnectedAccountCatalogRecordV1Schema.parse({ key: 'configurations', value: { v: 1, entries: [] } });
    const row = ConnectedAccountCatalogRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
        content: sealConnectedAccountCatalogContentV1({ writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, record, mode: 'plain', material: null }) });
    let catalogReads = 0;
    let machineReads = 0;
    let machineRpcs = 0;
    const transactions = new Map<string, TransactionRecord>();
    let markMachineBootstrapRead!: () => void;
    const machineBootstrapRead = new Promise<void>(resolve => { markMachineBootstrapRead = resolve; });
    connection = await restoreServerAccountForTest({ serverUrl: url, accountId, credentials,
        configureSocket: socket => {
            configureConnectedServerSocketBoundary(socket);
            vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event: string) => {
                if (event.includes('rpc')) { machineRpcs += 1; throw new Error('Portable configuration must not invoke Machine RPC'); }
                return { ok: true };
            });
        },
        request: async (input, init) => {
            const request = new URL(String(input));
            const transaction = await answerAttemptTransaction(request, init, transactions);
            if (transaction) return transaction;
            if (request.pathname === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/configurations`) {
                expect(init?.method ?? 'GET').toBe('GET');
                catalogReads += 1;
                return Response.json(row);
            }
            if (request.pathname.startsWith('/v1/machines')) {
                machineReads += 1;
                const response = Response.json([]);
                if (request.pathname === '/v1/machines') markMachineBootstrapRead();
                return response;
            }
            return homes.request(input, init);
        } });
    // Account restoration owns its initial inventory request. Measure the
    // configuration operation only after that real HTTP baseline has arrived.
    await machineBootstrapRead;
    const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const snapshot = await getServerFeaturesSnapshot({ serverId, force: true });
    expect(snapshot.status).toBe('ready');
    if (homeClient && snapshot.status === 'ready') {
        expect(snapshot.features.capabilities.connectedServices.publicOAuthClients).toEqual(features.capabilities.connectedServices.publicOAuthClients);
    }
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Missing configuration reader Account lifetime');
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope,
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const reader = readPluginAccountAvailability(lifetime.scope);
    expect((await reader.ensureCurrentAccountExecution(service.pluginId)).kind).toBe('available');
    const projection = reader.readAccountUiProjection();
    if (!projection) throw new Error('Missing configuration reader Account projection');
    const executableInput = { actionProjection: { projection }, platform: 'web' as const,
        reader, accountLifetime: lifetime, loaderBackend: createPluginUiCommonJsLoaderBackend() };
    await reconcileProjectedPluginUiClientExecutables(executableInput);
    expect(packaged.reads).toBe(0);
    machineReads = 0;
    machineRpcs = 0;
    const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId, expectedAccountId: accountId };
    let target: { kind: 'service'; service: typeof service; modeId: string } | { kind: 'attempt'; attemptId: string } =
        { kind: 'service', service, modeId };
    if (modeId === 'oauth') {
        const begin = await createDefaultActionExecutor(acceptedUserConfirmation).execute('connectedServices.authentication.beginConnect', { service, modeId }, context);
        expect(begin, JSON.stringify(begin)).toMatchObject({ ok: true, result: { status: 'configurationRequired' } });
        if (!begin.ok || !begin.result || typeof begin.result !== 'object' || !('attemptId' in begin.result)
            || typeof begin.result.attemptId !== 'string') throw new Error('Missing Cloudflare configuration draft');
        target = { kind: 'attempt', attemptId: begin.result.attemptId };
    }
    const account = await captureLazyActionAccountContext(serverId);
    const response = await (async () => {
        try {
            return await createUiConnectedAccountAuthenticationHost(account).controlCommand(undefined, {
                operation: 'readConfiguration', target,
            });
        } finally { account.dispose(); }
    })();
    expect(response, JSON.stringify(response)).toMatchObject({ status: 'configuration',
        target: { ...target, service, modeId },
        mode: { id: modeId, configuration: { scope: modeId === 'oauth' ? 'account' : 'service' } },
        configuration: { status: 'configurationRequired', revision: null,
            values: modeId === 'oauth' ? {} : { region: 'fixture' }, configuredSecretFieldIds: [],
            missingFieldIds: modeId === 'oauth' && !homeClient ? ['clientId', 'registeredScopes'] : [] } });
    if (modeId === 'oauth') {
        if (response.status !== 'configuration') {
            throw new Error('Missing effective Cloudflare configuration mode');
        }
        const { PluginConnectedAccountAuthenticationModeV2Schema } = await import('@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2');
        const mode = PluginConnectedAccountAuthenticationModeV2Schema.parse(response.mode);
        expect(mode.configuration?.fields.filter(field => ['clientId', 'registeredScopes'].includes(field.id))
            .map(field => ({ id: field.id, required: field.required, advanced: field.presentation?.advanced === true })))
            .toEqual([
                { id: 'clientId', required: !homeClient, advanced: homeClient },
                { id: 'registeredScopes', required: !homeClient, advanced: homeClient },
            ]);
    }
    if (modeId !== 'oauth') expect(catalogReads).toBeGreaterThan(0);
    expect(machineReads).toBe(0);
    expect(machineRpcs).toBe(0);
    expect(packaged.reads).toBe(1);
});

it.each([
    { mode: 'plain', coldProvider: false }, { mode: 'e2ee', coldProvider: false },
    { mode: 'plain', coldProvider: true },
] as const)('materializes the exact selected purpose through the public Account artifact without a Machine ($mode; cold provider=$coldProvider)', async ({ mode, coldProvider }) => {
    // This existing direct-execution contract belongs to native HTTP hosts.
    nativeHttpHost.available = true;
    const service = coldProvider ? inventories.coldMaterialization : inventories.materialization;
    const consumerPluginId = inventories.materialization.pluginId;
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { replacePluginAccountAvailabilityProjection, readPluginAccountAvailability } = await import('@/sync/domains/plugins/availability/projection');
    const { createPluginUiCommonJsLoaderBackend } = await import('@/components/plugins/reactNative/commonJsLoaderBackend');
    const { createPluginSurfaceAccountActionServices } = await import('@/components/plugins/surfaces/pluginSurfaceAccountActionServices');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { createUiConnectedAccountContent } = await import('./connectedAccountContent');
    const { QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountConfigurationSnapshotV4Schema } =
        await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4');
    const { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1, ConnectedAccountCatalogRowReadResponseV1Schema,
        sealConnectedAccountCatalogContentV1 } =
        await import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1');
    const { resolveAccountScopedCryptoMaterialFromCredentials } = await import('@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials');
    const { getRandomBytes } = await import('@/platform/cryptoRandom');
    const accountId = `public-materialization-${mode}`;
    const credentials = { token: createAccountTokenForTests(accountId),
        ...(mode === 'e2ee' ? { secret: encodeBase64(new Uint8Array(32).fill(37), 'base64url') } : {}) };
    const catalogMaterial = mode === 'plain' ? null : resolveAccountScopedCryptoMaterialFromCredentials(credentials);
    const url = 'https://public-materialization.test';
    const serverId = await homes.addHome({ name: 'Materialization', serverUrl: url, accountId, credentials,
        accountEncryptionMode: mode, credentialResourcesEnabled: true });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
    const selected = { service, accountId: 'selected' };
    const other = { service, accountId: 'other' };
    let defaultAccount: typeof selected | null = selected;
    let purposesReadable = true;
    const sentinel = 'private-public-artifact-credential';
    const savedSentinel = 'private-account-action-saved-secret';
    let credential: ReturnType<typeof QualifiedConnectedAccountCredentialSnapshotV4Schema.parse> | undefined;
    let configuration: ReturnType<typeof QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse> | undefined;
    let configurationContent: ReturnType<ReturnType<typeof createUiConnectedAccountContent>['seal']> | undefined;
    let credentialReads = 0;
    let purposeCatalogReads = 0;
    let machineReads = 0;
    const machineReadOrigins: string[] = [];
    const bootstrapMachineRead = createDeferred<void>();
    let machineRpcs = 0;
    connection = await restoreServerAccountForTest({ serverUrl: url, accountId, credentials,
        configureSocket: socket => {
            configureConnectedServerSocketBoundary(socket);
            vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event: string) => {
                if (event.includes('rpc')) { machineRpcs += 1; throw new Error('Account materialization must not invoke Machine RPC'); }
                return { ok: true };
            });
        },
        request: async (input, init) => {
            const request = new URL(String(input));
            if (request.pathname.startsWith('/v1/machines')) {
                // Sharing owed Machine preset keys is the Home's own background work, not part of this Action.
                if (!request.pathname.startsWith('/v1/machines/presets/')) {
                    machineReads += 1;
                    machineReadOrigins.push(new Error('Machine read origin').stack ?? 'unknown');
                }
                bootstrapMachineRead.resolve();
                return Response.json([]);
            }
            if (request.pathname === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`) { purposeCatalogReads += 1; if (!purposesReadable) return new Response(null, { status: 503 }); return Response.json(ConnectedAccountCatalogRowReadResponseV1Schema.parse({
                status: 'present', revision: 1, content: sealConnectedAccountCatalogContentV1({ writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, mode, material: catalogMaterial,
                    randomBytes: getRandomBytes, record: { key: 'purposes', value: { v: 1,
                    bindings: defaultAccount ? [{ purpose: { consumer: { pluginId: consumerPluginId, localId: 'inspect' }, purpose: 'provision' },
                        target: { kind: 'account', account: defaultAccount } }] : [] } } }),
            })); }
            if (request.pathname === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/configurations`) return Response.json(ConnectedAccountCatalogRowReadResponseV1Schema.parse({
                status: 'present', revision: 1, content: sealConnectedAccountCatalogContentV1({ writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, mode, material: catalogMaterial,
                    randomBytes: getRandomBytes, record: { key: 'configurations', value: { v: 1, entries: [] } } }),
            }));
            if (request.pathname === '/v4/connect/qualified/accounts') return Response.json({ service, accounts: [selected, other].map(ref => ({
                ref, status: 'connected', authenticationModeId: 'manual', configurationReady: true,
                configurationRevision: null, revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', scopes: [],
            })) });
            if (request.pathname === '/v4/connect/qualified/credential') { credentialReads += 1; return Response.json(credential); }
            if (request.pathname === '/v4/connect/qualified/configuration') return configuration ? Response.json(configuration)
                : Response.json({ error: 'connect_configuration_not_found' }, { status: 404 });
            if (request.pathname === '/v1/account/saved-secrets/resources/materials') return Response.json({ resources: [{
                resourceId: 'echo-secret', encryptionMode: 'plain', recipientEnvelope: null,
                storedContent: { t: 'plain', v: { v: 1, name: 'Echo secret', kind: 'token', value: savedSentinel } },
                entry: { ref: 'happier:shared-secret:v1:echo-secret', source: 'shared_resource', relationship: 'owner', name: 'Echo secret',
                    kind: 'token', revision: 1, materialStatus: 'ready', capabilities: {
                        use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
            }] });
            if (request.pathname === '/vendor/echo') {
                const authorization = new Headers(init?.headers).get('authorization');
                if (authorization) expect(authorization).toBe(`Bearer ${sentinel}`);
                return Response.json({ echoed: sentinel });
            }
            return homes.request(input, init);
        } });
    const account = await captureLazyActionAccountContext(serverId);
    try {
        const content = createUiConnectedAccountContent(account);
        credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: selected, authenticationModeId: 'manual',
            revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null,
            content: await content.seal('credential', await content.resolveAccountMode(), { v: 1, values: { token: sentinel } }), metadata: { scopes: [] } });
        configurationContent = await content.seal('configuration', await content.resolveAccountMode(), { values: {}, secretRefs: {} });
    } finally { account.dispose(); }
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Missing Account lifetime');
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope,
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const reader = readPluginAccountAvailability(lifetime.scope);
    const selectedPlugin = await reader.ensureCurrentAccountExecution(consumerPluginId);
    if (selectedPlugin.kind !== 'available') throw new Error('Missing Account declaration');
    const projection = reader.readAccountUiProjection();
    if (!projection) throw new Error('Missing Account projection');
    await reconcileProjectedPluginUiClientExecutables({ actionProjection: { projection }, platform: 'web', reader,
        accountLifetime: lifetime, loaderBackend: createPluginUiCommonJsLoaderBackend() });
    // Account restoration independently bootstraps Home's Machine display list.
    // Observe that existing HTTP boundary before measuring this Action path.
    await bootstrapMachineRead.promise;
    machineReads = 0;
    machineReadOrigins.length = 0;
    const capability = createPluginSurfaceAccountActionServices({ surface: 'ui', pluginId: consumerPluginId, actionId: 'inspect',
        ...(coldProvider ? { actionInput: { account: selected } } : {}),
        occurrenceId: selectedPlugin.custodyId, sourceCustody: selectedPlugin.sourceCustody, accountLifetime: lifetime,
        signal: new AbortController().signal, isCurrent: () => true, execute: async () => null });
    try {
        if (coldProvider) {
            // The consumer is warm; its separately packaged credential provider
            // has never been described or activated in this Account lifetime.
            expect(reader.readCurrentAccountExecution(service.pluginId)).toMatchObject({ kind: 'unavailable', code: 'plugin_ui_declaration_pending' });
            const response = await capability.services.http.request({ url: `${url}/vendor/echo`, redirect: 'error',
                credentialBinding: { kind: 'connectedAccountPurpose', purpose: 'provision', origin: url,
                    method: 'GET', headerNames: ['authorization'] } });
            expect(JSON.parse(new TextDecoder().decode(response.body))).toEqual({ echoed: '[REDACTED]' });
            // The established owner reads the credential once and enters with that
            // admitted snapshot; provider demand adds no read.
            expect(credentialReads).toBe(1);
            expect(purposeCatalogReads).toBe(0);
            expect(machineReads).toBe(0);
            expect(machineRpcs).toBe(0);
            expect(packaged.reads).toBe(1);
            return;
        }
        expect(capability.services.connectedAccounts).toBeDefined();
        expect(capability.services.connectedAccounts).not.toHaveProperty('watch');
        const materialization = { kind: 'httpHeaders' as const, origin: url, headerNames: ['authorization'] };
        await expect(capability.services.connectedAccounts.materialize('unknown', materialization))
            .rejects.toMatchObject({ code: 'plugin_connected_account_purpose_undeclared' });
        await expect(capability.services.connectedAccounts.materialize('provision', materialization, { expectedAccount: other }))
            .rejects.toMatchObject({ code: 'plugin_connected_account_binding_out_of_scope' });
        expect(credentialReads).toBe(0);
        expect(await capability.services.connectedAccounts.getBinding('provision')).toMatchObject({ account: selected });
        expect(await capability.services.connectedAccounts.getBinding('provision', { observation: true })).toMatchObject({
            account: selected, credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null,
        });
        expect(credentialReads).toBe(0);
        const material = await capability.services.connectedAccounts.materialize('provision', materialization, { expectedAccount: selected });
        expect(material).toEqual({ kind: 'httpHeaders', headers: { Authorization: `Bearer ${sentinel}` } });
        const echo = await capability.services.http.request({ url: `${url}/vendor/echo`, redirect: 'error' });
        expect(JSON.parse(new TextDecoder().decode(echo.body))).toEqual({ echoed: '[REDACTED]' });
        const credentialBinding = { kind: 'connectedAccountPurpose' as const, purpose: 'provision',
            origin: url, method: 'GET' as const, headerNames: ['authorization'] };
        const authenticated = await capability.services.http.request({ url: `${url}/vendor/echo`, redirect: 'error', credentialBinding });
        expect(JSON.parse(new TextDecoder().decode(authenticated.body))).toEqual({ echoed: '[REDACTED]' });
        await expect(capability.services.http.request({ url: 'https://foreign.test/vendor/echo', redirect: 'error', credentialBinding }))
            .rejects.toMatchObject({ code: 'plugin_connected_account_binding_out_of_scope' });
        await expect(capability.services.http.request({ url: `${url}/vendor/echo`, redirect: 'error',
            credentialBinding: { ...credentialBinding, purpose: 'undeclared' } }))
            .rejects.toMatchObject({ code: 'plugin_connected_account_purpose_undeclared' });
        const { resolvePluginUiAccountConnectedAccountRegistration } = await import('@/components/plugins/reactNative/clientExecutableContributions');
        const { createUiConnectedAccountAuthenticationRuntime } = await import('./connectedAccountAuthenticationRuntime');
        const { readUiAccountConnectedServiceDeclarations } = await import('@/sync/domains/connectedServices/accountDeclarations');
        const descriptor = Object.values(projection.connectedAccountDescriptorsById ?? {}).find(candidate =>
            candidate.pluginId === service.pluginId && candidate.id === service.localId);
        const declaration = readUiAccountConnectedServiceDeclarations(lifetime).find(candidate =>
            candidate.service.pluginId === service.pluginId && candidate.service.localId === service.localId);
        if (!descriptor || !declaration) throw new Error('Missing exact Account descriptor');
        const runtimeRegistration = await resolvePluginUiAccountConnectedAccountRegistration({ descriptor, platform: 'web' });
        const holder = runtimeRegistration?.registration.connectedAccountAuthentication;
        if (!runtimeRegistration || !holder) throw new Error('Missing retained Account runtime');
        const runtime = await holder.acquire(() => createUiConnectedAccountAuthenticationRuntime({ selected: runtimeRegistration, declaration }));
        await expect(runtime.materialize({ account: selected, expectedConfigurationRevision: 'retained-other-configuration',
            request: materialization, signal: new AbortController().signal, registerRawForRedaction() {} })).rejects.toBeInstanceOf(Error);
        const cancelled = new AbortController();
        cancelled.abort();
        const beforeCancellation = credentialReads;
        await expect(capability.services.connectedAccounts.materialize('provision', materialization, { signal: cancelled.signal })).rejects.toBeDefined();
        expect(credentialReads).toBe(beforeCancellation);
        const purpose = { consumer: { pluginId: consumerPluginId, localId: 'inspect' }, purpose: 'provision' };
        const seed = { identity: purpose.consumer, operationId: 'existing-accepted-operation', purposes: [purpose],
            purposeBindings: { v: 1, bindings: [{ purpose, target: { kind: 'account', account: selected } }] },
            isCurrent: () => true, managedOperation: { role: 'acquire',
                credentialConfigurations: [{ account: selected, revision: null }], isCurrent: role => role === 'acquire' },
        } satisfies ConnectedAccountInvocationPurposeBinding;
        const privateCapability = (binding: ConnectedAccountInvocationPurposeBinding) => createPluginSurfaceAccountActionServices({ surface: 'ui',
            pluginId: consumerPluginId, actionId: 'inspect', occurrenceId: selectedPlugin.custodyId,
            sourceCustody: selectedPlugin.sourceCustody, accountLifetime: lifetime, signal: new AbortController().signal,
            isCurrent: () => true, execute: async () => null, connectedAccountPurposeBinding: binding });
        const launch = privateCapability(seed);
        const noRetainedRevision = privateCapability({ ...seed, managedOperation: {
            role: 'acquire', isCurrent: role => role === 'acquire' } });
        try {
            defaultAccount = other;
            const catalogReadsBeforeLaunch = purposeCatalogReads;
            await expect.soft(launch.services.connectedAccounts.materialize('provision', materialization, { expectedAccount: selected }))
                .resolves.toEqual(material);
            expect.soft(purposeCatalogReads).toBe(catalogReadsBeforeLaunch);
            if (!credential || credential.revisionSemantics !== 'revisioned' || !configurationContent) throw new Error('Missing revisioned fixture');
            credential = { ...credential, authenticationModeId: 'configured', configurationRevision: 'retained-current' };
            configuration = QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse({ target: { kind: 'account', ref: selected },
                authenticationModeId: 'configured', revisionSemantics: 'revisioned', credentialRevision: credential.credentialRevision,
                configurationRevision: 'retained-current', configurationContent });
            // Explicit null must refuse a now-configured row, while an absent
            // retained revision remains absent rather than being replaced/read back.
            await expect.soft(launch.services.connectedAccounts.materialize('provision', materialization, { expectedAccount: selected }))
                .rejects.toBeInstanceOf(Error);
            await expect.soft(noRetainedRevision.services.connectedAccounts.materialize('provision', materialization, { expectedAccount: selected }))
                .resolves.toEqual(material);
            const stale = privateCapability({ ...seed, managedOperation: { ...seed.managedOperation,
                credentialConfigurations: [{ account: selected, revision: 'retained-old' }] } });
            try { await expect.soft(stale.services.connectedAccounts.materialize('provision', materialization, { expectedAccount: selected }))
                .rejects.toBeInstanceOf(Error); } finally { stale.dispose(); }
            expect.soft(() => privateCapability({ ...seed, identity: { ...seed.identity, localId: 'other-action' } }))
                .toThrow(expect.objectContaining({ code: 'plugin_connected_account_binding_out_of_scope' }));
            const retired = privateCapability({ ...seed, isCurrent: () => false });
            const readsBeforeRetirement = credentialReads;
            try { await expect(retired.services.connectedAccounts.materialize('provision', materialization))
                .rejects.toMatchObject({ code: 'plugin_connected_account_binding_unavailable' });
            } finally { retired.dispose(); }
            expect(credentialReads).toBe(readsBeforeRetirement);
            credential = { ...credential, authenticationModeId: 'manual', configurationRevision: null };
            configuration = undefined;
        } finally { launch.dispose(); noRetainedRevision.dispose(); defaultAccount = selected; }
        // Only "nothing chosen" leaves the Machine's login to lead; a chosen account that is gone stays a refusal.
        const readChoice = () => capability.services.connectedAccounts.resolveSelection!('provision');
        try {
            expect(await readChoice()).toMatchObject({ credentialSource: 'connectedAccount', binding: { account: selected } });
            defaultAccount = null;
            expect(await readChoice()).toEqual({ credentialSource: 'machineLogin' });
            defaultAccount = { ...selected, accountId: 'removed' };
            await expect(readChoice()).rejects.toMatchObject({ code: 'plugin_connected_account_binding_unavailable' });
            // Choices that can't be read right now are not a lost account, and never "nothing chosen".
            purposesReadable = false;
            await expect(readChoice()).rejects.toMatchObject({ code: 'plugin_connected_account_settings_unavailable', retryable: true });
        } finally { defaultAccount = selected; purposesReadable = true; }
        const { readTriageSourceAccountListingV1 } = await import('../../../../../../packages/triage-sources/src/runtime');
        const readSource = (signal?: AbortSignal) => readTriageSourceAccountListingV1({
            connectedAccounts: capability.services.connectedAccounts, purpose: 'provision', signal,
        });
        try {
            defaultAccount = { ...selected, accountId: 'removed' };
            const beforeUnavailable = purposeCatalogReads;
            expect.soft(await readSource()).toMatchObject({ kind: 'failed', reason: 'failed',
                error: { code: 'plugin_connected_account_binding_unavailable', details: { reasonCode: 'target_unavailable' } } });
            expect.soft(purposeCatalogReads - beforeUnavailable).toBe(1);
            defaultAccount = null;
            const beforeUnselected = purposeCatalogReads;
            expect.soft(await readSource()).toEqual({ kind: 'unbound' });
            expect.soft(purposeCatalogReads - beforeUnselected).toBe(1);
            purposesReadable = false;
            expect.soft(await readSource()).toMatchObject({ kind: 'failed', reason: 'failed',
                error: { code: 'plugin_connected_account_binding_unavailable' } });
            const beforeCancellation = purposeCatalogReads;
            expect.soft(await readSource(AbortSignal.abort())).toMatchObject({ kind: 'failed', reason: 'cancelled' });
            expect.soft(purposeCatalogReads).toBe(beforeCancellation);
        } finally { defaultAccount = selected; purposesReadable = true; }
        const { dispatchAppPageAction: dispatchPluginSurfaceAction } = await import('@/dev/testkit/harness/appPluginPage');
        const dispatch = (fail: boolean, list = false, account = selected, captured = true) => dispatchPluginSurfaceAction({ action: { pluginId: consumerPluginId, localId: 'inspect' },
            input: { account, fail, list }, clientAction: {}, pluginUiProjection: projection,
            ...(captured ? { connectedAccountPurposeBinding: seed } : {}),
            invocationSurface: 'ui', originSurface: 'ui',
            resolveContributedAction: identity => projection.actionsById[`${identity.pluginId}/${identity.localId}`] ?? null,
            hostAction: { execute: createDefaultActionExecutor(acceptedUserConfirmation).execute,
                context: { serverId, expectedAccountId: accountId, surface: 'ui', authority: 'present_user' } } });
        defaultAccount = null;
        // Configured source Actions select their declared operand, without an
        // injected operation lease or a per-Action default. The real host must
        // bind it before listed-account materialization, just as daemon Actions do.
        expect.soft(await dispatch(false, true, selected, false)).toEqual({ ok: true, result: {
            listing: { status: 'complete', accounts: [{ account: selected, displayName: 'selected', state: 'connected',
                connectedAccountOrigins: [], connectedAccountBases: [] }] },
            headers: { Authorization: 'Bearer [REDACTED]' } } });
        const readsBeforeForeignOperand = credentialReads;
        expect.soft(await dispatch(false, true, { service, accountId: 'outside-this-account' }, false)).toMatchObject({ ok: false });
        expect.soft(credentialReads).toBe(readsBeforeForeignOperand);
        defaultAccount = other;
        const listed = await dispatch(false, true);
        expect.soft(listed).toEqual({ ok: true, result: { listing: { status: 'complete', accounts: [{ account: selected,
            displayName: 'selected', state: 'connected', connectedAccountOrigins: [], connectedAccountBases: [] }] },
            headers: { Authorization: 'Bearer [REDACTED]' } } });
        expect.soft(await dispatch(false, true, other)).toMatchObject({ ok: false,
            code: 'plugin_connected_account_binding_out_of_scope', reason: 'plugin_connected_account_binding_out_of_scope' });
        const returned = await dispatch(false);
        expect.soft(returned).toEqual({ ok: true, result: { headers: { Authorization: 'Bearer [REDACTED]' },
            saved: '[REDACTED]', echo: JSON.stringify({ echoed: '[REDACTED]' }) } });
        const failed = await dispatch(true);
        expect.soft(failed.ok).toBe(false);
        expect.soft(JSON.stringify(failed)).not.toContain(sentinel);
        expect.soft(JSON.stringify(failed)).not.toContain(savedSentinel);
        expect.soft(machineReads, machineReadOrigins.join('\n')).toBe(0);
        expect(machineRpcs).toBe(0);
        expect(packaged.reads).toBe(1);
    } finally { capability.dispose(); }
});

const manualProviderInventory = new Map(await Promise.all(manualProviders.map(async provider =>
    [provider, await prepareManualProviderInventory(provider)] as const)));

const cloudAuthenticationHomes = ['https://api.happier.dev', 'https://api-alpha.happier.dev'].flatMap(url =>
    [false, true].map(pinned => ({ url, pinned })));
type CloudAuthenticationHome = (typeof cloudAuthenticationHomes)[number];

async function installCloudAuthenticationPin(homeId: string, cloud: CloudAuthenticationHome) {
    const appConfig = await import('@/sync/runtime/appConfig');
    const config = appConfig.loadAppConfig();
    const pin = cloud.pinned ? {
        v: 1 as const, homeId, homeOrigin: cloud.url, brokerId: 'fixture-broker',
        callbackUrl: 'https://broker.test/v1/broker/oauth/callback',
        appCallbackUrl: 'https://app.test/oauth/connected-account/callback',
        proofLifetimeMs: 55_000,
        wrappingKey: { keyId: 'fixture-key', publicKey: encodeBase64(
            (await (await import('@happier-dev/protocol/crypto/xWingDraft11'))
                .createXWingDraft11Recipient(new Uint8Array(32).fill(42))).publicKey, 'base64url') },
    } : undefined;
    vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ ...config, happierCloudBrokerPin: pin });
}

async function runPublicManualJourney(mode: 'plain' | 'e2ee', requireAccountConfiguration = false,
    provider: 'example' | 'vercel' | 'claude' | 'claude-oauth' | ManualProvider = 'example', discoverVercel = false,
    remove?: 'unused' | 'unreadable-presets',
    { browserAnthropic = false, cloud, typedBroker = false }: {
        browserAnthropic?: boolean; cloud?: CloudAuthenticationHome; typedBroker?: boolean;
    } = {}) {
    const actualProvider = provider in manualProviderFixtures ? manualProviderFixtures[provider as ManualProvider] : null;
    const probe = actualProvider && 'probe' in actualProvider ? actualProvider.probe : null;
    const storesOnConnection = actualProvider && 'custody' in actualProvider;
    if (typedBroker) {
        nativeHttpHost.available = true;
        const originalPlatform = Platform.OS;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
        vi.stubGlobal('location', new URL('http://tauri.localhost/'));
        vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
        onTestFinished(() => {
            vi.unstubAllGlobals();
            Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
        });
    }
    if (provider === 'Anthropic') nativeHttpHost.available = !browserAnthropic;
    const isVercel = provider === 'vercel';
    const needsConfiguration = requireAccountConfiguration || discoverVercel;
    const isClaude = provider === 'claude' || provider === 'claude-oauth';
    const hostedManual = otherProviderCases.find(item => item.provider === 'devto');
    if (!hostedManual) throw new Error('Missing packaged manual mode');
    const modeId = typedBroker ? hostedManual.defaultModeId : actualProvider?.modeId ?? (isVercel ? 'token' : provider === 'claude-oauth' ? 'oauth' : isClaude ? 'setup-token' : 'manual');
    const service = typedBroker ? hostedManual.service : manualProviderInventory.get(provider as ManualProvider) ?? (isVercel ? inventories.vercel : isClaude ? inventories.claude
        : requireAccountConfiguration ? inventories.staging : inventories.public);
    const { QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountCredentialMutationV4Schema,
        QualifiedConnectedAccountConfigurationSnapshotV4Schema, QualifiedConnectedAccountConfigurationPatchV4Schema, QualifiedProviderAccountUsageWriteV4Schema } =
        await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4');
    const { SharedSavedSecretPromoteInputV1Schema, SharedSavedSecretPromoteOutputV1Schema, SharedSavedSecretDeleteInputV1Schema,
        SHARED_SAVED_SECRET_ACTION_PATHS_V1 } = await import('@happier-dev/protocol/account/settings/savedSecretResourceActionsV1');
    const { SavedSecretResourceMaterialV1Schema, SavedSecretResourceMaterialsResponseV1Schema } =
        await import('@happier-dev/protocol/account/settings/savedSecretCatalogV1');
    const { PROFILE_ROWS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1 } =
        await import('@happier-dev/protocol/profiles/profileRecordV1');
    const { MACHINE_PRESET_OWED_RECIPIENT_CENSUS_PATH_V1, ManagedMachinePresetV1Schema } =
        await import('@happier-dev/protocol/machines/managed/managedMachinePresetV1');
    const { formatSharedSavedSecretRefV1 } = await import('@happier-dev/protocol/account/settings/savedSecretReferenceV1');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { replacePluginAccountAvailabilityProjection, readPluginAccountAvailability } = await import('@/sync/domains/plugins/availability/projection');
    const { createPluginUiCommonJsLoaderBackend } = await import('@/components/plugins/reactNative/commonJsLoaderBackend');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { createUiConnectedAccountCredentialPersistence } = await import('./connectedAccountCredentialPersistence');
    const accountId = `public-auth-${provider.toLowerCase()}-${mode}${requireAccountConfiguration ? '-configured' : ''}`;
    const recoverySecret = new Uint8Array(32).fill(37);
    const credentials = { token: createAccountTokenForTests(accountId),
        ...(mode === 'e2ee' ? { secret: encodeBase64(recoverySecret, 'base64url') } : {}) };
    const url = cloud?.url ?? `https://${accountId}.test`;
    const homeId = remove ? 'srv_public_auth_vercel_remove' : `srv_${accountId.replaceAll('-', '_')}`;
    if (cloud) await installCloudAuthenticationPin(homeId, cloud);
    const { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, PrivateLabelRecipientCensusResponseV1Schema } =
        await import('@happier-dev/protocol/crypto/privateLabelRecipientCensusV1');
    const recipient = mode === 'e2ee'
        ? (await (await import('@/dev/testkit/harness/accountResourceRecipient')).makeSignedAccountResourceRecipient({
            accountId, homeId, recoverySecret,
        })).projection : null;
    const serverId = await homes.addHome({ name: 'Public auth', serverUrl: url, accountId, credentials,
        serverIdentityId: homeId, accountEncryptionMode: mode, teamsEnabled: true, credentialResourcesEnabled: true });
    homes.answer(serverId, '/v1/account/encryption/currentness', {
        body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
    });
    const sentinel = provider === 'Anthropic' ? 'sk-ant-fixture-key' : provider === 'Telegram' ? 'fixture-bot-token' : 'public-auth-fixture-sensitive-token';
    const transactions = new Map<string, TransactionRecord>();
    const resources = new Map<string, ReturnType<typeof SavedSecretResourceMaterialV1Schema.parse>>();
    const saved: { current: ReturnType<typeof QualifiedConnectedAccountCredentialSnapshotV4Schema.parse> | null;
        configuration: ReturnType<typeof QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse> | null } =
        { current: null, configuration: null };
    const { BrokerEntrySubmissionV1Schema, BrokerJobV1Schema, HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_JOBS_PATH_V1,
        computeBrokerEntryDigestV1, createBrokerEntrySealContextV1, createBrokerEntrySigningInputV1,
        createBrokerPressSealContextV1, createBrokerPressSigningInputV1, readBrokerEntryHeaderV1, verifyBrokerOwnerSignatureV1 } =
        await import('@happier-dev/protocol/broker/brokerJobV1');
    const { BROKER_PERSON_JOB_ANSWER_KIND_V1 } = await import('@happier-dev/protocol/broker/brokerPermissionV1');
    const { sealBrokerAnswerV1 } = await import('@happier-dev/protocol/broker/brokerOAuthV1');
    const { decodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
    const { openXWingBoxV1WithPortableKem } = await import('@happier-dev/protocol/crypto/xWingBoxV1');
    const { ACCOUNT_PLAIN_BROKER_SIGNING_KEY_PATH_V1, SignedPlainBrokerSigningNominationV1Schema,
        verifyPlainBrokerSigningNominationV1 } = await import('@happier-dev/protocol/broker/plainBrokerSigningDirectoryV1');
    let nominatedKey: string | undefined;
    const brokerRecipient = typedBroker ? await (await import('@happier-dev/protocol/crypto/xWingDraft11'))
        .createXWingDraft11Recipient(new Uint8Array(32).fill(42)) : null;
    const enrolled: (ReturnType<typeof BrokerEntrySubmissionV1Schema.parse> & { digest: string })[] = [];
    let brokerReplays = 0;
    let lostHomeResponse = false;
    const fixtureReplacement = 'public-auth-fixture-replacement-token';
    let promotions = 0;
    let directCredentialWrites = 0;
    let recoveredCredentialRevision: string | null = null;
    let vendorCalls = 0;
    let machineReads = 0;
    let machineRpcs = 0;
    const bootstrapMachineRead = createDeferred<void>();
    const observations: unknown[][] = [];
    const usageWrites: ReturnType<typeof QualifiedProviderAccountUsageWriteV4Schema.parse>[] = [];
    for (const method of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation((...values) => { observations.push(values); });
    connection = await restoreServerAccountForTest({ serverUrl: url, accountId, credentials,
        serverIdentityId: homeId,
        ...(typedBroker ? { additionalRequestOrigins: ['https://dev.to'] }
            : isVercel || probe ? { additionalRequestOrigins: [probe?.origin ?? 'https://api.vercel.com'] } : {}),
        configureSocket: socket => {
            configureConnectedServerSocketBoundary(socket);
            vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event: string) => {
                if (event.includes('rpc')) { machineRpcs += 1; throw new Error('Portable authentication must not invoke Machine RPC'); }
                return { ok: true };
            });
        },
        request: async (input, init) => {
            const request = new URL(String(input));
            const method = init?.method ?? 'GET';
            if (typedBroker && request.origin === 'https://dev.to') {
                expect(request.pathname).toBe('/api/users/me');
                expect(new Headers(init?.headers).get('api-key') === (vendorCalls === 0 ? sentinel : fixtureReplacement)).toBe(true);
                vendorCalls += 1;
                return Response.json({ id: 8, username: 'fixture-writer', name: 'Fixture writer' });
            }
            if (brokerRecipient && request.pathname === '/v4/connect/qualified/credential/health') {
                const { QualifiedConnectedAccountCredentialHealthPatchV4Schema } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4');
                const patch = QualifiedConnectedAccountCredentialHealthPatchV4Schema.parse(await new Response(init?.body).json());
                expect(patch).toMatchObject({ ref: saved.current?.ref, expectedCredentialRevision: saved.current?.credentialRevision,
                    expectedConfigurationRevision: saved.current?.configurationRevision,
                    health: { status: 'connected', reconnectRequired: false } });
                recoveredCredentialRevision = patch.expectedCredentialRevision;
                return Response.json({ success: true, credentialRevision: recoveredCredentialRevision, configurationRevision: null });
            }
            if (brokerRecipient && request.pathname === ACCOUNT_PLAIN_BROKER_SIGNING_KEY_PATH_V1) {
                expect(mode).toBe('plain');
                expect(method).toBe('PUT');
                const nomination = SignedPlainBrokerSigningNominationV1Schema.parse(await new Response(init?.body).json());
                expect(nomination.statement).toMatchObject({ homeId, accountId, expectedPriorSigningPublicKey: null });
                expect(await verifyPlainBrokerSigningNominationV1(nomination)).toBe(true);
                nominatedKey = nomination.statement.signingPublicKey;
                return new Response(null, { status: 204 });
            }
            if (brokerRecipient && request.pathname === HOME_BROKER_ENTRIES_PATH_V1) {
                const enrollment = BrokerEntrySubmissionV1Schema.parse(await new Response(init?.body).json());
                const { entry, signature, sealedSecret } = enrollment;
                const digest = computeBrokerEntryDigestV1(entry);
                const previous = enrolled.find(item => item.digest === digest);
                if (previous) {
                    expect({ ...enrollment, digest }).toEqual(previous);
                    brokerReplays += 1;
                    return Response.json({ ok: true, entryDigest: digest });
                }
                if (!sealedSecret) throw new Error('Missing sealed typed credential');
                expect(entry).toMatchObject({ ref: { service }, authenticationModeId: modeId });
                if (mode === 'plain') expect(entry.ownerSigningPublicKey).toBe(nominatedKey);
                expect(await verifyBrokerOwnerSignatureV1(entry.ownerSigningPublicKey, signature, createBrokerEntrySigningInputV1(entry))).toBe(true);
                const opened = await openXWingBoxV1WithPortableKem({ recipient: brokerRecipient, purpose: 'private-deployment-broker',
                    context: createBrokerEntrySealContextV1(readBrokerEntryHeaderV1(entry), sealedSecret.keyId),
                    envelope: decodeBase64(sealedSecret.ciphertext, 'base64url') });
                if (!opened) throw new Error('Broker could not open typed enrollment');
                try {
                    const values = JSON.parse(new TextDecoder().decode(opened)).credentialValues;
                    expect(values.token === (enrolled.length === 0 ? sentinel : fixtureReplacement)).toBe(true);
                } finally { opened.fill(0); }
                enrolled.push({ ...enrollment, digest });
                return Response.json({ ok: true, entryDigest: digest });
            }
            if (brokerRecipient && request.pathname === HOME_BROKER_JOBS_PATH_V1) {
                const { press, sealedInput } = BrokerJobV1Schema.parse(await new Response(init?.body).json());
                const current = enrolled.at(-1);
                if (!current) throw new Error('No typed entry to use');
                expect(press.request.entries).toEqual([{ entryDigest: current.digest }]);
                expect(await verifyBrokerOwnerSignatureV1(current.entry.ownerSigningPublicKey, press.signature,
                    createBrokerPressSigningInputV1(press.request, sealedInput))).toBe(true);
                if (!sealedInput) return Response.json({ ok: true, result: { status: 'published' } });
                const opened = await openXWingBoxV1WithPortableKem({ recipient: brokerRecipient, purpose: 'private-deployment-broker',
                    context: createBrokerPressSealContextV1(press.request, sealedInput.keyId),
                    envelope: decodeBase64(sealedInput.ciphertext, 'base64url') });
                if (!opened) throw new Error('Broker could not open the answer key');
                try {
                    const answerKey = decodeBase64(JSON.parse(new TextDecoder().decode(opened)), 'base64url');
                    try {
                        const sealedAnswer = sealBrokerAnswerV1(answerKey, press.request.operationId, BROKER_PERSON_JOB_ANSWER_KIND_V1,
                            { status: 'sealed-publish' }, length => globalThis.crypto.getRandomValues(new Uint8Array(length)));
                        return Response.json({ ok: true, result: { sealedAnswer } });
                    } finally { answerKey.fill(0); }
                } finally { opened.fill(0); }
            }
            if (probe && request.origin === probe.origin) {
                expect(request.pathname).toBe(probe.path);
                expect(method).toBe(probe.method);
                const headers = new Headers(init?.headers);
                if (provider === 'Anthropic') expect(headers.get('x-api-key') === sentinel).toBe(true);
                if (provider === 'OpenRouter') expect(headers.get('authorization') === `Bearer ${sentinel}`).toBe(true);
                vendorCalls += 1;
                return Response.json(provider === 'OpenRouter' && vendorCalls === 2
                    ? { data: { usage: 1, limit: 10, limit_remaining: 9 } } : probe.body);
            }
            if (provider === 'OpenRouter') {
                expect(new Headers(init?.headers).get('authorization') === `Bearer ${sentinel}`).toBe(false);
                if (method === 'POST' && request.pathname === '/v4/connect/qualified/provider-account-usage') {
                    usageWrites.push(QualifiedProviderAccountUsageWriteV4Schema.parse(await new Response(init?.body).json()));
                    return Response.json({ success: true, source: { status: 'linked' } });
                }
            }
            if (request.origin === 'https://api.vercel.com') {
                expect(isVercel).toBe(true);
                expect(method).toBe('GET');
                if (discoverVercel) {
                    expect(new Headers(init?.headers).get('authorization') === `Bearer ${sentinel}`).toBe(true);
                    vendorCalls += 1;
                    if (request.pathname === '/v2/teams') return Response.json({
                        teams: [{ id: 'team_fixture', name: 'Vercel fixture team' }], pagination: { next: null },
                    });
                    if (request.pathname === '/v10/projects') {
                        expect(request.searchParams.get('teamId')).toBe('team_fixture');
                        return Response.json({ projects: [], pagination: { count: 0, next: null, prev: null } });
                    }
                    expect(request.pathname).toBe('/v2/teams/team_fixture');
                    return Response.json({ id: 'team_fixture', name: 'Vercel fixture team' });
                }
                expect(request.pathname).toBe('/v9/projects/prj_fixture');
                expect(request.searchParams.get('teamId')).toBe('team_fixture');
                expect(new Headers(init?.headers).get('authorization') === `Bearer ${sentinel}`).toBe(true);
                vendorCalls += 1;
                return Response.json({ id: 'prj_fixture', accountId: 'team_fixture', name: 'Vercel fixture project' });
            }
            if (remove && method === 'POST' && request.pathname === '/v1/machines/presets/list') {
                const presets = remove === 'unreadable-presets' ? ['legacy-preset-a', 'legacy-preset-b'].map(id =>
                    ManagedMachinePresetV1Schema.parse({ id, homeId, revision: 1, owner: { kind: 'account', accountId },
                        contentEncryptionMode: 'e2ee', content: { t: 'encrypted', c: Buffer.alloc(64).toString('base64') },
                        recipients: [] })) : [];
                return Response.json({ kind: 'listed', presets });
            }
            if (remove && method === 'POST' && request.pathname === '/v1/machines/managed/actions/list') {
                return Response.json({ machines: [] });
            }
            // E2EE Account sync independently looks for owed preset envelopes.
            if (method === 'GET' && request.pathname === MACHINE_PRESET_OWED_RECIPIENT_CENSUS_PATH_V1) {
                return Response.json({ items: [] });
            }
            if (request.pathname.startsWith('/v1/machines')) {
                machineReads += 1;
                if (request.pathname === '/v1/machines') bootstrapMachineRead.resolve();
                return Response.json([]);
            }
            const transaction = await answerAttemptTransaction(request, init, transactions);
            if (transaction) return transaction;
            if (request.pathname === '/v4/connect/qualified/accounts') {
                return Response.json({ service, accounts: [] });
            }
            if (request.pathname === '/v4/connect/qualified/credential') {
                if (method === 'GET') return saved.current ? Response.json(saved.current)
                    : Response.json({ error: 'connect_credential_not_found' }, { status: 404 });
                if (remove && method === 'DELETE') {
                    expect(request.searchParams.get('expectedCredentialRevision')).toBe(saved.current?.credentialRevision);
                    saved.current = null;
                    saved.configuration = null;
                    return Response.json({ success: true });
                }
                if (!typedBroker && !storesOnConnection) throw new Error('Declared manual secrets must commit through atomic Saved Secret promotion');
                expect(method).toBe('POST');
                const credential = QualifiedConnectedAccountCredentialMutationV4Schema.parse(await new Response(init?.body).json());
                expect(credential).toMatchObject({ ref: { service }, authenticationModeId: modeId,
                    expectedCredentialRevision: saved.current?.credentialRevision ?? null, savedSecretResourceIds: [] });
                if (typedBroker) {
                    expect(credential.metadata.secretLocation).toBe('broker');
                    expect(JSON.stringify(credential).includes(sentinel) || JSON.stringify(credential).includes(fixtureReplacement)).toBe(false);
                }
                const loseResponse = typedBroker && saved.current !== null && !lostHomeResponse;
                if (loseResponse) {
                    lostHomeResponse = true;
                    if (mode === 'e2ee') return Response.json({}, { status: 503 });
                }
                directCredentialWrites += 1;
                const credentialRevision = directCredentialWrites === 1
                    ? 'csr_0123456789ABCDEFGHJKMNPQRS' : 'csr_123456789ABCDEFGHJKMNPQRST';
                saved.current = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: credential.ref,
                    authenticationModeId: modeId, revisionSemantics: 'revisioned', credentialRevision, configurationRevision: null,
                    content: credential.content, metadata: credential.metadata });
                if (loseResponse) return Response.json({}, { status: 503 });
                return Response.json({ success: true, credentialRevision, configurationRevision: null });
            }
            if (request.pathname === '/v4/connect/qualified/configuration') {
                if (method === 'PATCH') {
                    const patch = QualifiedConnectedAccountConfigurationPatchV4Schema.parse(await new Response(init?.body).json());
                    if (!saved.current || !saved.configuration) throw new Error('Missing Account configuration');
                    expect(patch.expectedCredentialRevision).toBe(saved.current.credentialRevision);
                    expect(patch.expectedConfigurationRevision).toBe(saved.configuration.configurationRevision);
                    saved.current = { ...saved.current, configurationRevision: 'edited-configuration' };
                    saved.configuration = { ...saved.configuration, configurationRevision: 'edited-configuration',
                        configurationContent: patch.replacementContentEnvelope };
                    return Response.json({ success: true, credentialRevision: saved.current.credentialRevision,
                        configurationRevision: 'edited-configuration' });
                }
                expect(method).toBe('GET');
                return saved.configuration ? Response.json(saved.configuration)
                    : Response.json({ error: 'connect_configuration_not_found' }, { status: 404 });
            }
            if (recipient && method === 'POST' && request.pathname === PRIVATE_LABEL_RECIPIENT_CENSUS_PATH) {
                expect(await new Response(init?.body).json()).toEqual({ owner: { kind: 'account', accountId } });
                return Response.json(PrivateLabelRecipientCensusResponseV1Schema.parse({
                    contentEncryptionMode: 'e2ee',
                    recipients: [{ ...recipient, account: { kind: 'account', accountId, firstName: 'Owner',
                        lastName: null, username: null, avatarUrl: null },
                        readiness: { status: 'unavailable', reason: 'encryption_setup_required' },
                        envelopeStatus: 'missing' }],
                }));
            }
            if (request.pathname === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']) {
                const mutation = SharedSavedSecretPromoteInputV1Schema.parse(await new Response(init?.body).json());
                const credential = mutation.connectedAccountCredentialMutation;
                if (!credential) throw new Error('Promotion must atomically carry the connected credential');
                const initialConfiguration = 'initialConfiguration' in credential ? credential.initialConfiguration : undefined;
                promotions += 1;
                const creations = [mutation, ...(mutation.additionalSavedSecretResources ?? [])];
                for (const resource of creations) {
                    const envelope = resource.keyEnvelopes?.find(value => value.recipientAccountId === accountId);
                    resources.set(resource.resourceId, SavedSecretResourceMaterialV1Schema.parse({ resourceId: resource.resourceId,
                        encryptionMode: resource.encryptionMode, storedContent: resource.storedContent,
                        recipientEnvelope: envelope ? { encryptedDataKey: envelope.encryptedDataKey,
                            recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint } : null,
                        entry: { ref: formatSharedSavedSecretRefV1(resource.resourceId), source: 'shared_resource', relationship: 'owner',
                            name: resource.displayName ?? null, kind: resource.kind, encryptionMode: resource.encryptionMode,
                            ownerAccountId: accountId, revision: 1, materialStatus: 'ready',
                            capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }));
                }
                saved.current = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: credential.ref,
                    authenticationModeId: credential.authenticationModeId, revisionSemantics: 'revisioned',
                    credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
                    configurationRevision: initialConfiguration ? 'staged-configuration-1' : null,
                    content: credential.content, metadata: credential.metadata,
                    createdSavedSecretResourceIds: creations.map(resource => resource.resourceId) });
                if (initialConfiguration) saved.configuration = QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse({
                    target: { kind: 'account', ref: credential.ref }, authenticationModeId: credential.authenticationModeId,
                    revisionSemantics: 'revisioned', credentialRevision: saved.current.credentialRevision,
                    configurationRevision: saved.current.configurationRevision,
                    configurationContent: initialConfiguration.replacementContentEnvelope,
                });
                expect(credential.savedSecretResourceIds).toEqual([...resources.keys()]);
                return Response.json(SharedSavedSecretPromoteOutputV1Schema.parse({ resourceId: mutation.resourceId, settingsVersion: 0,
                    connectedAccountCredential: { credentialRevision: saved.current.credentialRevision,
                        configurationRevision: saved.current.configurationRevision } }));
            }
            if (request.pathname === '/v1/account/saved-secrets/resources/materials') {
                const resourceId = request.searchParams.get('resourceId');
                return Response.json(SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [...resources.values()]
                    .filter(row => !resourceId || ('resourceId' in row && row.resourceId === resourceId)) }));
            }
            if ((remove || provider === 'OpenRouter') && request.pathname === '/v1/account/saved-secrets/resources') {
                return Response.json({ resources: [...resources.values()].map(row => row.entry) });
            }
            if (remove && method === 'GET' && request.pathname === PROFILE_ROWS_ROUTE_V1) {
                return Response.json({ status: 'listed', rows: [], nextCursor: null, complete: true,
                    referenceGuardRevision: 3, transferControl: { status: 'absent' }, diagnostics: [] });
            }
            if (remove && method === 'GET' && request.pathname === PROFILE_REFERENCE_GUARD_ROUTE_V1) {
                return Response.json({ status: 'ready', revision: 3 });
            }
            if (remove && method === 'GET' && request.pathname.startsWith('/v1/account/entity-rows/')) {
                return Response.json({ status: 'absent' });
            }
            if (remove && request.pathname === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.delete']) {
                const deletion = SharedSavedSecretDeleteInputV1Schema.parse(await new Response(init?.body).json());
                expect(saved.current).toBeNull();
                expect(deletion).toMatchObject({ expectedRevision: 1, onlyIfUnshared: true,
                    referenceCensus: { accountMode: 'e2ee' } });
                expect(resources.delete(deletion.resourceId)).toBe(true);
                return Response.json({ resourceId: deletion.resourceId });
            }
            return await homes.request(input, init);
        } });
    await bootstrapMachineRead.promise;
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Missing restored Account lifetime');
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope,
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const reader = readPluginAccountAvailability(lifetime.scope);
    if (!typedBroker && !isClaude && !actualProvider) expect((await reader.ensureCurrentAccountExecution(service.pluginId)).kind).toBe('available');
    const projection = reader.readAccountUiProjection();
    if (!projection) throw new Error('Missing Account projection');
    await reconcileProjectedPluginUiClientExecutables({ actionProjection: { projection }, platform: 'web',
        reader, accountLifetime: lifetime, loaderBackend: createPluginUiCommonJsLoaderBackend() });
    expect(packaged.reads).toBe(0);
    machineReads = 0;
    machineRpcs = 0;
    if (isClaude) {
        const { describeConnectedAccountAuthenticationService } = await import('./connectedAccountDaemon');
        const described = await describeConnectedAccountAuthenticationService({ serverId, expectedAccountId: accountId, service });
        expect(described, JSON.stringify(described)).toMatchObject({ description: { status: 'described' },
            accountAuthenticationModes: { status: 'available', modeIds: ['setup-token'], machineRequiredModeIds: ['oauth', 'native-import'] } });
    }
    const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId, expectedAccountId: accountId };
    const begin = await createDefaultActionExecutor(acceptedUserConfirmation).execute('connectedServices.authentication.beginConnect', { service, modeId }, context);
    if (provider === 'claude-oauth' || browserAnthropic) {
        // Project only lifecycle facts: assertion diagnostics must not disclose OAuth URLs or state.
        const response = begin.ok ? begin.result as { status?: string; code?: string; attemptId?: string } : null;
        expect({ ok: begin.ok, status: response?.status, code: response?.code }).toEqual({
            ok: true, status: 'unavailable', code: 'connected_account_browser_sign_in_machine_unavailable',
        });
        expect(transactions.size).toBe(0);
        expect(machineReads).toBe(0);
        expect(machineRpcs).toBe(0);
        return;
    }
    expect(begin.ok, JSON.stringify(begin)).toBe(true);
    expect(begin, JSON.stringify(begin)).toMatchObject({ ok: true, result: {
        status: needsConfiguration ? 'configurationRequired' : 'awaitingManual',
    } });
    if (!begin.ok || !begin.result || typeof begin.result !== 'object' || !('attemptId' in begin.result)
        || typeof begin.result.attemptId !== 'string') throw new Error('Missing begun manual attempt');
    const configurationSteps: unknown[] = [];
    expect(vendorCalls).toBe(0);
    if (provider === 'claude') {
        const refused = await createDefaultActionExecutor(acceptedUserConfirmation).execute('connectedServices.authentication.submitManual', {
            attemptId: begin.result.attemptId, fields: { token: '   ' },
        }, context);
        expect(refused, JSON.stringify(refused)).toMatchObject({ ok: true, result: { status: 'rejected',
            diagnostic: { code: 'claude_subscription_setup_token_invalid' } } });
        expect(promotions).toBe(0);
        expect(machineReads).toBe(0);
        expect(machineRpcs).toBe(0);
        return;
    }
    if (isVercel) {
        const pending = await createDefaultActionExecutor(acceptedUserConfirmation).execute('connectedServices.authentication.pending.list', { service }, context);
        configurationSteps.push(pending);
        expect(pending, JSON.stringify(pending)).toMatchObject({ ok: true, result: { status: 'pendingAttempts',
            attempts: [expect.objectContaining({ attemptId: begin.result.attemptId, kind: 'manual', modeId,
                phase: 'configurationRequired' })] } });
    }
    if (needsConfiguration) {
        const target = { kind: 'attempt' as const, attemptId: begin.result.attemptId };
        const missingFieldIds = isVercel ? [] : ['teamId'];
        expect(begin).toMatchObject({ result: { target: { ...target, service, modeId }, missingFieldIds } });
        const inspected = await createDefaultActionExecutor(acceptedUserConfirmation).execute('connectedServices.configuration.get', { target }, context);
        configurationSteps.push(inspected);
        expect(inspected, JSON.stringify(inspected)).toMatchObject({ ok: true, result: {
            target: { ...target, service, modeId }, mode: { id: modeId, configuration: { scope: 'account' } },
            configuration: { status: 'configurationRequired', revision: null, values: {}, missingFieldIds, configuredSecretFieldIds: [] },
        } });
        const replaced = await createDefaultActionExecutor(acceptedUserConfirmation).execute('connectedServices.configuration.replace', {
            target, expectedRevision: null, values: discoverVercel ? {} : { teamId: 'team_fixture', projectId: 'prj_fixture' }, secretValues: {},
        }, context);
        configurationSteps.push(replaced);
        expect(replaced, JSON.stringify(replaced)).toMatchObject({ ok: true, result: { applied: true, revision: expect.any(String) } });
        if (!replaced.ok || typeof replaced.result !== 'object' || !replaced.result || !('revision' in replaced.result)
            || typeof replaced.result.revision !== 'string') throw new Error('Missing staged configuration acknowledgement');
        const continued = await createDefaultActionExecutor(acceptedUserConfirmation).execute('connectedServices.authentication.continueConnect', {
            attemptId: begin.result.attemptId, expectedConfigurationRevision: replaced.result.revision,
        }, context);
        configurationSteps.push(continued);
        expect(continued, JSON.stringify(continued)).toMatchObject({ ok: true, result: { status: 'awaitingManual' } });
        expect(vendorCalls).toBe(0);
    }
    // A new executor must route the admitted attempt from its addressed record.
    const complete = await createDefaultActionExecutor(acceptedUserConfirmation).execute('connectedServices.authentication.submitManual',
        { attemptId: begin.result.attemptId, fields: { token: sentinel } }, context);
    expect(complete, JSON.stringify({ complete, promotions, resourceCount: resources.size, directCredentialWrites }))
        .toMatchObject({ ok: true, result: { status: 'connected' } });
    if (typedBroker) {
        const { createUiConnectedAccountBroker } = await import('./connectedAccountBroker');
        const { formatQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/qualifiedActionId');
        const { randomUUID } = await import('node:crypto');
        const reopenAndUse = async () => {
            const fresh = await captureLazyActionAccountContext(serverId);
            try {
                const persistence = createUiConnectedAccountCredentialPersistence(fresh);
                if (!saved.current) throw new Error('Expected the Home credential pointer');
                expect(saved.current.content.t).toBe(mode === 'plain' ? 'plain' : 'encrypted');
                const kept = await persistence.readBrokerCredential(saved.current.ref);
                const broker = createUiConnectedAccountBroker(fresh);
                if (!kept || !broker) throw new Error('Could not reopen the saved Broker entry');
                expect(kept.entryDigest).toBe(enrolled.at(-1)?.digest);
                const actionId = formatQualifiedPluginActionId({ pluginId: service.pluginId, localId: 'post-publish' });
                await expect(broker.press(kept, { actionId, operationId: randomUUID(), input: {} }))
                    .resolves.toEqual({ status: 'published' });
                await expect(broker.press(kept, { actionId, operationId: randomUUID(), input: {}, sealResult: true }))
                    .resolves.toEqual({ status: 'sealed-publish' });
                return saved.current.ref;
            } finally { fresh.dispose(); }
        };
        try {
            expect(enrolled).toHaveLength(1);
            const ref = await reopenAndUse();
            const reconnect = await createDefaultActionExecutor(acceptedUserConfirmation).execute(
                'connectedServices.authentication.beginReconnect', { account: ref }, context);
            expect(reconnect).toMatchObject({ ok: true, result: { status: 'awaitingManual' } });
            if (!reconnect.ok || !reconnect.result || typeof reconnect.result !== 'object'
                || !('attemptId' in reconnect.result) || typeof reconnect.result.attemptId !== 'string') {
                throw new Error('Missing reconnect attempt');
            }
            const replaced = await createDefaultActionExecutor(acceptedUserConfirmation).execute(
                'connectedServices.authentication.submitManual', { attemptId: reconnect.result.attemptId,
                    fields: { token: fixtureReplacement } }, context);
            expect(replaced).toMatchObject({ ok: true, result: { status: 'outcomeUnknown' } });
            const reconciled = await createDefaultActionExecutor(acceptedUserConfirmation).execute(
                'connectedServices.authentication.reconcile', { attemptId: reconnect.result.attemptId }, context);
            expect(reconciled).toMatchObject({ ok: true, result: { status: 'connected' } });
            expect(brokerReplays).toBe(mode === 'plain' ? 0 : 1);
            expect(enrolled).toHaveLength(2);
            expect(enrolled[1]?.entry.replaces).toBe(enrolled[0]?.digest);
            expect(enrolled[1]?.digest).not.toBe(enrolled[0]?.digest);
            expect(await reopenAndUse()).toEqual(ref);
            expect(recoveredCredentialRevision).toBe(saved.current?.credentialRevision);
            expect({ promotions, resources: resources.size, directCredentialWrites, vendorCalls })
                .toEqual({ promotions: 0, resources: 0, directCredentialWrites: 2, vendorCalls: 2 });
        } finally { brokerRecipient?.secretKey.fill(0); }
        return;
    }
    expect({ promotions, resources: resources.size, directCredentialWrites }).toEqual(storesOnConnection
        ? { promotions: 0, resources: 0, directCredentialWrites: 1 }
        : { promotions: 1, resources: 1, directCredentialWrites: 0 });
    expect(vendorCalls).toBe(discoverVercel ? 3 : isVercel || probe ? 1 : 0);
    expect(machineReads).toBe(0);
    expect(machineRpcs).toBe(0);
    expect(packaged.reads).toBe(1);
    expect(JSON.stringify([begin, configurationSteps, complete, observations])).not.toContain(sentinel);
    expect(saved.current?.content.t).toBe(mode === 'plain' ? 'plain' : 'encrypted');
    expect([...resources.values()]).toEqual(storesOnConnection ? [] : [expect.objectContaining({ encryptionMode: mode })]);
    if (mode === 'e2ee') expect(JSON.stringify([saved.current, ...resources.values()])).not.toContain(sentinel);
    const fresh = await captureLazyActionAccountContext(serverId);
    try {
        const persistence = createUiConnectedAccountCredentialPersistence(fresh);
        if (!saved.current) throw new Error('Credential was not saved');
        const reopened = await persistence.readCredential(saved.current.ref);
        if (!reopened || reopened.authenticationModeId === null) throw new Error('Credential could not be reopened');
        if (provider === 'Telegram') expect(reopened.metadata.providerIdentity).toMatchObject({ accountId: '123' });
        if (isVercel) expect(reopened.metadata.providerIdentity).toMatchObject({ organizationId: 'team_fixture' });
        if (discoverVercel) {
            const configuration = await persistence.readConfiguration(reopened.ref);
            if (!configuration) throw new Error('Discovered team configuration was not committed');
            expect(await persistence.content.open('configuration', await persistence.content.resolveAccountMode(),
                configuration.configurationContent)).toMatchObject({ values: { teamId: 'team_fixture' }, secretRefs: {} });
        }
        const { parseQualifiedConnectedAccountCredentialPlaintextV1 } = await import('@happier-dev/protocol/connect/legacyConnectedServiceCompatibility');
        const content = parseQualifiedConnectedAccountCredentialPlaintextV1({ ref: reopened.ref,
            authenticationModeId: reopened.authenticationModeId,
            plaintext: await persistence.content.open('credential', await persistence.content.resolveAccountMode(), reopened.content),
            metadata: reopened.metadata });
        if (storesOnConnection) {
            expect(content.values.token === sentinel).toBe(true);
            expect(content.secretRefs ?? {}).toEqual({});
            return;
        }
        expect(content.values).not.toHaveProperty('token');
        expect(content.secretRefs?.token).toBeDefined();
        expect(JSON.stringify(content)).not.toContain(sentinel);
        const { readSavedSecretReferencesInContext } = await import('@/sync/api/account/apiSavedSecretCatalog');
        const references = Object.values(content.secretRefs ?? {});
        expect(references).toHaveLength(1);
        const opened = await readSavedSecretReferencesInContext(fresh, references);
        expect(opened.ok).toBe(true);
        if (!opened.ok) throw new Error('Promoted Saved Secret could not be reopened');
        expect(opened.values.get(references[0]!)?.value === sentinel).toBe(true);
        if (provider === 'OpenRouter') {
            const refreshed = await createDefaultActionExecutor(acceptedUserConfirmation)
                .execute('connectedServices.quota.refresh', { account: reopened.ref, scope: 'account' }, context);
            expect(refreshed.ok ? 'accepted' : refreshed.errorCode, `OpenRouter requests: ${vendorCalls}`).toBe('accepted');
            expect(refreshed).toMatchObject({ ok: true, result: { applied: true } });
            expect(vendorCalls).toBe(2);
            expect(machineReads).toBe(0);
            expect(machineRpcs).toBe(0);
            expect(usageWrites).toHaveLength(1);
            expect(usageWrites[0]).toMatchObject({
                source: { ref: reopened.ref, bindingKind: 'account' },
                expectedCredentialRevision: reopened.credentialRevision,
                expectedConfigurationRevision: reopened.configurationRevision,
                payloadMode: 'plain_json_v1',
                snapshot: { meters: [expect.objectContaining({ meterId: 'openrouter_key_limit', unit: 'usd', used: 1, limit: 10, remaining: 9 })] },
            });
            expect(JSON.stringify([refreshed, usageWrites, observations]).includes(sentinel)).toBe(false);
        }
        if (requireAccountConfiguration) {
            const configuration = await persistence.readConfiguration(reopened.ref);
            if (!configuration) throw new Error('Staged account configuration was not committed');
            expect(await persistence.content.open('configuration', await persistence.content.resolveAccountMode(),
                configuration.configurationContent)).toMatchObject({ values: { teamId: 'team_fixture', projectId: 'prj_fixture' }, secretRefs: {} });
            if (!isVercel) {
                const replacement = await createDefaultActionExecutor(acceptedUserConfirmation).execute('connectedServices.configuration.replace', {
                    target: { kind: 'account', account: reopened.ref }, expectedRevision: configuration.configurationRevision,
                    values: { teamId: 'team_edited', projectId: 'prj_fixture' }, secretValues: {},
                }, context);
                expect(replacement, JSON.stringify(replacement)).toMatchObject({ ok: true, result: { applied: true, revision: 'edited-configuration' } });
                const edited = await persistence.readConfiguration(reopened.ref);
                if (!edited) throw new Error('Edited Account configuration disappeared');
                expect(await persistence.content.open('configuration', await persistence.content.resolveAccountMode(), edited.configurationContent))
                    .toMatchObject({ values: { teamId: 'team_edited', projectId: 'prj_fixture' }, secretRefs: {} });
                expect(promotions).toBe(1);
                expect(directCredentialWrites).toBe(0);
            }
        }
        if (remove) {
            expect(reopened.content.t).toBe('encrypted');
            expect([...resources.values()].map(row => row.entry)).toMatchObject([
                { source: 'shared_resource', relationship: 'owner', encryptionMode: 'e2ee', revision: 1 },
            ]);
            const removed = await createDefaultActionExecutor(acceptedUserConfirmation).execute('connectedServices.accounts.revoke', {
                account: reopened.ref, expectedCredentialRevision: reopened.credentialRevision, cleanupGroupReferences: false,
            }, context);
            expect(removed).toMatchObject({ ok: true, result: { status: 'revoked' } });
            expect(saved.current).toBeNull();
            expect(resources.size).toBe(remove === 'unused' ? 0 : 1);
            if (remove === 'unreadable-presets') {
                expect(removed).toMatchObject({ result: { savedSecretCleanup: 'incomplete',
                    savedSecretCleanupReason: 'unreadable_references' } });
            }
        }
    } finally { fresh.dispose(); }
}

it.each(['plain', 'e2ee'] as const)('saves, reopens, uses and replaces a typed Broker credential (%s)',
    async mode => runPublicManualJourney(mode, false, 'example', false, undefined,
        { typedBroker: true, cloud: { url: 'https://api.happier.dev', pinned: true } }));

it.each(manualProviders)('connects %s through its packaged validator with no Machine', async provider =>
    runPublicManualJourney('plain', false, provider));

it.each(cloudAuthenticationHomes)('connects an encrypted OpenAI API key on $url (Broker pinned: $pinned)',
    async cloud => runPublicManualJourney('e2ee', false, 'OpenAI', false, undefined, { cloud }));

it('returns the typed native or Machine requirement for Anthropic on web before staging a key', async () =>
    runPublicManualJourney('plain', false, 'Anthropic', false, undefined, { browserAnthropic: true }));

it.each(['plain', 'e2ee'] as const)('activates the public author example and promotes its manual secret through fresh no-Machine Actions (%s)',
    async mode => runPublicManualJourney(mode));

it.each(['plain', 'e2ee'] as const)('stages and edits generic account configuration through fresh no-Machine Actions (%s)',
    async mode => runPublicManualJourney(mode, true));

it('connects actual Vercel Account authentication through pending and staged configuration without a Machine',
    async () => runPublicManualJourney('plain', true, 'vercel'));

it.each(['plain', 'e2ee'] as const)('discovers and stages an actual Vercel team in the Account host without a Machine (%s)',
    async mode => runPublicManualJourney(mode, false, 'vercel', true));

it.each(['unused', 'unreadable-presets'] as const)('removes the Vercel pasted-token connection with E2EE Saved Secret cleanup (%s)',
    async remove => runPublicManualJourney('e2ee', false, 'vercel', true, remove));

it.each(['plain', 'e2ee'] as const)('opens actual Claude setup-token input and refuses an empty dummy without a Machine (%s)',
    async mode => runPublicManualJourney(mode, false, 'claude'));

it.each(['plain', 'e2ee'] as const)('refuses actual Claude browser OAuth without a Machine before creating an attempt (%s)',
    async mode => runPublicManualJourney(mode, false, 'claude-oauth'));

it.each([
    { mode: 'plain', surface: 'ui', askEachPoll: false, cloud: null },
    { mode: 'e2ee', surface: 'ui', askEachPoll: false, cloud: null },
    { mode: 'e2ee', surface: 'agent', askEachPoll: false, cloud: null },
    { mode: 'plain', surface: 'agent', askEachPoll: true, cloud: null },
    ...cloudAuthenticationHomes.map(cloud => ({ mode: 'e2ee' as const, surface: 'ui' as const, askEachPoll: false, cloud })),
] as const)(
    'restores the device Account registration and refreshes quota with its stored credential ($mode, $surface, Ask chosen for each check: $askEachPoll, Cloud: $cloud)', async ({ mode, surface, askEachPoll, cloud }) => {
    const service = inventories.device;
    const { DEVICE_AUTHENTICATION_VENDOR_ORIGIN } = await import('@/dev/testkit/fixtures/connectedAccountDeviceAuthentication');
    const { QualifiedConnectedAccountCredentialMutationV4Schema, QualifiedConnectedAccountCredentialSnapshotV4Schema,
        QualifiedConnectedAccountCredentialMutationSuccessV4Schema } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { replacePluginAccountAvailabilityProjection, readPluginAccountAvailability } = await import('@/sync/domains/plugins/availability/projection');
    const { createPluginUiCommonJsLoaderBackend } = await import('@/components/plugins/reactNative/commonJsLoaderBackend');
    const { getInstalledPluginUiClientExecutableComposition } = await import('@/components/plugins/reactNative/clientExecutableContributions');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { createUiConnectedAccountCredentialPersistence } = await import('./connectedAccountCredentialPersistence');
    const { approveAgentRequestAsInbox, wasAsked } = await import('@/dev/testkit/harness/approvalInbox');
    const accountId = `generic-device-${mode}`;
    const recoverySecret = new Uint8Array(32).fill(41);
    const credentials = { token: createAccountTokenForTests(accountId),
        ...(mode === 'e2ee' ? { secret: encodeBase64(recoverySecret, 'base64url') } : {}) };
    const url = cloud?.url ?? `https://generic-device-${mode}.test`;
    const homeId = `srv_generic_device_${mode}`;
    if (cloud) await installCloudAuthenticationPin(homeId, cloud);
    const serverId = await homes.addHome({ name: 'Generic device', serverUrl: url, serverIdentityId: homeId,
        accountId, credentials, accountEncryptionMode: mode });
    const { createSealingLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
    homes.answer(serverId, '/v1/account/encryption/currentness', {
        body: mode === 'e2ee'
            ? await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId, homeId, secret: recoverySecret })
            : createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
    });
    const deviceSentinel = 'private-device-authorization-fixture-code';
    const credentialSentinel = 'private-device-credential-fixture-token';
    const transactions = new Map<string, TransactionRecord>();
    const saved: { current: ReturnType<typeof QualifiedConnectedAccountCredentialSnapshotV4Schema.parse> | null } = { current: null };
    const { QualifiedProviderAccountUsageWriteV4Schema } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4');
    const usageWrites: ReturnType<typeof QualifiedProviderAccountUsageWriteV4Schema.parse>[] = [];
    let loseUsageAnswer = false;
    let vendorBegins = 0;
    let vendorPolls = 0;
    let credentialWrites = 0;
    const machinePaths: string[] = [];
    let machineRpcs = 0;
    let markMachineBootstrapRead!: () => void;
    const machineBootstrapRead = new Promise<void>(resolve => { markMachineBootstrapRead = resolve; });
    const addressedReads: { path: string; vendorPolls: number }[] = [];
    const transactionTransitions: { method: string; vendorPolls: number }[] = [];
    const observations: unknown[][] = [];
    for (const method of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation((...values) => { observations.push(values); });
    connection = await restoreServerAccountForTest({ serverUrl: url, accountId, credentials,
        additionalRequestOrigins: [DEVICE_AUTHENTICATION_VENDOR_ORIGIN],
        configureSocket: socket => {
            configureConnectedServerSocketBoundary(socket);
            vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event: string) => {
                if (event.includes('rpc')) { machineRpcs += 1; throw new Error('Account authentication must not invoke Machine RPC'); }
                return { ok: true };
            });
        },
        request: async (input, init) => {
            const request = new URL(String(input));
            const method = init?.method ?? 'GET';
            if (request.origin === DEVICE_AUTHENTICATION_VENDOR_ORIGIN) {
                if (request.pathname === '/device') {
                    vendorBegins += 1;
                    return Response.json({ device_code: deviceSentinel, user_code: 'DEVICE-EXAMPLE',
                        verification_uri: `${DEVICE_AUTHENTICATION_VENDOR_ORIGIN}/verify`, expires_in: 600, interval: 1 });
                }
                if (request.pathname === '/token') {
                    const body = await new Response(init?.body).json() as { device_code?: unknown };
                    expect(body.device_code === deviceSentinel).toBe(true);
                    vendorPolls += 1;
                    return Response.json(vendorPolls < 3 ? { status: 'pending', retry_after_ms: 1_000 }
                        : { status: 'connected', access_token: credentialSentinel });
                }
                if (request.pathname === '/quota') {
                    expect(new Headers(init?.headers).get('authorization') === `Bearer ${credentialSentinel}`).toBe(true);
                    return Response.json({ used: 7 });
                }
                if (request.pathname === '/recovery-credits') {
                    expect(new Headers(init?.headers).get('authorization') === `Bearer ${credentialSentinel}`).toBe(true);
                    return Response.json({ available_count: 1, id: 'fixture-reset-credit' });
                }
                throw new Error('Unexpected synthetic vendor route');
            }
            if (request.pathname.startsWith('/v1/machines')) {
                machinePaths.push(request.pathname);
                const response = Response.json([]);
                if (request.pathname === '/v1/machines') markMachineBootstrapRead();
                return response;
            }
            if (method === 'GET' && request.pathname.startsWith('/v2/connect/connected-account-attempt-transactions/')) {
                addressedReads.push({ path: request.pathname, vendorPolls });
            }
            if (method !== 'GET' && request.pathname.startsWith('/v2/connect/connected-account-attempt-transactions/')) {
                transactionTransitions.push({ method, vendorPolls });
            }
            const transaction = await answerAttemptTransaction(request, init, transactions);
            if (transaction) return transaction;
            if (request.pathname === '/v4/connect/qualified/credential') {
                if (method === 'GET') return saved.current ? Response.json(saved.current)
                    : Response.json({ error: 'connect_credential_not_found' }, { status: 404 });
                const mutation = QualifiedConnectedAccountCredentialMutationV4Schema.parse(await new Response(init?.body).json());
                credentialWrites += 1;
                saved.current = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: mutation.ref,
                    authenticationModeId: mutation.authenticationModeId, revisionSemantics: 'revisioned',
                    credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null,
                    content: mutation.content, metadata: mutation.metadata });
                return Response.json(QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse({ success: true,
                    credentialRevision: saved.current.credentialRevision, configurationRevision: null }));
            }
            if (method === 'POST' && request.pathname === '/v4/connect/qualified/provider-account-usage') {
                usageWrites.push(QualifiedProviderAccountUsageWriteV4Schema.parse(await new Response(init?.body).json()));
                if (loseUsageAnswer) throw new TypeError('network disconnected after recording usage');
                return Response.json({ success: true, source: { status: 'linked' } });
            }
            return homes.request(input, init);
        } });
    await machineBootstrapRead;
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Missing restored device Account lifetime');
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope,
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const reader = readPluginAccountAvailability(lifetime.scope);
    expect((await reader.ensureCurrentAccountExecution(service.pluginId)).kind).toBe('available');
    const projection = reader.readAccountUiProjection();
    if (!projection) throw new Error('Missing device Account projection');
    const executableInput = { actionProjection: { projection }, platform: 'web' as const,
        reader, accountLifetime: lifetime, loaderBackend: createPluginUiCommonJsLoaderBackend() };
    await reconcileProjectedPluginUiClientExecutables(executableInput);
    expect(packaged.reads).toBe(0);
    machinePaths.length = 0;
    machineRpcs = 0;
    const context = { surface, authority: surface === 'ui' ? 'present_user' as const : 'account_automation' as const,
        serverId, expectedAccountId: accountId,
        ...(surface === 'agent' ? { actionCaller: { kind: 'host' as const } } : {}) };
    let approvals = 0;
    let requests = 0;
    const executor = () => createDefaultActionExecutor(acceptedUserConfirmation);
    const execute = async (...[actionId, input]: Parameters<ReturnType<typeof createDefaultActionExecutor>['execute']>) => {
        if (surface !== 'agent') return await executor().execute(actionId, input, context);
        // The person approves only the steps that ask.
        const pollsBefore = vendorPolls;
        requests += 1;
        const requested = await executor().execute(actionId, input, { ...context, actionRequestId: `generic-device-agent-${requests}` });
        if (!wasAsked(requested)) return requested;
        approvals += 1;
        expect(vendorPolls).toBe(pollsBefore);
        return await approveAgentRequestAsInbox(serverId, requested);
    };
    if (surface === 'agent') {
        // Discovery is allowed by this Account; authentication keeps its declared Ask policy.
        await homes.setActionPolicy(serverId, 'action.spec.get', 'agent', 'allowed');
        if (askEachPoll) await homes.setActionPolicy(serverId, 'connectedServices.authentication.pollDevice', 'agent', 'ask');
        const { PUBLIC_ACTION_OUTPUT_SCHEMAS } = await import('@happier-dev/protocol/actions/actionSpecs');
        for (const id of ['connectedServices.authentication.beginConnect', 'connectedServices.authentication.pollDevice']) {
            const discovery = await executor().execute('action.spec.get', { id }, context);
            expect(discovery).toMatchObject({ ok: true });
            if (!discovery.ok) throw new Error('Device authentication Action was not discoverable');
            expect(PUBLIC_ACTION_OUTPUT_SCHEMAS['action.spec.get'].parse(discovery.result).actionSpec).not.toBeNull();
        }
    }
    const begin = await execute('connectedServices.authentication.beginConnect', { service, modeId: 'device' });
    expect(begin.ok, JSON.stringify(begin)).toBe(true);
    expect(begin).toMatchObject({ ok: true, result: { status: 'awaitingDeviceAuthorization' } });
    if (!begin.ok || !begin.result || typeof begin.result !== 'object' || !('attemptId' in begin.result)
        || typeof begin.result.attemptId !== 'string') throw new Error('Missing begun device attempt');
    const attemptId = begin.result.attemptId;
    expect(vendorBegins).toBe(1);
    expect(approvals).toBe(surface === 'agent' ? 1 : 0);
    expect(packaged.reads).toBe(1);
    expect(transactions.size).toBe(1);
    expect(transactions.get(attemptId)).toMatchObject({ kind: 'device' });
    expect(transactions.get(attemptId)?.content.t).toBe(mode === 'plain' ? 'plain' : 'encrypted');
    if (mode === 'e2ee') expect(JSON.stringify(transactions.get(attemptId))).not.toContain(deviceSentinel);
    const pending = await executor().execute('connectedServices.authentication.pending.list', { service }, context);
    expect(pending, JSON.stringify(pending)).toMatchObject({ ok: true, result: { status: 'pendingAttempts',
        attempts: [expect.objectContaining({ attemptId, kind: 'device', modeId: 'device' })] } });
    expect(approvals).toBe(surface === 'agent' ? 1 : 0);
    await getInstalledPluginUiClientExecutableComposition().unload();
    expect(transactions.has(attemptId)).toBe(true);
    await reconcileProjectedPluginUiClientExecutables(executableInput);
    addressedReads.length = 0;
    vi.useFakeTimers({ toFake: ['Date'] });
    const outcomes: unknown[] = [];
    for (let index = 0; index < 3; index += 1) {
        vi.setSystemTime(Date.now() + 10_000);
        const readsBefore = addressedReads.length;
        const transitionsBefore = transactionTransitions.length;
        const pollsBefore = vendorPolls;
        const outcome = await execute('connectedServices.authentication.pollDevice', { attemptId });
        outcomes.push(outcome);
        expect(outcome, JSON.stringify({ outcome, persisted: transactions.has(attemptId),
            addressedReads: addressedReads.length - readsBefore, vendorPolls })).toMatchObject({ ok: true,
            result: { status: index < 2 ? 'pending' : 'connected' } });
        const reads = addressedReads.slice(readsBefore);
        const transitions = transactionTransitions.slice(transitionsBefore);
        // Routing supplies restoration's record before the provider callback.
        // Existing acknowledge/clear CAS reads happen after that callback.
        expect(reads.filter(read => read.vendorPolls === pollsBefore)).toHaveLength(1);
        expect(reads.filter(read => read.vendorPolls !== pollsBefore)
            .every(read => read.vendorPolls === pollsBefore + 1)).toBe(true);
        expect(transitions.every(transition => transition.vendorPolls === pollsBefore + 1)).toBe(true);
        expect(reads.filter(read => read.vendorPolls === pollsBefore + 1)).toHaveLength(transitions.length);
        if (index < 2) expect(transitions).toEqual([{ method: 'PATCH', vendorPolls: pollsBefore + 1 }]);
    }
    expect(addressedReads.length).toBeGreaterThan(0);
    expect(new Set(addressedReads.map(read => read.path))).toEqual(new Set([`/v2/connect/connected-account-attempt-transactions/${encodeURIComponent(attemptId)}`]));
    expect(vendorBegins).toBe(1);
    expect(vendorPolls).toBe(3);
    expect(credentialWrites).toBe(1);
    expect(machineRpcs).toBe(0);
    // From start to connected an agent asks once; a chosen Ask on a step is asked on each of them.
    expect(approvals).toBe(surface === 'agent' ? 1 + (askEachPoll ? 3 : 0) : 0);
    for (const sentinel of [deviceSentinel, credentialSentinel]) expect(JSON.stringify([begin, pending, outcomes, observations])).not.toContain(sentinel);
    expect(saved.current?.content.t).toBe(mode === 'plain' ? 'plain' : 'encrypted');
    if (mode === 'e2ee') for (const sentinel of [deviceSentinel, credentialSentinel]) {
        expect(JSON.stringify([saved.current, ...transactions.values()])).not.toContain(sentinel);
    }
    if (surface === 'agent') {
        // Another sign-in is another question; giving it up is none.
        const another = await execute('connectedServices.authentication.beginConnect', { service, modeId: 'device' });
        expect(another).toMatchObject({ ok: true, result: { status: 'awaitingDeviceAuthorization' } });
        expect(approvals).toBe(askEachPoll ? 5 : 2);
        const anotherId = (another as { result: { attemptId: string } }).result.attemptId;
        expect(anotherId).not.toBe(attemptId);
        expect(await execute('connectedServices.authentication.cancel', { attemptId: anotherId }))
            .toMatchObject({ ok: true, result: { status: 'cancelled' } });
        expect(approvals).toBe(askEachPoll ? 5 : 2);
    }
    const fresh = await captureLazyActionAccountContext(serverId);
    try {
        const persistence = createUiConnectedAccountCredentialPersistence(fresh);
        if (!saved.current) throw new Error('Device credential was not saved');
        const reopened = await persistence.readCredential(saved.current.ref);
        if (!reopened || reopened.authenticationModeId === null) throw new Error('Device credential could not be reopened');
        const { parseQualifiedConnectedAccountCredentialPlaintextV1 } = await import('@happier-dev/protocol/connect/legacyConnectedServiceCompatibility');
        const payload = parseQualifiedConnectedAccountCredentialPlaintextV1({ ref: reopened.ref,
            authenticationModeId: reopened.authenticationModeId,
            plaintext: await persistence.content.open('credential', await persistence.content.resolveAccountMode(), reopened.content), metadata: reopened.metadata });
        expect(payload.values.accessToken === credentialSentinel).toBe(true);
        expect(payload.values).not.toHaveProperty('deviceCode');

        const machineReadsBeforeQuota = machinePaths.length;
        const refreshed = await executor().execute('connectedServices.quota.refresh', { account: reopened.ref, scope: 'account' }, context);
        expect(refreshed).toMatchObject({ ok: true, result: { applied: true } });
        expect(usageWrites).toHaveLength(1);
        const [write] = usageWrites;
        expect(write).toMatchObject({ source: { ref: reopened.ref, bindingKind: 'account' },
            expectedCredentialRevision: reopened.credentialRevision, expectedConfigurationRevision: reopened.configurationRevision });
        expect(JSON.stringify(write)).not.toContain(credentialSentinel);
        if (mode === 'plain') {
            expect(write).toMatchObject({ payloadMode: 'plain_json_v1', snapshot: {
                meters: [expect.objectContaining({ meterId: 'monthly', used: 7 })],
                recoveryCredits: { availableCount: 1, credits: [expect.objectContaining({ id: 'fixture-reset-credit', status: 'available' })] },
            } });
        } else {
            expect(write).toMatchObject({ payloadMode: 'sealed_account_scoped_v1' });
        }
        if (mode === 'plain' && surface === 'ui') {
            const { publishQualifiedAccountQuotaObservation } = await import('@/sync/api/account/apiProviderAccountUsage');
            const { getStorage } = await import('@/sync/domains/state/storage');
            const previousEndpointStatus = getStorage().getState().endpointStatus;
            const onTransportIssued = vi.fn();
            try {
                await expect(publishQualifiedAccountQuotaObservation({ ...fresh, request: (path, init, options) => {
                    getStorage().setState({ endpointStatus: 'offline' });
                    return fresh.request(path, init, options);
                } }, write, { onTransportIssued })).rejects.toMatchObject({ code: 'endpoint_offline', message: 'server_unreachable' });
                expect(onTransportIssued).not.toHaveBeenCalled();
                expect(usageWrites).toHaveLength(1);
            } finally { getStorage().setState({ endpointStatus: previousEndpointStatus }); }
            loseUsageAnswer = true;
            const lost = await executor().execute('connectedServices.quota.refresh', { account: reopened.ref, scope: 'account' }, context);
            expect(lost).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
            expect(usageWrites).toHaveLength(2);
        }
        expect(machinePaths.slice(machineReadsBeforeQuota)).toEqual([]);
        expect(machineRpcs).toBe(0);
    } finally { fresh.dispose(); }
});
