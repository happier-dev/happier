/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { getVitestNodeBuiltin } from '@/dev/vitestNodeBuiltins';
import { standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness,
    installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { ConnectedAccountCatalogRowMutationV1Schema, type ConnectedPurposeCatalogV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { buildDeferredDaemonProjectionSections, DaemonContributionRegistryProjectionDescribeRequestSchema,
    DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contributionKey';
import { SCM_HOSTING_CONNECTED_ACCOUNT_PURPOSE_ID } from '@happier-dev/protocol/plugins/contributions/scmHostingProviders';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createConnectedPurposeCatalogHttpBoundary } from '@/dev/testkit/harness/connectedAccountCatalogBoundary';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { PLUGIN_MANIFEST as GITHUB_MANIFEST } from '../../../../../../../packages/plugins/scm-github/src/manifest';
import { PLUGIN_MANIFEST as GITLAB_MANIFEST } from '../../../../../../../packages/plugins/scm-gitlab/src/manifest';
import { GITLAB_CONNECTED_ACCOUNT_ID, GITLAB_CONNECTED_ACCOUNT_PURPOSE, GITLAB_TRIAGE_ACTION_IDS } from '../../../../../../../packages/plugins/scm-gitlab/src/triage/contribution';
import { GITLAB_PERSONAL_ACCESS_TOKEN_MODE_ID, GITLAB_SELF_HOSTED_PERSONAL_ACCESS_TOKEN_MODE_ID } from '../../../../../../../packages/plugins/scm-gitlab/src/auth/connectedAccountRuntime';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// The Account harness imports native UI leaves during collection; install the
// DOM boundary in the hoisted factory before those imports are evaluated.
vi.mock('react-native', async () => {
    const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
    const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
    return await vi.importActual(createRequire(import.meta.url).resolve('react-native-web'));
});
vi.mock('@/text', async () => await vi.importActual('@/text'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaWebHostsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('react-native-keyboard-controller', async () => {
    const { View } = await import('react-native');
    return { KeyboardAvoidingView: View };
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// This unused native Markdown package is outside the host process.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => { throw new Error('Unexpected Markdown in Connect'); } }));

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { openPluginConnectedAccountSheet } = await import('@/components/plugins/surfaces/openPluginConnectedAccountSheet');
const { ModalProvider } = await import('@/modal');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { readPluginAccountAvailability, replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } =
    await import('@/sync/domains/plugins/availability/projection');
const { storage } = await import('@/sync/domains/state/storage');
const { resetConnectedAccountCatalogEngineForTests } = await import('@/sync/engine/settings/connectedAccountCatalogEngine');
const { resetConnectedAccountCatalogSnapshotsForTests } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
const gitlab = PluginPortableReleaseManifestV1Schema.parse(GITLAB_MANIFEST);
const github = PluginPortableReleaseManifestV1Schema.parse(GITHUB_MANIFEST);
const features = createRootLayoutFeaturesResponse({ capabilities: { connectedServices: {
    credentialDelete: { revisionGuard: false },
    qualifiedAccounts: { protocolVersion: 4 },
} } });
const githubDeclaration = { pluginId: github.id, pluginVersion: github.version, packageName: '@happier-dev/plugins-scm-github',
    displayName: 'GitHub', entriesById: {}, normalizedManifest: github };
function installPurposeDeclarations() {
    return installBundledPluginUiDeclarationsForTests([
        { pluginId: gitlab.id, pluginVersion: gitlab.version, packageName: '@happier-dev/plugins-scm-gitlab',
            displayName: 'GitLab', entriesById: {}, normalizedManifest: gitlab },
        githubDeclaration,
    ]);
}

afterEach(async () => {
    await standardCleanup();
    clearPluginAccountAvailabilityProjection();
    await account.reset();
    resetConnectedAccountCatalogEngineForTests();
    resetConnectedAccountCatalogSnapshotsForTests();
    rpc.reset();
});

it('reveals purpose pickers with their settled heading and saved choices after declaration loading', async () => {
    const declaration = { pluginId: gitlab.id, pluginVersion: gitlab.version, packageName: '@happier-dev/plugins-scm-gitlab',
        displayName: 'GitLab', entriesById: {}, normalizedManifest: gitlab };
    let release!: (value: typeof declaration) => void;
    const pending = new Promise<typeof declaration>(resolve => { release = resolve; });
    onTestFinished(installBundledPluginUiDeclarationsForTests([
        { ...declaration, normalizedManifest: undefined, presentationManifest: gitlab, loadDeclaration: () => pending },
        // The App keeps the first bundled inventory it loads for the rest of this file.
        githubDeclaration,
    ]));
    const scope = await account.restore({ machines: [], currentAccount: true, features });
    replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const service = { pluginId: gitlab.id, localId: GITLAB_CONNECTED_ACCOUNT_ID };
    storage.getState().applyProfile({ ...storage.getState().profile, connectedAccountsV4: [QualifiedConnectedAccountProfileV4Schema.parse({
        ref: { service, accountId: 'kept' }, status: 'connected', authenticationModeId: GITLAB_PERSONAL_ACCESS_TOKEN_MODE_ID,
        revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        configurationReady: true, configurationRevision: null, displayName: 'Kept account',
    })] });
    const { ConnectSheetContent } = await import('./ConnectSheetContent');
    const { ModalCardFrame } = await import('@/modal/components/card/ModalCardFrame');
    const container = document.createElement('div'); document.body.append(container);
    const root = createRoot(container);
    onTestFinished(async () => { release(declaration); await act(async () => root.unmount()); container.remove(); });
    const dismiss = () => {};
    function Sheet({ namedService }: { namedService: boolean }) {
        const [chrome, setChrome] = React.useState<import('@/modal/types').CustomModalChromeConfig | null>(null);
        const content = React.useMemo(() => <ConnectSheetContent request={{ scope, ...(namedService ? { service } : {}),
            intent: 'link', purposeRequest: { scope, purpose: { consumer: { pluginId: gitlab.id,
                localId: GITLAB_TRIAGE_ACTION_IDS.listInstances }, purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE } } }}
            setChrome={setChrome} onClose={dismiss} onResult={dismiss} />, [namedService]);
        return <InjectedAuthProvider credentials={null}>
            <ModalCardFrame testID={namedService ? 'named-sheet' : 'unscoped-sheet'} contentReady={chrome?.kind === 'card' ? chrome.contentReady : undefined}
                footer={chrome?.kind === 'card' ? chrome.footer : null}>{content}</ModalCardFrame>
        </InjectedAuthProvider>;
    }
    await act(async () => root.render(<><Sheet namedService /><Sheet namedService={false} /></>));
    const named = container.querySelector('[data-testid="named-sheet"]')!;
    const unscoped = container.querySelector('[data-testid="unscoped-sheet"]') as HTMLElement;
    for (const sheet of [named, unscoped]) {
        expect(sheet.getAttribute('aria-hidden')).toBe('true');
        expect((sheet as HTMLElement).inert).toBe(true);
    }
    await act(async () => { release(declaration); });
    await vi.waitFor(() => expect(unscoped.querySelector('[data-testid="connect-sheet:saved:kept"]')).not.toBeNull());
    for (const sheet of [named, unscoped]) {
        expect(sheet.querySelector('[data-testid="connect-sheet:use"]')?.getAttribute('aria-busy')).not.toBe('true');
        expect(sheet.getAttribute('aria-hidden')).not.toBe('true');
        expect((sheet as HTMLElement).inert).toBe(false);
    }
});

it.each([390, 1440])('changes an Account purpose through the plugin Host producer with a selected Machine and real Connect picker (%i px)', async (width) => {
    onTestFinished(installPurposeDeclarations());
    onTestFinished(await installRealActionExecutorModuleLoader());
    const scope = await account.restore({ machines: [], currentAccount: true, features,
        waivedActions: ['connectedServices.purposes.default.set'] });
    const purpose = { consumer: { pluginId: gitlab.id, localId: GITLAB_TRIAGE_ACTION_IDS.listInstances },
        purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE };
    const service = { pluginId: gitlab.id, localId: GITLAB_CONNECTED_ACCOUNT_ID };
    const previous = QualifiedConnectedAccountProfileV4Schema.parse({ ref: { service, accountId: 'previous' },
        status: 'connected', authenticationModeId: GITLAB_PERSONAL_ACCESS_TOKEN_MODE_ID,
        revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        configurationReady: true, configurationRevision: null, displayName: 'Previous', scopes: [] });
    const current = { ...previous, ref: { service, accountId: 'current' }, displayName: 'Current' };
    let value: ConnectedPurposeCatalogV1 = { v: 1, bindings: [{ purpose, target: { kind: 'account', account: current.ref } }] };
    let revision = 3;
    let writes = 0;
    const route = '/v1/account/entity-rows/connected-accounts/purposes';
    account.home.answer(scope.serverId, `GET ${route}`, { select: () => ({ body: {
        status: 'present', revision, content: { t: 'plain', v: { key: 'purposes', value } },
    } }) });
    account.home.answer(scope.serverId, `POST ${route}`, { select: input => {
        const mutation = ConnectedAccountCatalogRowMutationV1Schema.parse(input);
        expect(mutation.expectedRevision).toBe(revision);
        if (mutation.content?.t !== 'plain' || mutation.content.v.key !== 'purposes') throw new Error('Expected a plain purpose catalog');
        value = mutation.content.v.value;
        revision += 1;
        writes += 1;
        return { body: { status: 'updated', revision, cursor: revision } };
    } });
    replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const admission = await readPluginAccountAvailability(scope).ensureCurrentAccountExecution(gitlab.id);
    expect(admission).toMatchObject({ kind: 'available' });
    storage.getState().applyProfile({ ...storage.getState().profile, connectedAccountsV4: [previous, current] });
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 900 });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    window.dispatchEvent(new Event('resize'));
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    onTestFinished(async () => { await act(async () => root.unmount()); container.remove(); });
    // Settings mounts its route host after the app host has registered.
    await act(async () => root.render(<ModalProvider><React.Fragment /></ModalProvider>));
    await act(async () => root.render(<ModalProvider><InjectedAuthProvider credentials={null}>
        <ModalProvider active><React.Fragment /></ModalProvider>
    </InjectedAuthProvider></ModalProvider>));
    // The purpose's saved accounts are the sheet's one choice list; its footer primary uses the chosen one
    // (owner-approved lab saved-*).
    async function openPicker(capturedScope = scope) {
        let result!: ReturnType<typeof openPluginConnectedAccountSheet>;
        await act(async () => { result = openPluginConnectedAccountSheet({ scope: capturedScope, request: { service, purpose },
            machineId: 'unavailable-selected-machine', serverId: capturedScope.serverId }); });
        await vi.waitFor(() => expect(document.querySelector('[data-testid^="connect-sheet:saved:"]')).not.toBeNull());
        let settled = false;
        void result.then(() => { settled = true; });
        expect(settled, 'The purpose sheet stays open until a choice is used').toBe(false);
        return { result };
    }
    async function choose(accountId: string) {
        const row = await vi.waitFor(() => {
            const found = document.querySelector<HTMLElement>(`[data-testid="connect-sheet:saved:${accountId}"]`);
            expect(found).not.toBeNull();
            return found!;
        });
        await act(async () => { row.click(); });
        const use = await vi.waitFor(() => {
            const found = document.querySelector<HTMLElement>('[data-testid="connect-sheet:use"]');
            expect(found).not.toBeNull();
            expect(found?.getAttribute('aria-disabled')).not.toBe('true');
            return found!;
        });
        await act(async () => { use.click(); });
    }
    const { result } = await openPicker();
    expect(writes).toBe(0);
    await choose('previous');
    await vi.waitFor(() => expect(writes, document.body.textContent ?? '').toBe(1));
    await expect(result).resolves.toEqual({ kind: 'selected', account: previous.ref });
    expect(value.bindings).toEqual([{ purpose, target: { kind: 'account', account: previous.ref } }]);

    const retiring = await openPicker();
    await act(async () => { await account.home.switchAccount(scope.serverId, 'replacement-account', { currentAccount: true }); });
    await expect(retiring.result).resolves.toEqual({ kind: 'dismissed' });
    expect(writes).toBe(1);

    const restoredScope = await account.restore({ machines: [], currentAccount: true, features,
        waivedActions: ['connectedServices.purposes.default.set'] });
    replacePluginAccountAvailabilityProjection({ scope: restoredScope, snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    await readPluginAccountAvailability(restoredScope).ensureCurrentAccountExecution(gitlab.id);
    storage.getState().applyProfile({ ...storage.getState().profile, connectedAccountsV4: [previous, current] });
    const recovered = await openPicker(restoredScope);
    await choose('current');
    await vi.waitFor(() => expect(writes).toBe(2));
    await expect(recovered.result).resolves.toEqual({ kind: 'selected', account: current.ref });
    expect(value.bindings).toEqual([{ purpose, target: { kind: 'account', account: current.ref } }]);
    expect(rpc.state.requests).toHaveLength(0);
});

it('offers a replacement GitLab source at the deployment of the signed-out saved source', async () => {
    onTestFinished(installPurposeDeclarations());
    const scope = await account.restore({ machines: [], currentAccount: true, features });
    const purpose = { consumer: { pluginId: gitlab.id, localId: GITLAB_TRIAGE_ACTION_IDS.listInstances },
        purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE };
    const service = { pluginId: gitlab.id, localId: GITLAB_CONNECTED_ACCOUNT_ID };
    const old = { service, accountId: 'old-gitlab' };
    const replacement = { service, accountId: 'replacement-gitlab' };
    const baseUrl = 'https://gitlab.example.test/forge';
    const revisions = { authenticationModeId: GITLAB_SELF_HOSTED_PERSONAL_ACCESS_TOKEN_MODE_ID, revisionSemantics: 'revisioned',
        credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: 'gitlab-configuration' };
    const catalog = createConnectedPurposeCatalogHttpBoundary({ initialValue: { v: 1, bindings: [
        { purpose, target: { kind: 'account', account: old } },
        { purpose: { consumer: { pluginId: gitlab.id, localId: gitlab.contributes.scmHostingProviders[0]!.id },
            purpose: SCM_HOSTING_CONNECTED_ACCOUNT_PURPOSE_ID }, target: { kind: 'account', account: replacement } },
    ] } });
    account.home.answer(scope.serverId, catalog.path, { select: async (_input, request) => {
        const response = await catalog.handle(request.url, request.init);
        return { body: await response!.json() };
    } });
    account.home.answer(scope.serverId, 'GET /v4/connect/qualified/accounts', { body: { service, accounts: [
        { ...revisions, ref: old, status: 'needs_reauth', configurationReady: true, displayName: 'Old GitLab account' },
        { ...revisions, ref: replacement, status: 'connected', configurationReady: true, displayName: 'Replacement GitLab account' },
    ] } });

    const { QualifiedConnectedAccountConfigurationTargetV4Schema } = await import('@happier-dev/protocol/connect/qualified-connected-account-projections');
    const { QualifiedConnectedAccountRefSchema } = await import('@happier-dev/protocol/connect/qualified-connected-account-persistence');
    const { parseQualifiedConnectedAccountV4StructuredQueryValue } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec');
    account.home.answer(scope.serverId, 'GET /v4/connect/qualified/credential', { select: (_input, request) => {
        const ref = parseQualifiedConnectedAccountV4StructuredQueryValue(
            QualifiedConnectedAccountRefSchema, new URL(request.url).searchParams.get('ref')!);
        return { body: { ...revisions, ref, content: { t: 'plain', v: { v: 1, values: {} } }, metadata: {} } };
    } });
    account.home.answer(scope.serverId, 'GET /v4/connect/qualified/configuration', { select: (_input, request) => {
        const target = parseQualifiedConnectedAccountV4StructuredQueryValue(
            QualifiedConnectedAccountConfigurationTargetV4Schema, new URL(request.url).searchParams.get('target')!);
        return { body: { ...revisions, target, configurationContent: { t: 'plain', v: { values: { baseUrl }, secretRefs: {} } } } };
    } });

    replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const admission = await readPluginAccountAvailability(scope).ensureCurrentAccountExecution(gitlab.id);
    if (admission.kind !== 'available') throw new Error('Expected GitLab Account execution');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected the restored Account');
    const { installPortableAccountPluginForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
    const { activate } = await import('../../../../../../../packages/plugins/scm-gitlab/src/accountRuntime');
    const plugin = await installPortableAccountPluginForTest({ manifest: GITLAB_MANIFEST, activate, accountLifetime, publishProjection: true,
        origin: { ...scope, custodyId: admission.custodyId, sourceCustody: admission.sourceCustody } });
    onTestFinished(() => plugin.dispose());

    const { createUiConnectedAccountActionServices } = await import('@/sync/ops/connectedAccounts/connectedAccountActionServices');
    const { listGitlabTriageInstances } = await import('../../../../../../../packages/plugins/scm-gitlab/src/triage/sourceInstances');
    const signal = new AbortController().signal;
    const connectedAccounts = createUiConnectedAccountActionServices({ pluginId: gitlab.id,
        actionId: GITLAB_TRIAGE_ACTION_IDS.listInstances, actionInput: { v: 1 }, occurrenceId: admission.custodyId,
        accountLifetime, signal, isCurrent: accountLifetime.isCurrent, registerRawForRedaction() {} });
    const discovered = await listGitlabTriageInstances({ connectedAccounts, signal });
    expect(discovered, JSON.stringify(discovered)).toMatchObject({
        kind: 'complete',
        candidates: [{ binding: { account: replacement }, localInstanceKey: baseUrl }],
        failures: [{ binding: { account: old }, failure: { class: 'authentication', code: 'account-not-connected' } }],
    });
});

it.each([gitlab, github])('shows the stored $id repository account and offers the way back only where the Machine has its own login', async manifest => {
    onTestFinished(installPurposeDeclarations());
    onTestFinished(await installRealActionExecutorModuleLoader());
    const provider = manifest.contributes.scmHostingProviders.find(entry => entry.authService !== undefined)!;
    const purpose = { consumer: { pluginId: manifest.id, localId: provider.id }, purpose: SCM_HOSTING_CONNECTED_ACCOUNT_PURPOSE_ID };
    const service = qualifyPluginContributionReferenceV1(provider.authService!, manifest.id);
    const descriptor = manifest.contributes.connectedAccountDescriptors.find(entry => entry.id === service.localId)!;
    const connected = (accountId: string) => QualifiedConnectedAccountProfileV4Schema.parse({ ref: { service, accountId },
        status: 'connected', authenticationModeId: descriptor.authentication.defaultModeId,
        revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        configurationReady: true, configurationRevision: null, displayName: accountId, scopes: [] });
    const scope = await account.restore({ machines: [], currentAccount: true, features,
        waivedActions: ['connectedServices.purposes.default.set'] });
    const catalog = createConnectedPurposeCatalogHttpBoundary({ initialValue: { v: 1, bindings: [{ purpose,
        target: { kind: 'account', account: { service, accountId: 'chosen' } } }] } });
    account.home.answer(scope.serverId, catalog.path, { select: async (_input, request) => {
        const response = await catalog.handle(request.url, request.init);
        if (!response) throw new Error('Expected the Home purpose ledger');
        return { status: response.status, body: await response.json() };
    } });
    replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const admission = await readPluginAccountAvailability(scope).ensureCurrentAccountExecution(manifest.id);
    expect(admission.kind === 'available' ? 'available' : JSON.stringify(admission)).toBe('available');
    storage.getState().applyProfile({ ...storage.getState().profile, connectedAccountsV4: [connected('first'), connected('chosen')] });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    onTestFinished(async () => { await act(async () => root.unmount()); container.remove(); });
    await act(async () => root.render(<ModalProvider><React.Fragment /></ModalProvider>));
    await act(async () => root.render(<ModalProvider><InjectedAuthProvider credentials={null}>
        <ModalProvider active><React.Fragment /></ModalProvider>
    </InjectedAuthProvider></ModalProvider>));
    let result!: ReturnType<typeof openPluginConnectedAccountSheet>;
    await act(async () => { result = openPluginConnectedAccountSheet({ scope, request: { service, purpose }, serverId: scope.serverId }); });
    const row = (id: string) => document.querySelector<HTMLElement>(`[data-testid="connect-sheet:saved:${id}"]`);
    await waitForHomeGovernance(() => expect(row('chosen'), document.body.textContent ?? '').not.toBeNull());
    if (!descriptor.authentication.native) {
        expect(row('native-login')).toBeNull();
        return;
    }
    await waitForHomeGovernance(() => expect(row('chosen')!.getAttribute('aria-checked')).toBe('true'));
    expect(row('native-login')!.textContent).toContain('GitHub CLI sign-in on this machine');
    await act(async () => { row('native-login')!.click(); });
    await act(async () => { document.querySelector<HTMLElement>('[data-testid="connect-sheet:use"]')!.click(); });
    await expect(result).resolves.toEqual({ kind: 'dismissed' });
    expect(catalog.value.bindings).toEqual([]);
});

it.each([gitlab, github])('opens and saves $id repository access on the selected Machine', async manifest => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const provider = manifest.contributes.scmHostingProviders.find(entry => entry.authService !== undefined)!;
    const consumer = { pluginId: manifest.id, localId: provider.id };
    const purpose = { consumer, purpose: SCM_HOSTING_CONNECTED_ACCOUNT_PURPOSE_ID };
    const service = qualifyPluginContributionReferenceV1(provider.authService!, manifest.id);
    const descriptor = manifest.contributes.connectedAccountDescriptors.find(entry => entry.id === service.localId)!;
    const connected = QualifiedConnectedAccountProfileV4Schema.parse({ ref: { service, accountId: `${provider.kind}-owner` },
        status: 'connected', authenticationModeId: descriptor.authentication.defaultModeId,
        revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        configurationReady: true, configurationRevision: null, displayName: `${provider.kind} repository account`, scopes: [] });
    const machine = createMachineFixture({ id: `${provider.kind}-repository-machine`, activeAt: Date.now() });
    const scope = await account.restore({ machines: [machine], currentAccount: true, features,
        waivedActions: ['connectedServices.purposes.default.set'] });
    storage.setState({ endpointStatus: 'online' });
    const profile = { ...storage.getState().profile, connectedAccountsV4: [connected] };
    storage.getState().applyProfile(profile);
    account.home.answer(scope.serverId, '/v1/account/profile', { body: profile });
    const catalog = createConnectedPurposeCatalogHttpBoundary();
    account.home.answer(scope.serverId, catalog.path, { select: async (_input, request) => {
        const response = await catalog.handle(request.url, request.init);
        if (!response) throw new Error('Expected the Home purpose ledger');
        return { status: response.status, body: await response.json() };
    } });

    // Run the real daemon builders with the CLI's source paths, outside Vitest's DOM module graph.
    const { execFileSync } = getVitestNodeBuiltin<typeof import('node:child_process')>('node:child_process');
    const { resolve } = getVitestNodeBuiltin<typeof import('node:path')>('node:path');
    const repo = resolve('../..');
    const cli = resolve(repo, 'apps/cli');
    const loader = resolve(repo, 'packages/cli-common/registerSourceRuntime.mjs');
    const fixture = resolve(cli, 'src/plugins/projection/registry/projection/scmHostingPurpose.test-fixture.ts');
    const { admission: admissionProjection, full: fullProjection } = JSON.parse(execFileSync(process.execPath, [
        '--conditions=happier-source', '--import', loader, fixture,
    ], {
        cwd: cli, encoding: 'utf8', input: JSON.stringify(manifest),
        // A code host's projection is over execFileSync's own 1 MiB output limit (reported as ENOBUFS).
        maxBuffer: Number.POSITIVE_INFINITY,
        env: { ...process.env, TSX_TSCONFIG_PATH: resolve(cli, 'tsconfig.runtime.json') },
    }));
    const admission = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1,
        projectionDigest: 'a'.repeat(64), projection: admissionProjection });
    const full = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1,
        projectionDigest: 'b'.repeat(64), projection: fullProjection });
    const deferred = buildDeferredDaemonProjectionSections(full);
    const requests: ReturnType<typeof DaemonContributionRegistryProjectionDescribeRequestSchema.parse>[] = [];
    rpc.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, ({ payload, machineId }) => {
        expect(machineId).toBe(machine.id);
        const request = DaemonContributionRegistryProjectionDescribeRequestSchema.parse(payload);
        requests.push(request);
        if (request.selection === 'connectedAccountAdmission') return admission;
        if (request.selection !== undefined) throw new Error(`Unexpected projection selection: ${request.selection}`);
        const read = request.sectionRead;
        if (read) return deferred.read(read.digest, read.offset, read.includeDigests);
        return deferred.describe(request.sectionDemand);
    });

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    onTestFinished(async () => { await act(async () => root.unmount()); container.remove(); });
    await act(async () => root.render(<ModalProvider><React.Fragment /></ModalProvider>));
    await act(async () => root.render(<ModalProvider><InjectedAuthProvider credentials={null}>
        <ModalProvider active><React.Fragment /></ModalProvider>
    </InjectedAuthProvider></ModalProvider>));
    let result!: ReturnType<typeof openPluginConnectedAccountSheet>;
    await act(async () => { result = openPluginConnectedAccountSheet({ scope, request: { service, purpose },
        machineId: machine.id, serverId: scope.serverId }); });
    const choice = await waitForHomeGovernance(() => {
        const unavailable = document.querySelector('[data-testid="connect-sheet:unavailable"]') !== null;
        const row = document.querySelector<HTMLElement>(`[data-testid="connect-sheet:saved:${connected.ref.accountId}"]`);
        expect(unavailable || row !== null, 'The sheet should show a settled repository access state').toBe(true);
        return { unavailable, row };
    });
    expect(choice.unavailable, 'Repository access should open').toBe(false);
    expect(choice.row !== null, 'The sheet should show the repository account').toBe(true);
    expect(requests.map(request => request.selection)).toEqual(['connectedAccountAdmission']);
    expect(catalog.writes).toHaveLength(0);
    await act(async () => { choice.row!.click(); });
    const use = await waitForHomeGovernance(() => {
        const button = document.querySelector<HTMLElement>('[data-testid="connect-sheet:use"]');
        expect(button !== null, 'The sheet should show the Use action').toBe(true);
        expect(button?.getAttribute('aria-disabled')).not.toBe('true');
        return button!;
    });
    await act(async () => { use.click(); });
    await waitForHomeGovernance(() => expect(catalog.writes, 'The shared projection demand should admit the save').toHaveLength(1));
    await expect(result).resolves.toEqual({ kind: 'selected', account: connected.ref });
    expect(catalog.value.bindings).toEqual([{ purpose, target: { kind: 'account', account: connected.ref } }]);

    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { readControllerConnectedAccountReadiness } = await import('@/sync/ops/connectedAccounts/readControllerConnectedAccountReadiness');
    const context = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    onTestFinished(() => context.dispose());
    expect(await readControllerConnectedAccountReadiness({ account: context, machineId: machine.id,
        machineAccess: null, purpose }), 'The saved repository account should be usable').toMatchObject({
        kind: 'personal', purpose, usable: true,
    });
    expect(requests.filter(request => request.selection !== 'connectedAccountAdmission')).toEqual([]);
});
