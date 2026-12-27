import { afterEach, expect, it, vi } from 'vitest';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createMachineFixture, createMachineMetadataFixture, createPlainMachineReadHttpResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { resolveConnectedServiceSettingsErrorMessage } from '@/components/settings/connectedServices/connectedServiceSettingsErrors';
import { t } from '@/text';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { buildConnectedAccountListDescriptionCommand, CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD, CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';

const packaged = vi.hoisted(() => ({ artifacts: [] as unknown[], declarations: [] as unknown[],
    files: new Map<number, Uint8Array>(), reads: 0, missingFiles: false }));
// Native HTTP resolution must load the real Expo platform branch. No HTTP
// request is expected while an authorization-code attempt only builds its URL.
vi.mock('expo/fetch', () => ({ fetch: () => { throw new Error('Unexpected native HTTP request'); } }));
vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
// Packaged bytes and native asset IO are external boundaries; compilation,
// admission, registration, Actions, persistence and RPC routing stay real.
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => ({
    get BUNDLED_PLUGIN_UI_APP_ARTIFACTS() { return packaged.artifacts; },
    get BUNDLED_PLUGIN_UI_APP_DECLARATIONS() { return packaged.declarations; },
    BUNDLED_PLUGIN_BRAND_MARKS: [], BUNDLED_PLUGIN_PACKAGED_RESOURCES: [],
}));
vi.mock('expo-asset', () => ({ Asset: { fromModule: (asset: number) => ({ localUri: `file:///placement/${asset}`, downloadAsync: async () => {} }) } }));
vi.mock('expo-file-system', () => ({ File: class {
    exists = true;
    constructor(private readonly uri: string) {}
    async bytes() {
        packaged.reads += 1;
        const bytes = packaged.files.get(Number(this.uri.split('/').at(-1)));
        if (!bytes || packaged.missingFiles) throw new Error('Missing authentication artifact');
        return bytes;
    }
} }));
vi.mock('expo-crypto', async original => ({ ...await original<typeof import('expo-crypto')>(),
    randomUUID: (await import('node:crypto')).randomUUID }));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const [{ prepareAuthenticationInventory, answerAttemptTransaction }, { PLUGIN_MANIFEST },
    { createDefaultActionExecutor }, { captureLazyActionAccountContext },
    { createUiConnectedAccountAuthenticationHost }] = await Promise.all([
    import('@/dev/testkit/fixtures/connectedAccountAuthentication'),
    import('../../../../../../packages/plugins/claude/src/manifest'),
    import('@/sync/ops/actions/defaultActionExecutor'),
    import('@/sync/ops/actions/actionAccountContext'),
    import('./connectedAccountAuthenticationHost'),
]);
const descriptor = PLUGIN_MANIFEST.contributes.connectedAccountDescriptors?.find(value => value.id === 'claude-subscription');
const target = descriptor?.authentication.account;
if (!descriptor || !target) throw new Error('Actual Claude Account artifact is missing');
await prepareAuthenticationInventory(packaged, { manifest: PLUGIN_MANIFEST, target,
    projectPath: 'packages/plugins/claude', entryPath: 'packages/plugins/claude/src/connectedAccounts/account.ts',
    packageName: '@happier-dev/plugins-claude' });
const service = { pluginId: PLUGIN_MANIFEST.id, localId: descriptor.id };
const { PLUGIN_MANIFEST: cursorManifest } = await import('../../../../../../packages/plugins/cursor/src/manifest');
const cursorDescriptor = cursorManifest.contributes.connectedAccountDescriptors?.[0];
if (!cursorDescriptor?.authentication.account) throw new Error('Actual Cursor Account artifact is missing');
await prepareAuthenticationInventory(packaged, { manifest: cursorManifest, target: cursorDescriptor.authentication.account,
    projectPath: 'packages/plugins/cursor', entryPath: 'packages/plugins/cursor/src/connectedAccounts/account.ts',
    packageName: '@happier-dev/plugins-cursor' });
const cursorService = { pluginId: cursorManifest.id, localId: cursorDescriptor.id };
const manualProviders = [
    { name: 'Agent37', directory: 'machine-agent37', load: () => import('../../../../../../packages/plugins/machine-agent37/src/manifest') },
    { name: 'Maritime', directory: 'machine-maritime', load: () => import('../../../../../../packages/plugins/machine-maritime/src/manifest') },
    { name: 'Freestyle', directory: 'machine-freestyle', load: () => import('../../../../../../packages/plugins/machine-freestyle/src/manifest') },
    { name: 'Railway', directory: 'machine-railway', load: () => import('../../../../../../packages/plugins/machine-railway/src/manifest') },
    { name: 'Superserve', directory: 'machine-superserve', load: () => import('../../../../../../packages/plugins/machine-superserve/src/manifest') },
    { name: 'Supabase', directory: 'deployment-supabase', load: () => import('../../../../../../packages/plugins/deployment-supabase/src/manifest') },
    { name: 'PostHog', browserStatus: 'configurationRequired', directory: 'posthog', modeId: 'personal-api-key', load: () => import('../../../../../../packages/plugins/posthog/src/manifest') },
    { name: 'Devin', directory: 'devin', modeId: 'personal-access-token', entry: 'connectedAccounts/account', load: () => import('../../../../../../packages/plugins/devin/src/manifest') },
    // Sentry rejects a browser Origin with HTTP 400, so its identity confirmation never runs in the browser.
    { name: 'Sentry Cloud', directory: 'sentry', modeId: 'auth-token', load: () => import('../../../../../../packages/plugins/sentry/src/manifest') },
    { name: 'Sentry self-hosted', directory: 'sentry', modeId: 'self-hosted-auth-token', load: () => import('../../../../../../packages/plugins/sentry/src/manifest') },
] as const;
// Packaged app inventory is immutable after its first load. Prepare every real
// provider before an Account activates it, rather than appending between cases.
const manualInventories: Readonly<{ name: string; browserStatus?: 'awaitingManual' | 'configurationRequired'; modeId: string; service: typeof service }>[] = [];
for (const provider of manualProviders) {
    const manifest = (await provider.load()).PLUGIN_MANIFEST;
    const modeId = 'modeId' in provider ? provider.modeId : 'token';
    const declared = manifest.contributes.connectedAccountDescriptors?.find(value => value.authentication.account
        && value.authentication.modes.some(mode => mode.id === modeId));
    const target = declared?.authentication.account;
    if (!declared || !target) throw new Error('Missing actual manual Account authentication artifact');
    // The same package may contribute several modes; its inventory is prepared once.
    if (!manualInventories.some(prepared => prepared.service.pluginId === manifest.id)) {
        await prepareAuthenticationInventory(packaged, { manifest, target,
            projectPath: `packages/plugins/${provider.directory}`,
            entryPath: `packages/plugins/${provider.directory}/src/${'entry' in provider ? provider.entry : ['deployment-supabase', 'posthog', 'sentry'].includes(provider.directory) ? 'accountRuntime' : 'account'}.ts`,
            packageName: `@happier-dev/plugins-${provider.directory}` });
    }
    manualInventories.push({ name: provider.name, ...('browserStatus' in provider ? { browserStatus: provider.browserStatus } : {}), modeId,
        service: { pluginId: manifest.id, localId: declared.id } });
}
const { PLUGIN_MANIFEST: vercelManifest } = await import('../../../../../../packages/plugins/machine-vercel/src/manifest');
const vercelDescriptor = vercelManifest.contributes.connectedAccountDescriptors?.find(value => value.authentication.account);
const vercelTarget = vercelDescriptor?.authentication.account;
if (!vercelDescriptor || !vercelTarget) throw new Error('Actual Vercel Account artifact is missing');
await prepareAuthenticationInventory(packaged, { manifest: vercelManifest, target: vercelTarget,
    projectPath: 'packages/plugins/machine-vercel', entryPath: 'packages/plugins/machine-vercel/src/account.ts',
    packageName: '@happier-dev/plugins-machine-vercel',
    additionalArtifacts: [{ target: { artifactId: 'account-runtime', exportName: 'activateAccount' },
        entryPath: 'packages/plugins/machine-vercel/src/manifest.ts' }] });
const vercelService = { pluginId: vercelManifest.id, localId: vercelDescriptor.id };

const { PLUGIN_MANIFEST: neonManifest } = await import('../../../../../../packages/plugins/deployment-neon/src/manifest');
const neonDescriptor = neonManifest.contributes.connectedAccountDescriptors?.find(value => value.id === 'neon');
if (!neonDescriptor?.authentication.account) throw new Error('Actual Neon Account artifact is missing');
await prepareAuthenticationInventory(packaged, { manifest: neonManifest, target: neonDescriptor.authentication.account,
    projectPath: 'packages/plugins/deployment-neon', entryPath: 'packages/plugins/deployment-neon/src/accountRuntime.ts',
    packageName: '@happier-dev/plugins-deployment-neon' });
const neonService = { pluginId: neonManifest.id, localId: neonDescriptor.id };


const { Platform } = await import('react-native');
const platformDescriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

afterEach(async () => {
    const { getInstalledPluginUiClientExecutableComposition } = await import('@/components/plugins/reactNative/clientExecutableContributions');
    await getInstalledPluginUiClientExecutableComposition().unload();
    const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
    const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
    serverScopedRpcSocketPool.resetForTests();
    resetScopedMachineTransportCacheForTests();
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
    vi.restoreAllMocks();
    packaged.reads = 0;
    packaged.missingFiles = false;
    Object.defineProperty(Platform, 'OS', platformDescriptor);
});

async function restorePlacementAccount(input: Readonly<{
    service?: typeof service; modeId?: string; kind?: 'manual';
    machineId?: string; supportsAuthentication?: boolean; guestRole?: 'use' | 'manage'; restricted?: boolean;
    deferAvailability?: boolean;
    credentialValues?: Readonly<Record<string, string>>;
    cursorIdentityOrigin?: string;
}> = {}) {
    const selectedService = input.service ?? service;
    const modeId = input.modeId ?? 'oauth';
    const accountId = 'claude-placement';
    const credentials = { token: createAccountTokenForTests(accountId) };
    const url = 'https://claude-placement.test';
    const serverId = await homes.addHome({ name: 'Claude placement', serverUrl: url, accountId, credentials, accountEncryptionMode: 'plain' });
    const { QualifiedConnectedAccountCredentialSnapshotV4Schema } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4');
    const account = { service: selectedService, accountId: 'subscription' };
    const credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: account, authenticationModeId: modeId,
        revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null,
        content: { t: 'plain', v: { v: 1, values: input.credentialValues ?? {} } }, metadata: {} });
    const transactions: Parameters<typeof answerAttemptTransaction>[2] = new Map();
    const outgoing: SocketRpcRequestPayload[] = [];
    let continuationUnavailable = false;
    const bootstrap = createDeferred<void>();
    let vendorRequests = 0;
    let machineReads = 0;
    // A Machine without the operation is one whose version is known to be too old, not one that is reconnecting.
    const publishedMachine = input.machineId ? { ...createPlainMachineRowFixture({ id: input.machineId, accountId,
        ...(input.supportsAuthentication ? {} : { machine: createMachineFixture({ id: input.machineId, activeAt: Date.now(),
            metadata: createMachineMetadataFixture({ happyCliVersion: '0.2.29' }) }) }) }),
        ...(input.supportsAuthentication ? { operationProtocolCapabilities: { connectedAccountAuthentication: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1 } : {}),
        ...(input.restricted ? { accessClass: 'restricted' as const } : {}) } : null;
    if (publishedMachine && input.guestRole) {
        publishedMachine.access = { custodian: { accountId: 'machine-custodian', displayName: 'Machine custodian' },
            role: input.guestRole, resourceMode: 'plain', accessState: 'ready' };
    }
    connection = await restoreServerAccountForTest({ serverUrl: url, accountId, credentials,
        ...(input.cursorIdentityOrigin ? { additionalRequestOrigins: [input.cursorIdentityOrigin] } : {}),
        configureSocket: socket => {
            configureConnectedServerSocketBoundary(socket);
            vi.spyOn(socket, 'timeout').mockReturnValue(socket);
            vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event: string, payload: SocketRpcRequestPayload) => {
                if (event.includes('rpc')) {
                    outgoing.push(payload);
                    if (payload.method.endsWith(CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD)) {
                        const { ConnectedAccountControlCommandRequestSchema, ConnectedAccountDaemonControlResponseSchema } = await import('@happier-dev/protocol/connect/connectedAccountDaemonRpcV1');
                        const { command } = ConnectedAccountControlCommandRequestSchema.parse(payload.params);
                        if (command.operation === 'testConnection') return { ok: true, result: ConnectedAccountDaemonControlResponseSchema.parse({
                            status: 'connectionTested', result: { status: 'ok' },
                        }) };
                        if (selectedService === vercelService) return { ok: true, result: ConnectedAccountDaemonControlResponseSchema.parse({
                            status: 'described', service: vercelService, descriptor: vercelDescriptor, accounts: [],
                            occurrenceId: 'vercel-fixture-occurrence',
                            sourceCustody: { kind: 'managed', immutableGenerationId: 'vercel-fixture-generation', installSource: 'archive' },
                        }) };
                        const captured = await captureLazyActionAccountContext(serverId);
                        try {
                            const declared = (await import('@/sync/domains/connectedServices/accountDeclarations'))
                                .readUiAccountConnectedServiceDeclarations(captured.accountLifetime)
                                .find(value => value.service.pluginId === selectedService.pluginId && value.service.localId === selectedService.localId);
                            if (!declared) throw new Error('Missing fixture service declaration');
                            return { ok: true, result: ConnectedAccountDaemonControlResponseSchema.parse({ status: 'described',
                                service: selectedService, descriptor: declared.descriptor, accounts: [], occurrenceId: declared.occurrenceId,
                                sourceCustody: declared.sourceCustody }) };
                        } finally { captured.dispose(); }
                    }
                    const { ConnectedAccountAuthenticationCommandRequestSchema, ConnectedAccountAttemptResponseSchema } =
                        await import('@happier-dev/protocol/connect/connectedAccountDaemonRpcV1');
                    const request = ConnectedAccountAuthenticationCommandRequestSchema.parse(payload.params);
                    if (request.command.operation === 'read' && continuationUnavailable) return { ok: true,
                        result: ConnectedAccountAttemptResponseSchema.parse({ status: 'unavailable',
                            code: 'target_unavailable', attemptId: 'machine-attempt' }) };
                    if (request.command.operation === 'beginConnect' || request.command.operation === 'beginReconnect') {
                        const { createNativeAttemptAddressBoundary } = await import('@/dev/testkit/fixtures/connectedAccountAuthentication');
                        const captured = await captureLazyActionAccountContext(serverId);
                        try {
                            const address = await createNativeAttemptAddressBoundary(captured, request.machineId);
                            await address.acknowledge({ attemptId: 'machine-attempt', kind: input.kind ?? 'oauth',
                                phase: input.kind === 'manual' ? 'awaitingManual' : 'awaitingOAuth',
                                createdAtMs: Date.now(), intent: request.command.operation === 'beginConnect' ? 'connect' : 'reconnect',
                                service: selectedService, modeId });
                        } finally { captured.dispose(); }
                    }
                    if (input.kind === 'manual') return { ok: true, result: ConnectedAccountAttemptResponseSchema.parse({
                        status: 'awaitingManual', attemptId: 'machine-attempt' }) };
                    return { ok: true, result: ConnectedAccountAttemptResponseSchema.parse({ status: 'awaitingOAuth',
                        attemptId: 'machine-attempt', authorizationUrl: 'https://authorization.fixture.test/authorize',
                        callbackUrl: 'https://callback.fixture.test/return' }) };
                }
                return { ok: true };
            });
        },
        request: async (input, init) => {
            const request = new URL(String(input));
            if (request.origin !== url) {
                vendorRequests += 1;
                return new Response('{}', { status: 503 });
            }
            if (request.pathname === '/v1/machines') { bootstrap.resolve(); return Response.json(publishedMachine ? [publishedMachine] : []); }
            const machine = createPlainMachineReadHttpResponseFixture(request.pathname, init, accountId);
            if (machine) { machineReads += 1; return machine; }
            const transaction = await answerAttemptTransaction(request, init, transactions);
            if (transaction) return transaction;
            if (request.pathname === '/v4/connect/qualified/credential') return Response.json(credential);
            if (request.pathname === '/v4/connect/qualified/accounts') return Response.json({ service: selectedService, accounts: [] });
            return homes.request(input, init);
        },
    });
    await bootstrap.promise;
    if (input.machineId) {
        const { storage } = await import('@/sync/domains/state/storage');
        await vi.waitFor(() => expect(storage.getState().machines[input.machineId!]).toBeDefined());
    }
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { replacePluginAccountAvailabilityProjection, readPluginAccountAvailability } = await import('@/sync/domains/plugins/availability/projection');
    const { reconcileProjectedPluginUiClientExecutables } = await import('@/components/plugins/reactNative/clientExecutableActivation');
    const { createPluginUiCommonJsLoaderBackend } = await import('@/components/plugins/reactNative/commonJsLoaderBackend');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Missing restored Account');
    const publishAvailability = async () => {
        replacePluginAccountAvailabilityProjection({ scope: lifetime.scope,
            snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
        const reader = readPluginAccountAvailability(lifetime.scope);
        const projection = reader.readAccountUiProjection();
        if (!projection) throw new Error('Missing Account projection');
        const { resolvePluginUiClientExecutablePlatform } = await import('@/sync/domains/plugins/ui/projection');
        await reconcileProjectedPluginUiClientExecutables({ actionProjection: { projection }, platform: resolvePluginUiClientExecutablePlatform(),
            reader, accountLifetime: lifetime, loaderBackend: createPluginUiCommonJsLoaderBackend() });
    };
    if (!input.deferAvailability) await publishAvailability();
    return { serverId, accountId, account, transactions, outgoing, vendorRequests: () => vendorRequests, machineReads: () => machineReads,
        publishAvailability,
        makeContinuationUnavailable() { continuationUnavailable = true; },
        context: { surface: 'ui' as const, authority: 'present_user' as const, serverId, expectedAccountId: accountId } };
}

it.each(['web', 'ios'] as const)('uses the Neon provider fallback only on the browser host (%s)', async platform => {
    Object.defineProperty(Platform, 'OS', { ...platformDescriptor, value: platform });
    const fixture = await restorePlacementAccount({ service: neonService, modeId: 'token', kind: 'manual' });
    const captured = await captureLazyActionAccountContext(fixture.serverId);
    try {
        const host = createUiConnectedAccountAuthenticationHost(captured);
        const modes = await host.readAccountAuthenticationModes(neonService);
        if (platform === 'web') {
            expect(modes).toMatchObject({ status: 'available', modeIds: [], browserRequiredModeIds: ['token'] });
            expect(await host.authenticationCommand(undefined, { operation: 'beginConnect', service: neonService, modeId: 'token' }))
                .toEqual({ status: 'unavailable', code: 'connected_account_browser_sign_in_machine_unavailable' });
        } else {
            expect(modes).toMatchObject({ status: 'available', modeIds: ['token'] });
            expect(modes).not.toHaveProperty('browserRequiredModeIds');
        }
        expect(fixture.transactions.size).toBe(0);
        expect(fixture.vendorRequests()).toBe(0);
    } finally { captured.dispose(); }
});

it('classifies actual Claude browser OAuth before starting an attempt', async () => {
    const fixture = await restorePlacementAccount();
    const account = await captureLazyActionAccountContext(fixture.serverId);
    try {
        expect(await createUiConnectedAccountAuthenticationHost(account).readAccountAuthenticationModes(service)).toMatchObject({
            status: 'available', modeIds: ['setup-token'], machineRequiredModeIds: ['oauth', 'native-import'],
        });
        expect(fixture.transactions.size).toBe(0);
        expect(fixture.vendorRequests()).toBe(0);
    } finally { account.dispose(); }
});

it('keeps actual Claude portable OAuth local on a native HTTP host without a Machine', async () => {
    // RuntimeFetch is loaded with the Home harness. Change its existing OS
    // adapter object so the native path cannot be hidden by a later module mock.
    Object.defineProperty(Platform, 'OS', { ...platformDescriptor, value: 'ios' });
    expect(await (await import('@/utils/system/runtimeFetch')).readRuntimeFetchHost('https://native.fixture.test')).toBe('native');
    const fixture = await restorePlacementAccount();
    const captured = await captureLazyActionAccountContext(fixture.serverId);
    try {
        const host = createUiConnectedAccountAuthenticationHost(captured);
        expect(await host.readAccountAuthenticationModes(service)).toMatchObject({ status: 'available', modeIds: ['setup-token', 'oauth'] });
        const result = await createDefaultActionExecutor().execute('connectedServices.authentication.beginConnect', { service, modeId: 'oauth' }, fixture.context);
        const response = result.ok && result.result && typeof result.result === 'object' ? result.result : {};
        expect({ ok: result.ok, status: 'status' in response ? response.status : undefined }).toEqual({ ok: true, status: 'awaitingOAuth' });
        expect([...fixture.transactions.values()].map(value => ({ machineId: value.scope.machineId, modeId: value.scope.modeId })))
            .toEqual([{ machineId: undefined, modeId: 'oauth' }]);
        expect(fixture.outgoing.length).toBe(0);
        expect(fixture.machineReads()).toBe(0);
        expect(fixture.vendorRequests()).toBe(0);
    } finally { captured.dispose(); }
});

it('keeps browser-allowed Claude setup-token local without reading a Machine projection', async () => {
    const fixture = await restorePlacementAccount();
    const captured = await captureLazyActionAccountContext(fixture.serverId);
    try {
        const result = await createUiConnectedAccountAuthenticationHost(captured).authenticationCommand('unrelated-machine', {
            operation: 'beginConnect', service, modeId: 'setup-token',
        });
        expect(result.status).toBe('awaitingManual');
        expect(fixture.outgoing).toEqual([]);
        expect(fixture.machineReads()).toBe(0);
        expect([...fixture.transactions.values()].map(value => value.scope.machineId)).toEqual([undefined]);
    } finally { captured.dispose(); }
});

it('preserves the native Account readiness cause for Vercel paste-token after a successful Machine describe', async () => {
    Object.defineProperty(Platform, 'OS', { ...platformDescriptor, value: 'ios' });
    const machineId = 'vercel-fixture';
    const fixture = await restorePlacementAccount({ service: vercelService, modeId: 'token', kind: 'manual',
        machineId, supportsAuthentication: true, deferAvailability: true });
    const captured = await captureLazyActionAccountContext(fixture.serverId);
    try {
        const host = createUiConnectedAccountAuthenticationHost(captured);
        const command = { operation: 'beginConnect', service: vercelService, modeId: 'token' } as const;
        expect(await host.describeService(vercelService)).toMatchObject({
            description: { status: 'unavailable', code: 'plugin_availability_unavailable' },
            accountAuthenticationModes: { status: 'unavailable', code: 'plugin_availability_unavailable' },
        });
        expect(await host.describeService(vercelService, machineId)).toMatchObject({
            description: { status: 'described', descriptor: { authentication: {
                modes: expect.arrayContaining([expect.objectContaining({ id: 'token' })]),
            } } },
            accountAuthenticationModes: { status: 'available', modeIds: ['oauth', 'token'] },
        });
        expect(await host.authenticationCommand(undefined, command))
            .toMatchObject({ status: 'unavailable', code: 'plugin_availability_unavailable' });
        expect(fixture.transactions.size).toBe(0);
        await fixture.publishAvailability();
        expect(await host.describeService(vercelService)).toMatchObject({
            description: { status: 'described' },
            accountAuthenticationModes: { status: 'available', modeIds: ['oauth', 'token'] },
        });
        expect(await host.authenticationCommand(undefined, command)).toMatchObject({ status: 'configurationRequired' });
        expect(fixture.outgoing.map(value => value.method)).toEqual([`${machineId}:${CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD}`]);
    } finally { captured.dispose(); }
});

it.each([
    ['Fly', () => import('../../../../../../packages/plugins/machine-fly/src/manifest')],
    ['Modal', () => import('../../../../../../packages/plugins/machine-modal/src/manifest')],
] as const)('reports a cold Account description readiness failure for %s with a Machine online', async (_, load) => {
    Object.defineProperty(Platform, 'OS', { ...platformDescriptor, value: 'ios' });
    const { PLUGIN_MANIFEST: manifest } = await load();
    const descriptor = manifest.contributes.connectedAccountDescriptors?.find(value => value.authentication.account);
    if (!descriptor) throw new Error('Missing provider Account authentication declaration');
    const service = { pluginId: manifest.id, localId: descriptor.id };
    const fixture = await restorePlacementAccount({ service, modeId: 'token', kind: 'manual',
        machineId: 'fresh-controller', supportsAuthentication: true, deferAvailability: true });
    const captured = await captureLazyActionAccountContext(fixture.serverId);
    try {
        expect(await createUiConnectedAccountAuthenticationHost(captured).describeService(service)).toMatchObject({
            description: { status: 'unavailable', code: 'plugin_availability_unavailable' },
        });
        expect(fixture.outgoing).toEqual([]);
    } finally { captured.dispose(); }
});

it.each(['beginConnect', 'beginReconnect'] as const)('refuses Claude %s without a Machine before creating an attempt', async operation => {
    const fixture = await restorePlacementAccount();
    const input = operation === 'beginConnect' ? { service, modeId: 'oauth' } : { account: fixture.account };
    const result = await createDefaultActionExecutor().execute(operation === 'beginConnect'
        ? 'connectedServices.authentication.beginConnect' : 'connectedServices.authentication.beginReconnect', input, fixture.context);
    const response = result.ok && result.result && typeof result.result === 'object' ? result.result : {};
    // Project lifecycle facts so a failing assertion never prints OAuth URLs or state.
    expect({ ok: result.ok, status: 'status' in response ? response.status : undefined,
        code: 'code' in response ? response.code : undefined }).toEqual({ ok: true, status: 'unavailable',
        code: 'connected_account_browser_sign_in_machine_unavailable' });
    expect(fixture.transactions.size).toBe(0);
    expect(fixture.vendorRequests()).toBe(0);
    expect(fixture.outgoing.length).toBe(0);
});

it('keeps an absent explicitly selected Machine distinct from a CLI version refusal', async () => {
    const fixture = await restorePlacementAccount();
    const captured = await captureLazyActionAccountContext(fixture.serverId);
    try {
        const host = createUiConnectedAccountAuthenticationHost(captured);
        const machineId = 'removed-machine';
        const refusal = { status: 'unavailable', code: 'connected_account_browser_sign_in_machine_unavailable' };

        expect(await host.authenticationCommand(machineId, { operation: 'beginConnect', service, modeId: 'oauth' }))
            .toMatchObject(refusal);
        expect(fixture.outgoing).toEqual([]);
        expect(fixture.transactions.size).toBe(0);
    } finally { captured.dispose(); }
});

it('presents missing packaged authentication artifact bytes as app/plugin repair rather than a Machine outage', async () => {
    // Native asset IO is the failing boundary; the compiled Claude artifact,
    // Account admission, registration and Action executor remain real.
    packaged.missingFiles = true;
    const fixture = await restorePlacementAccount();
    const result = await createDefaultActionExecutor().execute('connectedServices.authentication.beginConnect',
        { service, modeId: 'setup-token' }, fixture.context);
    if (!result.ok || !result.result || typeof result.result !== 'object') throw new Error('Expected authentication outcome');
    const response = result.result;
    expect(response).toMatchObject({ status: 'unavailable', code: 'artifact_source_unavailable' });
    expect(resolveConnectedServiceSettingsErrorMessage(response)).toBe(t('connectedServices.errors.accountAppServiceUnavailable'));
    expect(packaged.reads).toBeGreaterThan(0);
    expect(fixture.transactions.size).toBe(0);
    expect(fixture.outgoing).toEqual([]);
    expect(fixture.vendorRequests()).toBe(0);
});

it.each(['beginConnect', 'beginReconnect'] as const)('refuses Claude %s on a Machine without the authentication operation before issuing RPC', async operation => {
    // Inspected predecessor 1321319f311d has neither connected-account RPC method nor this capability projection.
    const fixture = await restorePlacementAccount({ machineId: 'old-machine' });
    const result = await createDefaultActionExecutor().execute(operation === 'beginConnect'
        ? 'connectedServices.authentication.beginConnect' : 'connectedServices.authentication.beginReconnect',
    operation === 'beginConnect' ? { service, modeId: 'oauth', machineId: 'old-machine' }
        : { account: fixture.account, machineId: 'old-machine' }, fixture.context);
    const response = result.ok && result.result && typeof result.result === 'object' ? result.result : {};
    expect({ ok: result.ok, status: 'status' in response ? response.status : undefined,
        code: 'code' in response ? response.code : undefined }).toEqual({ ok: true, status: 'unavailable', code: 'cli_update_required' });
    expect(fixture.outgoing).toEqual([]);
    expect(fixture.transactions.size).toBe(0);
    expect(fixture.vendorRequests()).toBe(0);
});

it.each([
    { operation: 'beginConnect', role: 'use' }, { operation: 'beginConnect', role: 'manage' },
    { operation: 'beginReconnect', role: 'use' }, { operation: 'beginReconnect', role: 'manage' },
] as const)('refuses Claude $operation through a capable shared $role Machine before dispatch', async ({ operation, role }) => {
    const machineId = 'shared-executor';
    const fixture = await restorePlacementAccount({ machineId, supportsAuthentication: true, guestRole: role });
    const result = await createDefaultActionExecutor().execute(operation === 'beginConnect'
        ? 'connectedServices.authentication.beginConnect' : 'connectedServices.authentication.beginReconnect',
    operation === 'beginConnect' ? { service, modeId: 'oauth', machineId } : { account: fixture.account, machineId }, fixture.context);
    const response = result.ok && result.result && typeof result.result === 'object' ? result.result : {};
    expect({ ok: result.ok, status: 'status' in response ? response.status : undefined,
        code: 'code' in response ? response.code : undefined }).toEqual({ ok: true, status: 'unavailable', code: 'custodian_only' });
    expect(fixture.outgoing).toEqual([]);
    expect(fixture.transactions.size).toBe(0);
    expect(fixture.vendorRequests()).toBe(0);
    expect(fixture.machineReads()).toBe(0);
});

it.each(['oauth', 'native-import'])('refuses Claude %s on a Restricted Machine before dispatch and says why', async modeId => {
    const machineId = 'restricted-executor';
    const fixture = await restorePlacementAccount({ machineId, supportsAuthentication: true, restricted: true });
    const result = await createDefaultActionExecutor().execute('connectedServices.authentication.beginConnect',
        { service, modeId, machineId }, fixture.context);
    if (!result.ok || !result.result || typeof result.result !== 'object') throw new Error('Expected authentication outcome');
    expect(result.result).toMatchObject({ status: 'unavailable', code: 'connected_account_sign_in_machine_restricted' });
    expect(resolveConnectedServiceSettingsErrorMessage(result.result)).toBe(t('connectedServices.errors.signInMachineRestricted'));
    expect(fixture.outgoing).toEqual([]);
    expect(fixture.transactions.size).toBe(0);
});

it.each([
    { name: 'Claude', operation: 'beginConnect', selectedService: service },
    { name: 'Claude', operation: 'beginReconnect', selectedService: service },
] as const)('routes $name $operation and its addressed continuation through the selected Machine', async ({ operation, selectedService }) => {
    const machineId = 'oauth-executor';
    const fixture = await restorePlacementAccount({ service: selectedService, machineId, supportsAuthentication: true });
    const placementContext = await captureLazyActionAccountContext(fixture.serverId);
    try {
        const modes = await createUiConnectedAccountAuthenticationHost(placementContext).readAccountAuthenticationModes(selectedService);
        expect(modes).toMatchObject({ status: 'available', browserRequiredModeIds: expect.arrayContaining(['oauth']) });
    } finally { placementContext.dispose(); }
    const input = operation === 'beginConnect' ? { service: selectedService, modeId: 'oauth', machineId } : { account: fixture.account, machineId };
    const result = await createDefaultActionExecutor().execute(operation === 'beginConnect'
        ? 'connectedServices.authentication.beginConnect' : 'connectedServices.authentication.beginReconnect', input, fixture.context);
    const response = result.ok && result.result && typeof result.result === 'object' ? result.result : {};
    expect({ ok: result.ok, status: 'status' in response ? response.status : undefined }).toEqual({ ok: true, status: 'awaitingOAuth' });
    expect(fixture.outgoing.map(value => value.method)).toEqual([`${machineId}:${CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD}`]);
    expect([...fixture.transactions.values()].map(value => ({ machineId: value.scope.machineId, intent: value.scope.intent })))
        .toEqual([{ machineId, intent: operation === 'beginConnect' ? 'connect' : 'reconnect' }]);
    const captured = await captureLazyActionAccountContext(fixture.serverId);
    try {
        // Continuations use their retained address even if support is no longer advertised.
        const { storage } = await import('@/sync/domains/state/storage');
        const current = storage.getState().machines[machineId]!;
        storage.getState().applyMachines([{ ...current, operationProtocolCapabilities: null }]);
        if (operation === 'beginReconnect') fixture.makeContinuationUnavailable();
        const continued = await createUiConnectedAccountAuthenticationHost(captured).authenticationCommand('new-selection', {
            operation: 'read', attemptId: 'machine-attempt',
        });
        expect(continued.status).toBe(operation === 'beginReconnect' ? 'unavailable' : 'awaitingOAuth');
        if (operation === 'beginReconnect') expect(continued).toEqual({ status: 'unavailable', code: 'target_unavailable', attemptId: 'machine-attempt' });
        expect(fixture.outgoing.map(value => value.method)).toEqual([
            `${machineId}:${CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD}`, `${machineId}:${CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD}`,
        ]);
        expect(fixture.vendorRequests()).toBe(0);
    } finally { captured.dispose(); }
});

it.each([false, true])('admits the browser-blocked description fallback only with Machine authentication support (%s)', async supportsAuthentication => {
    const selectedService = manualInventories.find(provider => !provider.browserStatus)!.service;
    const fixture = await restorePlacementAccount({ service: selectedService, modeId: 'token', kind: 'manual',
        machineId: 'description-machine', supportsAuthentication });
    const captured = await captureLazyActionAccountContext(fixture.serverId);
    try {
        const result = await createUiConnectedAccountAuthenticationHost(captured).describeService(selectedService, 'description-machine');
        expect({ status: result.description?.status,
            code: result.description && 'code' in result.description ? result.description.code : undefined }).toEqual(supportsAuthentication
            ? { status: 'described', code: undefined } : { status: 'unavailable', code: 'cli_update_required' });
        expect(fixture.outgoing.map(request => request.method)).toEqual(supportsAuthentication
            ? [`description-machine:${CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD}`] : []);
        if (!supportsAuthentication) expect(fixture.machineReads()).toBe(0);
        expect(fixture.transactions.size).toBe(0);
    } finally { captured.dispose(); }
});

it.each(manualInventories.filter(provider => !provider.browserStatus))('routes $name manual Connect through the selected Machine and retains its attempt address', async provider => {
    const selectedService = provider.service;
    const fixture = await restorePlacementAccount({ service: selectedService, modeId: provider.modeId, kind: 'manual',
        machineId: 'manual-executor', supportsAuthentication: true });
    const captured = await captureLazyActionAccountContext(fixture.serverId);
    try {
        const host = createUiConnectedAccountAuthenticationHost(captured);
        const modes = await host.readAccountAuthenticationModes(selectedService);
        expect(modes, JSON.stringify(modes)).toMatchObject({
            status: 'available', browserRequiredModeIds: expect.arrayContaining([provider.modeId]),
        });
        const refused = await host.authenticationCommand(undefined, { operation: 'beginConnect', service: selectedService, modeId: provider.modeId });
        expect(refused).toEqual({ status: 'unavailable', code: 'connected_account_browser_sign_in_machine_unavailable' });
        expect(fixture.transactions.size).toBe(0);
        const machineId = 'manual-executor';
        const result = await createDefaultActionExecutor().execute('connectedServices.authentication.beginConnect', {
            service: selectedService, modeId: provider.modeId, machineId,
        }, fixture.context);
        const response = result.ok && result.result && typeof result.result === 'object' ? result.result : {};
        expect({ ok: result.ok, status: 'status' in response ? response.status : undefined }).toEqual({ ok: true, status: 'awaitingManual' });
        expect([...fixture.transactions.values()].map(value => ({ machineId: value.scope.machineId, service: value.scope.service })))
            .toEqual([{ machineId, service: selectedService }]);
        for (const operation of ['read', 'reconcile'] as const) {
            expect((await createUiConnectedAccountAuthenticationHost(captured).authenticationCommand('new-selection', {
                operation, attemptId: 'machine-attempt',
            })).status).toBe('awaitingManual');
        }
        expect((await host.authenticationCommand('new-selection', { operation: 'submitManual',
            attemptId: 'machine-attempt', fields: {} })).status).toBe('awaitingManual');
        expect(fixture.outgoing.map(value => value.method)).toEqual(Array(4).fill(`${machineId}:${CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD}`));
        expect(fixture.vendorRequests()).toBe(0);
    } finally { captured.dispose(); }
});


it('routes native import to the Machine even on native clients with an Account artifact', async () => {
    Object.defineProperty(Platform, 'OS', { ...platformDescriptor, value: 'ios' });
    const fixture = await restorePlacementAccount({ modeId: 'native-import', kind: 'manual', machineId: 'native-import-machine', supportsAuthentication: false });
    const captured = await captureLazyActionAccountContext(fixture.serverId);
    try {
        const host = createUiConnectedAccountAuthenticationHost(captured);
        expect(await host.readAccountAuthenticationModes(service)).toMatchObject({ status: 'available',
            machineRequiredModeIds: expect.arrayContaining(['native-import']) });
        expect(await host.readAccountAuthenticationModes(service)).not.toHaveProperty('browserRequiredModeIds');
        expect(await host.authenticationCommand('native-import-machine', { operation: 'beginConnect', service, modeId: 'native-import' }))
            .toMatchObject({ status: 'awaitingManual', attemptId: 'machine-attempt' });
    } finally { captured.dispose(); }
});

it.each(manualInventories.filter(provider => provider.browserStatus))(
    'starts $name manual Connect in a browser Account with no Machines', async provider => {
        const fixture = await restorePlacementAccount({ service: provider.service, modeId: provider.modeId, kind: 'manual' });
        const result = await createDefaultActionExecutor().execute('connectedServices.authentication.beginConnect', {
            service: provider.service, modeId: provider.modeId,
        }, fixture.context);
        expect(result).toMatchObject({ ok: true, result: { status: provider.browserStatus } });
        expect([...fixture.transactions.values()].map(({ scope }) => scope.machineId)).toEqual([undefined]);
        expect(fixture.outgoing).toEqual([]);
    },
);

it('tests a saved imported Cursor login in the browser Account without importing again', async () => {
    const fixture = await restorePlacementAccount({ service: cursorService, modeId: 'native-import', kind: 'manual',
        credentialValues: { credentialKind: 'oauth', accessToken: 'cursor-fixture' },
        cursorIdentityOrigin: 'https://api2.cursor.sh' });
    const captured = await captureLazyActionAccountContext(fixture.serverId);
    try {
        const host = createUiConnectedAccountAuthenticationHost(captured);
        expect(await host.readAccountAuthenticationModes(cursorService)).toMatchObject({
            status: 'available', machineRequiredModeIds: expect.arrayContaining(['native-import', 'subscription']),
            browserRequiredModeIds: ['subscription'],
        });
        expect(await host.controlCommand(undefined, { operation: 'testConnection', account: fixture.account }))
            .toMatchObject({ status: 'connectionTested',
                result: { status: 'networkUnavailable', code: 'cursor_test_http_503' } });
        expect(fixture.vendorRequests()).toBe(1);
        expect(fixture.outgoing).toEqual([]);
    } finally { captured.dispose(); }
});
