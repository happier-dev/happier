import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import {
    QualifiedConnectedAccountConfigurationSnapshotV4Schema,
    QualifiedConnectedAccountCredentialSnapshotV4Schema,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { PluginConnectedAccountDescriptorContributionV2Schema } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { SCM_HOSTING_CONNECTED_ACCOUNT_PURPOSE_ID } from '@happier-dev/protocol/plugins/contributions/scmHostingProviders';

import { act, standardCleanup } from '@/dev/testkit';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { prepareAuthenticationInventory } from '@/dev/testkit/fixtures/connectedAccountAuthentication';
import { createConnectedPurposeCatalogHttpBoundary } from '@/dev/testkit/harness/connectedAccountCatalogBoundary';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { t } from '@/text';

const packaged = vi.hoisted(() => ({
    artifacts: [] as unknown[],
    declarations: [] as unknown[],
    files: new Map<number, Uint8Array>(),
    reads: 0,
}));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
// The packaged plugin inventory and its native file reads are the App build's; everything above them stays real.
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => ({
    get BUNDLED_PLUGIN_UI_APP_ARTIFACTS() { return packaged.artifacts; },
    get BUNDLED_PLUGIN_UI_APP_DECLARATIONS() { return packaged.declarations; },
    BUNDLED_PLUGIN_BRAND_MARKS: [], BUNDLED_PLUGIN_PACKAGED_RESOURCES: [],
}));
vi.mock('expo-asset', () => ({ Asset: { fromModule: (asset: number) => ({
    localUri: `file:///gitlab-fixture/${asset}`, downloadAsync: async () => {},
}) } }));
vi.mock('expo-file-system', () => ({ File: class {
    exists = true;
    constructor(private readonly uri: string) {}
    async bytes() {
        const file = packaged.files.get(Number(this.uri.split('/').at(-1)));
        if (!file) throw new Error('Missing packaged fixture asset');
        return file;
    }
} }));
vi.mock('expo-crypto', async original => ({ ...await original<typeof import('expo-crypto')>(),
    randomUUID: (await import('node:crypto')).randomUUID }));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const [
    { PLUGIN_MANIFEST },
    { ProjectSourceAddressRefusalRow },
    { Modal },
    { storage },
    { captureActiveServerAccountScopeLifetime },
    { replacePluginAccountAvailabilityProjection, readPluginAccountAvailability },
    { reconcileProjectedPluginUiClientExecutables },
    { createPluginUiCommonJsLoaderBackend },
    { getInstalledPluginUiClientExecutableComposition },
] = await Promise.all([
    import('@happier-dev/plugins-scm-gitlab/manifest'),
    import('./ProjectSourceAddressRefusalRow'),
    import('@/modal'),
    import('@/sync/domains/state/storage'),
    import('@/sync/domains/scope/activeServerAccountScope'),
    import('@/sync/domains/plugins/availability/projection'),
    import('@/components/plugins/reactNative/clientExecutableActivation'),
    import('@/components/plugins/reactNative/commonJsLoaderBackend'),
    import('@/components/plugins/reactNative/clientExecutableContributions'),
]);

const descriptor = PluginConnectedAccountDescriptorContributionV2Schema.parse(PLUGIN_MANIFEST.contributes.connectedAccountDescriptors?.[0]);
const provider = PLUGIN_MANIFEST.contributes.scmHostingProviders![0]!;
const mode = descriptor.authentication.modes.find(candidate => 'configuration' in candidate
    && candidate.configuration?.fields.some(field => 'semantic' in field && field.semantic === 'connectedAccountBase'))!;
await prepareAuthenticationInventory(packaged, {
    manifest: PLUGIN_MANIFEST, target: descriptor.authentication.account!, projectPath: 'packages/plugins/scm-gitlab',
    entryPath: 'packages/plugins/scm-gitlab/src/accountRuntime.ts', packageName: '@happier-dev/plugins-scm-gitlab',
});

const accountId = 'merge-request-reader';
const credentials = { token: createAccountTokenForTests(accountId) };
const service = { pluginId: PLUGIN_MANIFEST.id, localId: descriptor.id };
const purpose = { consumer: { pluginId: PLUGIN_MANIFEST.id, localId: provider.id }, purpose: SCM_HOSTING_CONNECTED_ACCOUNT_PURPOSE_ID };
const gitlab = { service, accountId: 'work-gitlab' };
const fields = { authenticationModeId: mode.id, revisionSemantics: 'revisioned' as const,
    credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: 'gitlab-config-1' };
const values = { baseUrl: 'https://git.acme.test:9531' };
const id = 'address.refusal';
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

afterEach(async () => {
    vi.restoreAllMocks();
    await standardCleanup();
    await getInstalledPluginUiClientExecutableComposition().unload();
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
});

/** The person connected their self-managed GitLab for PRs & Issues; `chosen` is Repository access. */
async function signIn(input: Readonly<{ chosen: boolean; status?: 'connected' | 'refresh_failed_retryable' | 'needs_reauth' }>) {
    const serverUrl = 'https://self-managed-git.test';
    const home = await homes.addHome({ name: 'Home', serverUrl, accountId, credentials, accountEncryptionMode: 'plain', credentialResourcesEnabled: true });
    homes.answer(home, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
    homes.answer(home, '/v4/connect/qualified/credential', { body: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: gitlab, ...fields, content: { t: 'plain', v: { v: 1, values: { token: 'fixture' } } }, metadata: { displayName: 'Work', scopes: [] },
    }) });
    homes.answer(home, '/v4/connect/qualified/configuration', { body: QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse({
        target: { kind: 'account', ref: gitlab }, ...fields, configurationContent: { t: 'plain', v: { values, secretRefs: {} } },
    }) });
    const catalog = createConnectedPurposeCatalogHttpBoundary({ initialValue: { v: 1,
        bindings: input.chosen ? [{ purpose, target: { kind: 'account', account: gitlab } }] : [] } });
    homes.answer(home, catalog.path, { select: async (_input, request) => {
        const response = await catalog.handle(request.url, request.init);
        if (!response) throw new Error('Expected the Home purpose ledger');
        return { status: response.status, body: await response.json() };
    } });
    connection = await restoreServerAccountForTest({ serverUrl, accountId, credentials,
        configureSocket: configureConnectedServerSocketBoundary, request: homes.request });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope,
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const reader = readPluginAccountAvailability(lifetime.scope);
    expect((await reader.ensureCurrentAccountExecution(service.pluginId)).kind).toBe('available');
    await reconcileProjectedPluginUiClientExecutables({ actionProjection: { projection: reader.readAccountUiProjection()! }, platform: 'web',
        reader, accountLifetime: lifetime, loaderBackend: createPluginUiCommonJsLoaderBackend() });
    const profile = { ...storage.getState().profile, id: accountId, connectedAccountsV4: [QualifiedConnectedAccountProfileV4Schema.parse({
        ref: gitlab, ...fields, status: input.status ?? 'connected', configurationReady: true, displayName: '@sam · git.acme.test:9531', scopes: [],
    })] };
    // A later profile read of this Home says the same.
    homes.answer(home, '/v1/account/profile', { body: profile });
    storage.getState().applyProfile(profile);
    await catalog.hydrate(lifetime.scope);
    return { scope: lifetime.scope };
}

const refusal = (scope: Awaited<ReturnType<typeof signIn>>['scope'], address: string, onRetry: () => void) =>
    <ProjectSourceAddressRefusalRow testID={id} scope={scope} reason="projects.sources.addressUnknown"
        resolution={{ success: true, kind: 'unknown', address, machineId: 'reader' }} machineName={() => 'Laptop'} onRetry={onRetry} />;

it.each([
    ['https://git.acme.test:9531/team/pantry', 'connected'],
    ['git.acme.test:9531/team/pantry', 'refresh_failed_retryable'],
] as const)(
    'asks for the account of a self-managed Git host the person already connected, and checks %s again once it is chosen', async (address, status) => {
        const { scope } = await signIn({ chosen: false, status });
        const onRetry = vi.fn();
        const show = vi.spyOn(Modal, 'show').mockReturnValue('sheet');
        const screen = await renderScreen(refusal(scope, address, onRetry));
        await waitForHomeGovernance(() => expect(screen.getTextContent())
            .toContain(t('projects.sources.addressNeedsRepositoryAccount', { host: 'git.acme.test:9531' })));
        expect(screen.getTextContent()).not.toContain(t('projects.sources.addressUnknown'));
        expect(screen.getTextContent()).toContain(t('projects.sources.chooseAccount'));

        // Leaving the choice open asks nothing; choosing checks the same address again.
        for (const [answer, checks] of [[{ kind: 'dismissed' }, 0], [{ kind: 'selected', account: gitlab }, 1]] as const) {
            await act(async () => { screen.pressByTestId(`${id}:action`); });
            const { request, onResult } = show.mock.lastCall![0].props as { request: unknown; onResult(result: unknown): void };
            expect(request).toMatchObject({ intent: 'link', service, purpose, purposeSettlement: 'resourceDefault', purposeRequest: { scope, purpose } });
            await act(async () => { onResult(answer); });
            expect(onRetry).toHaveBeenCalledTimes(checks);
        }
    });

it.each([
    ['another port of that host', 'https://git.acme.test:8443/team/pantry', { chosen: false }],
    ['a host whose account is already chosen', 'https://git.acme.test:9531/team/pantry', { chosen: true }],
    ['a host whose account is signed out', 'https://git.acme.test:9531/team/pantry', { chosen: false, status: 'needs_reauth' }],
] as const)('keeps asking to check the address for %s', async (_case, address, state) => {
    const { scope } = await signIn(state);
    const onRetry = vi.fn();
    const screen = await renderScreen(refusal(scope, address, onRetry));
    if (!('status' in state)) await waitForHomeGovernance(() =>
        expect(homes.requests.some(({ path }) => path.startsWith('/v4/connect/qualified/configuration?'))).toBe(true));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
    expect(screen.getTextContent()).toContain(t('projects.sources.addressUnknown'));
    await act(async () => { screen.pressByTestId(`${id}:action`); });
    expect(onRetry).toHaveBeenCalledTimes(1);
});
