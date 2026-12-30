import type { PropsWithChildren } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { buildConnectedServicesAccountChangeV1 } from '@happier-dev/protocol/changes';
import {
    QualifiedConnectedAccountConfigurationSnapshotV4Schema,
    QualifiedConnectedAccountCredentialSnapshotV4Schema,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { prepareAuthenticationInventory } from '@/dev/testkit/fixtures/connectedAccountAuthentication';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';

const packaged = vi.hoisted(() => ({
    artifacts: [] as unknown[],
    declarations: [] as unknown[],
    files: new Map<number, Uint8Array>(),
}));

vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => ({
    get BUNDLED_PLUGIN_UI_APP_ARTIFACTS() { return packaged.artifacts; },
    get BUNDLED_PLUGIN_UI_APP_DECLARATIONS() { return packaged.declarations; },
    BUNDLED_PLUGIN_BRAND_MARKS: [], BUNDLED_PLUGIN_PACKAGED_RESOURCES: [],
}));
vi.mock('expo-asset', () => ({ Asset: { fromModule: (asset: number) => ({
    localUri: `file:///office-editor-fixture/${asset}`, downloadAsync: async () => {},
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
    { OFFICE_EDITOR_WORKSPACE_SERVICE: service, OFFICE_EDITOR_AUTH_MODE: mode, OFFICE_EDITOR_SERVER_FIELD: serverField },
    { useConnectedOfficeEditorConnections },
    { captureActiveServerAccountScopeLifetime },
    { replacePluginAccountAvailabilityProjection, readPluginAccountAvailability },
    { reconcileProjectedPluginUiClientExecutables },
    { createPluginUiCommonJsLoaderBackend },
    { getInstalledPluginUiClientExecutableComposition },
    { publishHomeAccountChange },
] = await Promise.all([
    import('@happier-dev/plugins-office-editor/manifest'),
    import('../../../../../../../packages/plugins/office-editor/src/connection'),
    import('./useConnectedOfficeEditorConnections'),
    import('@/sync/domains/scope/activeServerAccountScope'),
    import('@/sync/domains/plugins/availability/projection'),
    import('@/components/plugins/reactNative/clientExecutableActivation'),
    import('@/components/plugins/reactNative/commonJsLoaderBackend'),
    import('@/components/plugins/reactNative/clientExecutableContributions'),
    import('@/sync/runtime/orchestration/homeAccountChange'),
]);

const target = PLUGIN_MANIFEST.contributes.connectedAccountDescriptors?.find(value => value.id === service.localId)?.authentication.account;
if (!target) throw new Error('The Office editor manifest has no Account authentication artifact');
await prepareAuthenticationInventory(packaged, {
    manifest: PLUGIN_MANIFEST, target, projectPath: 'packages/plugins/office-editor',
    entryPath: 'packages/plugins/office-editor/src/account.ts', packageName: '@happier-dev/plugins-office-editor',
});

const ownerId = 'office-editor-owner';
const otherId = 'office-editor-other';
const ownerCredentials = { token: createAccountTokenForTests(ownerId) };
const otherCredentials = { token: createAccountTokenForTests(otherId) };
const serverUrl = 'https://office-editor-home.test';
const destination = 'https://collabora.test/';
const label = 'Work Collabora';
const ref = { service, accountId: destination };
const fields = { authenticationModeId: mode, revisionSemantics: 'revisioned' as const,
    credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: 'office-config-1' };
const credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
    ref, ...fields, content: { t: 'plain', v: { v: 1, values: { [serverField]: destination } } },
    metadata: { displayName: label, scopes: [] },
});
const configuration = QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse({
    target: { kind: 'account', ref }, ...fields,
    configurationContent: { t: 'plain', v: { values: { [serverField]: destination }, secretRefs: {} } },
});
const choice = [{ selection: ref, destination, label }];
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

afterEach(async () => {
    await getInstalledPluginUiClientExecutableComposition().unload();
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
});

async function prepareAccount() {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('The restored Account has no active lifetime');
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope,
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const reader = readPluginAccountAvailability(lifetime.scope);
    expect((await reader.ensureCurrentAccountExecution(service.pluginId)).kind).toBe('available');
    const projection = reader.readAccountUiProjection();
    if (!projection) throw new Error('The Office editor has no Account projection');
    await reconcileProjectedPluginUiClientExecutables({ actionProjection: { projection }, platform: 'web',
        reader, accountLifetime: lifetime, loaderBackend: createPluginUiCommonJsLoaderBackend() });
    return lifetime.scope;
}

async function restoreHome(initiallyConnected: boolean) {
    let connected = initiallyConnected;
    const initialList = createDeferred<void>();
    const otherList = createDeferred<void>();
    const home = await homes.addHome({ name: 'Office editor Home', serverUrl, accountId: ownerId,
        credentials: ownerCredentials, accountEncryptionMode: 'plain', credentialResourcesEnabled: true });
    function answerCurrentness(credentials: typeof ownerCredentials) {
        homes.answer(home, '/v1/account/encryption/currentness', {
            body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
        });
    }
    answerCurrentness(ownerCredentials);
    const isOwner = (init: RequestInit | undefined) =>
        new Headers(init?.headers).get('authorization') === `Bearer ${ownerCredentials.token}`;
    homes.answer(home, '/v4/connect/qualified/accounts', { select: (_input, { init }) => {
        const owner = isOwner(init);
        if (owner) initialList.resolve();
        if (new Headers(init?.headers).get('authorization') === `Bearer ${otherCredentials.token}`) otherList.resolve();
        return { body: { service, accounts: owner && connected ? [{
            ref, ...fields, displayName: label, status: 'connected', configurationReady: true, scopes: [],
        }] : [] } };
    } });
    homes.answer(home, '/v4/connect/qualified/credential', { select: (_input, { init }) =>
        isOwner(init) && connected ? { body: credential } : { status: 404, body: { error: 'connect_credential_not_found' } } });
    homes.answer(home, '/v4/connect/qualified/configuration', { select: (_input, { init }) =>
        isOwner(init) && connected ? { body: configuration } : { status: 404, body: { error: 'connect_configuration_not_found' } } });
    connection = await restoreServerAccountForTest({ serverUrl, accountId: ownerId, credentials: ownerCredentials,
        configureSocket: configureConnectedServerSocketBoundary, request: homes.request });
    const scope = await prepareAccount();
    return {
        scope, initialList: initialList.promise, otherList: otherList.promise,
        async switchToOtherAccount() {
            answerCurrentness(otherCredentials);
            await homes.switchAccount(home, otherId, otherCredentials);
            return prepareAccount();
        },
        setConnected(value: boolean) {
            connected = value;
            const change = buildConnectedServicesAccountChangeV1(service);
            publishHomeAccountChange(scope.serverId, [change.entityId], { changeKinds: [change.kind] });
        },
    };
}

it('reads the connected Collabora destination and label only for its Account on the Home', async () => {
    const home = await restoreHome(true);
    const hook = await renderHook(useConnectedOfficeEditorConnections, { initialProps: home.scope });
    try {
        await waitForHomeGovernance(() => expect(hook.getCurrent()).toEqual(choice));
        const other = await home.switchToOtherAccount();
        expect(other).toEqual({ serverId: home.scope.serverId, accountId: otherId });
        await hook.rerender(other);
        await act(async () => { await home.otherList; });
        expect(hook.getCurrent()).toEqual([]);
    } finally {
        await hook.unmount();
    }
});

it('refreshes the mounted file when Collabora is connected and disconnected', async () => {
    const home = await restoreHome(false);
    let presented = true;
    let renders = 0;
    const wrapper = ({ children }: PropsWithChildren) => (
        <PluginSurfaceFocusEligibilityProvider active={presented}>
            {children}
        </PluginSurfaceFocusEligibilityProvider>
    );
    const hook = await renderHook(() => {
        renders += 1;
        return useConnectedOfficeEditorConnections(home.scope);
    }, { wrapper });
    try {
        await act(async () => { await home.initialList; });
        expect(hook.getCurrent()).toEqual([]);

        await act(async () => home.setConnected(true));
        await waitForHomeGovernance(() => expect(hook.getCurrent()).toEqual(choice));

        await act(async () => home.setConnected(false));
        await waitForHomeGovernance(() => expect(hook.getCurrent()).toEqual([]));

        presented = false;
        await hook.rerender();
        const hiddenRenders = renders;
        const listReads = homes.requestsFor('/v4/connect/qualified/accounts').length;
        await act(async () => {
            home.setConnected(true);
            home.setConnected(false);
            home.setConnected(true);
        });
        expect(renders).toBe(hiddenRenders);
        expect(homes.requestsFor('/v4/connect/qualified/accounts')).toHaveLength(listReads);

        presented = true;
        await hook.rerender();
        await waitForHomeGovernance(() => expect(hook.getCurrent()).toEqual(choice));
    } finally {
        await hook.unmount();
    }
});
