// @vitest-environment jsdom
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFailed, vi } from 'vitest';
import { createSessionMessagesFixture, createToolCallMessageFixture, flushHookEffects, installBrowserClipboardBoundary, standardCleanup } from '@/dev/testkit';
import { createSessionFilesViewFixture, fileViewSnapshot, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { createSessionFileNativeTransferBoundary } from '@/components/sessions/files/sessionFileNativeTransferTestkit';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { getVitestNodeBuiltin } from '@/dev/vitestNodeBuiltins';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createAccountSettingsHttpBoundary } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { createPluginDeclarativeModelFixture } from '@/dev/testkit/fixtures/pluginDeclarativeModelFixture';
import { HARD_OPENABLE_CONTENT_MAX_BYTES_V1, OpenableContentStatResultV1Schema } from '@happier-dev/protocol/plugins/openableContent';
import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/ui';
import { normalizePluginUiProjection, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import type { DetailsSurfaceRenderInputV1 } from '@/components/appShell/panes/details/surfaces/types';
import { readWorkspaceFileLinkView } from '@/utils/url/sessionFileDeepLink';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

const clipboard = vi.hoisted(() => ({ setStringAsync: vi.fn(async (_text: string) => true) }));
const viewerViewport = vi.hoisted(() => ({ width: 1280 }));
vi.mock('expo-clipboard', () => clipboard);
vi.mock('@legendapp/list/react-native', async importOriginal => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    // The host renderer has no measured recycler viewport; keep the real File rows.
    return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>() }).module;
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const { createCapturingFlatListMock } = await import('@/dev/testkit/mocks/virtualizedList');
    // The host renderer has no measured RN list viewport; real File code rows still render.
    return createReactNativeWebMock({ ...createCapturingFlatListMock({ renderItems: true }).module,
        useWindowDimensions: () => ({ width: viewerViewport.width, height: 900, scale: 1, fontScale: 1 }) });
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

const filePath = 'assets/logo-dark.svg';
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="60"><rect width="100" height="60" fill="black" /></svg>';
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
let transfer: ReturnType<typeof createSessionFileNativeTransferBoundary>;
let actionRequests: string[];
let readInputs: unknown[];
let scmDiff = '';
let portalBoundary: ReturnType<typeof installReactDomPortalBoundaryForTests>;
let viewerStatBytes: Uint8Array | null;
let oversizedViewerFile: boolean;
let settingsRequests: Array<{ method: string; status: number }>;
let accountSettings: ReturnType<typeof createAccountSettingsHttpBoundary>;
let settingsWrites: Array<{ expectedVersion: number; viewer: unknown }>;
// Compile and load the real runtime graph during collection, as the other composed File tests do.
await prepareSessionFilesViewTestkit();
const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
const { FilePagePluginViewerHeader } = await import('../file/FilePagePluginViewerHeader');
const { WorkspaceFileDetailsView } = await import('./WorkspaceFileDetailsView');
const { ImageWell } = await import('@/components/ui/media/ImageWell');
const { Modal, ModalProvider } = await import('@/modal');
const { PluginDetailsDestinationLaunchScope, createPluginDetailsDestinationSurfaceRenderer } = await import('@/components/appShell/panes/details/surfaces/pluginDetailsDestination');

function installedViewerProjection(platform: 'web' | 'ios' = 'web', relativePathPattern?: string, extensionDefault?: '.txt') {
    const installedPackagesById: Record<string, unknown> = {};
    const entriesById: Record<string, unknown> = {};
    for (let index = 1; index <= (extensionDefault ? 1 : 11); index += 1) {
        const suffix = String(index).padStart(2, '0');
        const pluginId = `com.external.viewer-${suffix}`;
        const occurrenceId = `${pluginId}#1`;
        const executionOrigin = { serverIdentityId: 'srv_svg_preview', materializationRef: {
            machineId: fixture.scope.machineId, materializationId: `${pluginId}-installed`, pluginId,
        } };
        const binding = normalizePluginUiDestinationBindingV1({ pluginId, destinationId: 'text-viewer',
            rendererId: 'text-renderer', container: 'detailsTab', target: { kind: 'project' }, instancePolicy: 'singleton' });
        if (!binding) throw new Error('External viewer fixture must have an admitted destination');
        // Viewer 01's plugin has its own name; the others are named like their viewer.
        installedPackagesById[pluginId] = { id: pluginId, displayName: index === 1 ? 'Plain Text Tools' : `External viewer ${suffix}`, version: '1.0.0',
            enabled: true, occurrenceId, source: { kind: 'path', locator: `/plugins/${pluginId}` },
            sourceCustody: { kind: 'development', registeredRootId: `${pluginId}-root` }, declaresContributionPoints: false };
        const viewerId = `openableContentViewer:${pluginId}:text`;
        entriesById[viewerId] = { id: viewerId, pluginId, occurrenceId, executionOrigin,
            contributionKind: 'openableContentViewer', descriptorId: 'text', identity: { pluginId, localId: 'text' },
            viewer: { contentClasses: ['text'], ...(relativePathPattern ? { relativePathPattern } : extensionDefault ? { extensions: [extensionDefault], defaultForExtensions: true } : { mimeTypes: ['text/plain'] }) }, destination: { pluginId, localId: 'text-viewer' } };
        const placementId = `surfacePlacement:${pluginId}:text-viewer`;
        entriesById[placementId] = { id: placementId, pluginId, occurrenceId, executionOrigin,
            contributionKind: 'surfacePlacement', descriptorId: 'text-viewer', binding, target: binding.target,
            renderer: { kind: 'declarative', contributionId: 'text-renderer', model: createPluginDeclarativeModelFixture({
                pluginId, localId: 'text-renderer', occurrenceId,
                document: { version: 1, root: { kind: 'text', text: `External viewer ${suffix} mounted` } },
            }) }, display: { developerFallback: `External viewer ${suffix}` },
            availability: { state: 'available', reason: 'available', diagnostics: [] } };
    }
    // This is the daemon wire boundary; matching, choice and mount normalization remain real.
    return normalizePluginUiProjection(PluginProjectionV2Schema.parse({ v: 2, generation: 1,
        installedPackagesById, actionsById: {}, familiesById: { pluginUi: { family: 'pluginUi', entriesById } } }), platform);
}

function InstalledViewerFileHost(props: Readonly<{ projection: PluginUiProjectionModel; platform: 'web' | 'ios'; formFactor: 'phone' | 'tablet'; initialView?: import('@/utils/url/sessionFileDeepLink').WorkspaceFileLinkView; launchTab?: import('@/components/appShell/panes/details/workspace/detailsWorkspaceTypes').DetailsTab;
    filePath?: string; breadcrumbRoot?: string; sessionId?: string;
}>) {
    const filePath = props.filePath ?? 'notes.txt';
    const pane = useAppPaneScope('project:installed-viewers');
    React.useEffect(() => {
        pane.openDetailsTab(props.launchTab ?? { key: `file:${filePath}`, kind: 'workspace-file',
            title: filePath.split('/').at(-1) ?? filePath, resource: { filePath } }, { intent: 'pinned' });
    }, [pane.openDetailsTab, props.launchTab, filePath]);
    const tab = pane.scopeState?.details.tabs.find(candidate => candidate.key === pane.scopeState?.details.activeTabKey);
    if (!tab) return null;
    const scope = { ...fixture.scope, kind: 'project' as const, workspaceRefId: 'project:installed-viewers' };
    const details: DetailsSurfaceRenderInputV1 = { tab, scope, region: 'details', active: true,
        descriptor: { surfaceId: tab.kind, resourceKey: tab.key, scope, region: 'details', status: 'available' },
        callbacks: { replaceTab: pane.replaceDetailsTab } };
    const renderer = createPluginDetailsDestinationSurfaceRenderer({ targetKind: 'project', projection: props.projection,
        mount: { ...fixture.scope, projectId: scope.workspaceRefId, platform: props.platform, formFactor: props.formFactor,
            projectionPhase: 'current', projectionInteractionEnabled: true } });
    return <SurfaceStateSizeProvider size={props.formFactor === 'phone' ? 'phone' : 'details'}><PluginDetailsDestinationLaunchScope>{renderer.canRender(details) ? renderer.render(details) : (
        <WorkspaceFileDetailsView targetKind="project" workspaceRefId={scope.workspaceRefId}
            scopeId="project:installed-viewers" scope={fixture.scope} filePath={filePath} breadcrumbRoot={props.breadcrumbRoot}
            sessionIdForAugmentation={props.sessionId ?? null} initialView={props.launchTab ? readWorkspaceFileLinkView(tab.resource) : props.initialView}
            openableContentViewer={{ targetKind: 'project', projection: props.projection, platform: props.platform,
                scopedLaunchFacts: { ...fixture.scope, interactionEnabled: true }, details }} />
    )}</PluginDetailsDestinationLaunchScope></SurfaceStateSizeProvider>;
}
beforeEach(async () => {
    standardCleanup();
    viewerViewport.width = 1280;
    clipboard.setStringAsync.mockClear();
    installBrowserClipboardBoundary(async text => { await clipboard.setStringAsync(text); });
    // jsdom supplies the web modal DOM; Node supplies real, fetchable Blob URLs.
    vi.stubGlobal('Blob', getVitestNodeBuiltin<typeof import('node:buffer')>('node:buffer').Blob);
    vi.stubGlobal('URL', getVitestNodeBuiltin<typeof import('node:url')>('node:url').URL);
    portalBoundary = installReactDomPortalBoundaryForTests();
    actionRequests = [];
    readInputs = [];
    scmDiff = '';
    viewerStatBytes = null;
    oversizedViewerFile = false;
    settingsRequests = [];
    settingsWrites = [];
    transfer = createSessionFileNativeTransferBoundary({ bytes: new TextEncoder().encode(svg), name: filePath });
    const settings = createAccountSettingsHttpBoundary({ serverUrl: 'https://session-file-views.test',
        initialAccounts: [{ accountId: 'alice', snapshot: { content: { t: 'plain', v: {} }, version: 0 } }] });
    accountSettings = settings;
    const read = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://session-file-views.test',
        serverIdentityId: 'srv_svg_preview', accountId: 'alice', machineId: 'm1', tokenEpoch: 0,
        actionId: 'daemon.filesystem.readFile', execute: input => {
            readInputs.push(input);
            return transfer.rpc({ targetId: 'm1',
                method: getActionSpec('daemon.filesystem.readFile').bindings!.rpcMethod!, payload: input });
        } });
    fixture = await createSessionFilesViewFixture({ serverIdentityId: 'srv_svg_preview', machineCarrierOrigin: transfer.origin,
        // Private requester admission needs current Account provenance, not the legacy Home token default.
        credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) },
        request: async (url, init) => {
            const settingsResponse = settings.handle(url, init);
            if (settingsResponse) {
                settingsRequests.push({ method: init?.method ?? 'GET', status: settingsResponse.status });
                if (init?.method === 'POST') {
                    const body = AccountSettingsV2UpdateRequestSchema.parse(JSON.parse(String(init.body)));
                    settingsWrites.push({ expectedVersion: body.expectedVersion,
                        viewer: body.content?.t === 'plain' ? body.content.v.workspaceFileViewerPreferencesV1 : null });
                }
                return settingsResponse;
            }
            const parsed = new URL(String(url));
            if (parsed.pathname.startsWith('/v1/actions/')) actionRequests.push(parsed.pathname);
            if (parsed.pathname === '/v1/machines/m1') return Response.json({ machine: read.machine });
            return await read.handle(parsed, init) ?? transfer.request(url, init);
        },
        rpc: request => request.method === 'scm.diff.file' ? { success: true, diff: scmDiff }
            : request.method === RPC_METHODS.STAT_FILE && viewerStatBytes
                ? { success: true, exists: true, kind: 'file', modifiedMs: 1, ...(oversizedViewerFile ? { sizeBytes: HARD_OPENABLE_CONTENT_MAX_BYTES_V1 + 1 }
                        : { sizeBytes: viewerStatBytes.byteLength, contentHash: bytesToHex(sha256(viewerStatBytes)) }) }
                : transfer.rpc(request) });
    fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, fileViewSnapshot());
});
afterEach(async () => { standardCleanup(); await fixture?.dispose(); portalBoundary?.restore(); vi.unstubAllGlobals(); });

/** The highlighted source is split into one text node per token. */
const withoutSpaces = (text: string) => text.replace(/\s+/g, '');

const choiceTestId = (id: string) => `file-menu-viewer:${id}`;
async function setFileMenuOpen(screen: Awaited<ReturnType<typeof fixture.render>>, open: boolean) {
    const trigger = 'file-details-header.menu.trigger';
    const isOpen = () => screen.findHostByTestId(trigger)?.props.accessibilityState?.expanded === true;
    if (isOpen() !== open) await screen.pressByTestIdAsync(trigger);
    await vi.waitFor(() => expect(isOpen()).toBe(open));
}
const openFileMenu = (screen: Awaited<ReturnType<typeof fixture.render>>) => setFileMenuOpen(screen, true);

describe('SVG File page preview dispatch', () => {
    it('opens explicitly requested raw source in View through the file launch without mounting its path viewer', async () => {
        let phase = 'raw file launch parsing';
        onTestFailed(() => console.error('Raw file launch failed during:', phase));
        const { WORKSPACE_ACTION_INPUT_SCHEMAS } = await import('@happier-dev/protocol/actions/workspaceActionFamily');
        const { buildWorkspaceFileLink, readWorkspaceFileLinkView } = await import('@/utils/url/sessionFileDeepLink');
        const { createSessionPaneDetailsTab } = await import('@/components/sessions/panes/url/sessionPaneUrlState');
        const { readProjectFileRouteTarget } = await import('@/components/projects/detail/projectRouteState');
        const source = 'Raw checkout source\n';
        viewerStatBytes = new TextEncoder().encode(source);
        transfer.setPayload(viewerStatBytes, 'notes.txt');
        const { file } = WORKSPACE_ACTION_INPUT_SCHEMAS['workspace.tabs.open'].parse({ file: {
            target: { kind: 'project', workspaceRefId: 'project:installed-viewers', serverId: fixture.scope.serverId,
                machineId: fixture.scope.machineId, rootPath: fixture.scope.rootPath },
            path: 'notes.txt', view: 'view', viewer: 'text' } });
        if (!file) throw new Error('Expected file input');
        const params = Object.fromEntries(new URL(buildWorkspaceFileLink(file), 'https://happier.test').searchParams);
        const launch = readProjectFileRouteTarget(params);
        if (!launch) throw new Error('Expected file launch');
        const tab = createSessionPaneDetailsTab(launch);
        if (!tab) throw new Error('Expected file tab');
        if (!tab.resource || typeof tab.resource !== 'object' || Array.isArray(tab.resource)) {
            throw new Error('Expected file resource');
        }
        const projection = installedViewerProjection('web', 'notes.txt');
        applyProjectAccountRowsFixture(fixture.storage, { workspaceRefs: [{ ...fixture.scope,
            id: 'project:installed-viewers', label: null, createdAtMs: 1, lastOpenedAtMs: null }] });
        const defaultTab = { ...tab, resource: { ...tab.resource, fileViewer: undefined } };
        phase = 'default contributed viewer mounting';
        const screen = await fixture.render(<ModalProvider><InstalledViewerFileHost projection={projection}
            platform="web" formFactor="tablet" launchTab={defaultTab} /></ModalProvider>);
        await flushHookEffects();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('External viewer 01 mounted'));
        phase = 'raw View admission over the mounted file';
        await screen.update(fixture.wrap(<ModalProvider><InstalledViewerFileHost projection={projection}
            platform="web" formFactor="tablet" launchTab={tab} /></ModalProvider>));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Raw checkout source'));
        expect(screen.getTextContent()).not.toContain('External viewer 01 mounted');
        expect(screen.findByTestId('file-edit-save')).toBeNull();
        phase = 'person selects Default through the Files viewer control';
        await openFileMenu(screen);
        await screen.pressByTestIdAsync(choiceTestId('builtin'));
        await openFileMenu(screen);
        expect(screen.findHostByTestId(choiceTestId('builtin'))?.props.accessibilityState)
            .toMatchObject({ checked: true });
        expect(screen.findByTestId(choiceTestId('text'))).toBeNull();
        expect(screen.getTextContent()).toContain('Raw checkout source');
        phase = 'person selects the contributed viewer through the Files viewer control';
        await screen.pressByTestIdAsync(choiceTestId('openableContentViewer:com.external.viewer-01:text'));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('External viewer 01 mounted'));
    });
    it('shows the file name above the selected plugin viewer', async () => {
        transfer.setPayload(new TextEncoder().encode('plain notes\n'), 'notes.txt');
        applyProjectAccountRowsFixture(fixture.storage, { workspaceRefs: [{ ...fixture.scope,
            id: 'project:installed-viewers', label: null, createdAtMs: 1, lastOpenedAtMs: null }] });
        const screen = await fixture.render(<ModalProvider>
            <InstalledViewerFileHost projection={installedViewerProjection('web', 'notes.txt')}
                platform="web" formFactor="tablet" />
        </ModalProvider>);
        try {
            await vi.waitFor(() => {
                expect(screen.getTextContent()).toContain('External viewer 01 mounted');
                expect(screen.findHostByTestId('file-details-header.title')?.props.children).toBe('notes.txt');
            });
        } finally { await screen.unmount(); }
    });

    it('selects, clears and refuses stale viewer preferences through the real Account Action CAS', async () => {
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { WorkspaceFileViewerPreferencesV1Schema } = await import('@happier-dev/protocol/account/settings/workspaceFileViewerPreferencesV1');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, authority: 'present_user' as const,
            serverId: fixture.scope.serverId, expectedAccountId: 'alice' };
        const selector = { kind: 'mime', value: ' Text/Plain ' };
        expect(await executor.execute('file.view.preference.set', {
            mutation: { kind: 'select', selector, viewer: { kind: 'builtin' } }, expectedSettingsVersion: 0,
        }, context)).toEqual({ ok: true, result: { status: 'applied', settingsVersion: 1 } });
        expect(WorkspaceFileViewerPreferencesV1Schema.parse(settingsWrites.at(-1)?.viewer)).toEqual({
            v: 1, selections: { 'mime:text/plain': { kind: 'builtin' } },
        });
        expect(await executor.execute('file.view.preference.set', {
            mutation: { kind: 'clear', selector }, expectedSettingsVersion: 0,
        }, context)).toMatchObject({ ok: false, errorCode: 'account_settings_mutation_conflict' });
        expect(settingsWrites).toHaveLength(1);
        expect(await executor.execute('file.view.preference.set', {
            mutation: { kind: 'clear', selector }, expectedSettingsVersion: 1,
        }, context)).toEqual({ ok: true, result: { status: 'applied', settingsVersion: 2 } });
        expect(WorkspaceFileViewerPreferencesV1Schema.parse(settingsWrites.at(-1)?.viewer)).toEqual({ v: 1, selections: {} });
    });

    it.each(['disabled', 'conflict'] as const)('leaves preferences and the delivered viewer unchanged when its preference Action is refused (%s)', async (refusal) => {
        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const accountScope = getActiveServerAccountScope();
        if (!accountScope) throw new Error('Viewer admission requires the restored Account');
        const raw = {
            actionsSettingsV1: { v: 1, actions: refusal === 'disabled' ? { 'file.view.preference.set': { enabled: false } } : {} },
            workspaceFileViewerPreferencesV1: { v: 1, selections: {
                'mime:text/plain': { kind: 'plugin', pluginId: 'com.external.viewer-11', contributionLocalId: 'text' },
            } },
        };
        await fixture.storage.getState().activateSettingsScope(accountScope);
        fixture.storage.getState().applySettingsForScope(accountScope, settingsParse({}), 0);
        viewerStatBytes = new TextEncoder().encode('plain notes\n');
        transfer.setPayload(viewerStatBytes, 'notes.txt');
        applyProjectAccountRowsFixture(fixture.storage, { workspaceRefs: [{ ...fixture.scope,
            id: 'project:installed-viewers', label: null, createdAtMs: 1, lastOpenedAtMs: null }] });
        const screen = await fixture.render(<ModalProvider><InstalledViewerFileHost projection={installedViewerProjection()} platform="web" formFactor="tablet" /></ModalProvider>);
        try {
            await openFileMenu(screen);
            await vi.waitFor(() => {
                const choice = screen.findHostByTestId(choiceTestId('openableContentViewer:com.external.viewer-11:text'));
                expect(choice).not.toBeNull();
                expect(choice?.props.accessibilityState?.disabled).not.toBe(true);
            });
            accountSettings.replaceAccountSettings('alice', { content: { t: 'plain', v: raw }, version: refusal === 'conflict' ? 18 : 17 });
            await act(async () => {
                fixture.storage.getState().applySettingsForScope(accountScope, settingsParse(raw), 17);
            });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('External viewer 11 mounted'));
            await openFileMenu(screen);
            await screen.pressByTestIdAsync(choiceTestId('builtin'));
            await flushHookEffects({ cycles: 4 });
            expect(settingsWrites).toEqual([]);
            expect(fixture.storage.getState().settings.workspaceFileViewerPreferencesV1).toEqual(raw.workspaceFileViewerPreferencesV1);
            expect(screen.getTextContent()).toContain('External viewer 11 mounted');
        } finally { await screen.unmount(); }
    });

    it('ignores unrelated accepted settings revisions while keeping viewer readiness and preferences fresh', async () => {
        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const { paneUiState } = await import('@/sync/domains/state/filePaneUiState');
        const { PluginSurfacePlacementHost } = await import('@/components/plugins/surfaces');
        const accountScope = getActiveServerAccountScope();
        if (!accountScope) throw new Error('Viewer locality requires the restored Account');
        await fixture.storage.getState().activateSettingsScope(accountScope);
        fixture.storage.getState().applySettingsForScope(accountScope, settingsParse({}), 0);
        viewerStatBytes = new TextEncoder().encode('plain notes\n');
        transfer.setPayload(viewerStatBytes, 'notes.txt');
        applyProjectAccountRowsFixture(fixture.storage, { workspaceRefs: [{ ...fixture.scope,
            id: 'project:installed-viewers', label: null, createdAtMs: 1, lastOpenedAtMs: null }] });
        let commits = 0;
        let panePublications = 0;
        const projection = installedViewerProjection();
        const screen = await fixture.render(<ModalProvider><React.Profiler id="file-viewer" onRender={() => { commits += 1; }}>
            <InstalledViewerFileHost projection={projection} platform="web" formFactor="tablet" />
        </React.Profiler></ModalProvider>);
        const unsubscribe = paneUiState.subscribe(() => { panePublications += 1; });
        const choiceId = choiceTestId('openableContentViewer:com.external.viewer-11:text');
        try {
            await openFileMenu(screen);
            await vi.waitFor(() => expect(screen.findByTestId(choiceId), screen.getTextContent()).not.toBeNull());
            await vi.waitFor(() => expect(screen.findByTestId(choiceId)?.props.disabled).not.toBe(true));
            await flushHookEffects({ cycles: 4 });
            commits = 0;
            panePublications = 0;
            for (let version = 1; version <= 16; version += 1) {
                await act(async () => {
                    fixture.storage.getState().applySettingsForScope(accountScope, settingsParse({
                        ...fixture.storage.getState().settings, analyticsOptOut: version % 2 === 1,
                    }), version);
                });
            }
            expect(fixture.storage.getState().settingsVersion).toBe(16);
            expect({ commits, panePublications }).toEqual({ commits: 0, panePublications: 0 });

            await act(async () => fixture.storage.getState().clearSettingsScope());
            await vi.waitFor(() => expect(screen.findByTestId(choiceId)?.props.disabled).toBe(true));
            await act(async () => fixture.storage.getState().activateSettingsScope(accountScope));
            await vi.waitFor(() => expect(screen.findByTestId(choiceId)?.props.disabled).not.toBe(true));
            const viewerSettings = {
                analyticsOptOut: false,
                workspaceFileViewerPreferencesV1: { v: 1, selections: {
                    'mime:text/plain': { kind: 'plugin', pluginId: 'com.external.viewer-11', contributionLocalId: 'text' },
                } },
            };
            await act(async () => {
                fixture.storage.getState().applySettingsForScope(accountScope, settingsParse({
                    ...fixture.storage.getState().settings, ...viewerSettings,
                }), 17);
            });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('External viewer 11 mounted'));
            expect(screen.findByType(PluginSurfacePlacementHost).props.placement.binding.destination).toEqual({
                pluginId: 'com.external.viewer-11', localId: 'text-viewer',
            });
            // The staged command outlives many revisions. Its CAS must use the latest admitted version,
            // not the version from the render that originally supplied the choice callback.
            // Serve the raw server snapshot, not its parsed runtime projection: the latter includes
            // derived/legacy settings that Sync must clean up before the one-shot viewer mutation.
            accountSettings.replaceAccountSettings('alice', { content: { t: 'plain', v: viewerSettings }, version: 17 });
            await openFileMenu(screen);
            await screen.pressByTestIdAsync(choiceTestId('builtin'));
            await vi.waitFor(() => expect(fixture.storage.getState().settingsVersion).toBe(18));
            expect(settingsRequests).toContainEqual({ method: 'POST', status: 200 });
            const builtinPreferences = {
                v: 1, selections: { 'mime:text/plain': { kind: 'builtin' } },
            };
            expect(settingsWrites).toEqual([{ expectedVersion: 17, viewer: builtinPreferences }]);
            expect(fixture.storage.getState().settings.workspaceFileViewerPreferencesV1).toEqual(builtinPreferences);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('plain notes'));
            expect(screen.getTextContent()).not.toContain('External viewer 11 mounted');
        } finally { unsubscribe(); await screen.unmount(); }
    });

    it('keeps the real File page and its recent files usable while device writes are refused and saves them after recovery', async () => {
        const { getPersistenceStorage } = await import('@/sync/domains/state/persistenceStorage');
        const { recentWorkspaceFilesState } = await import('@/sync/domains/state/filePaneUiState');
        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { recentWorkspaceFilesKey } = await import('@/sync/domains/workspaces/files/recentWorkspaceFiles');
        const { tryBuildWorkspaceCacheKey } = await import('@/sync/domains/workspaces/workspaceScope');
        const accountScope = getActiveServerAccountScope();
        const workspaceKey = tryBuildWorkspaceCacheKey(fixture.scope);
        if (!accountScope || !workspaceKey) throw new Error('File history requires an exact Account/workspace fixture');
        const recordKey = recentWorkspaceFilesKey(accountScope, workspaceKey);
        recentWorkspaceFilesState.set(workspaceKey, ['legacy-only.txt']);
        const deviceStorage = getPersistenceStorage();
        const set = deviceStorage.set.bind(deviceStorage);
        let refused = 0;
        let refuse = true;
        // MMKV is the physical persistence boundary; the File page, recorder and keyed owner stay real.
        const write = vi.spyOn(deviceStorage, 'set').mockImplementation((key, value) => {
            if (refuse && key.startsWith('ui-state:recent-workspace-files-v1:')) {
                refused += 1;
                throw new Error('Device history storage refused');
            }
            set(key, value);
        });
        const file = (path: string) => <ModalProvider><WorkspaceFileDetailsView scopeId="project:history-refusal"
            scope={fixture.scope} filePath={path} sessionIdForAugmentation={null} presentation="screen" /></ModalProvider>;
        let screen: Awaited<ReturnType<typeof fixture.render>> | undefined;
        try {
            screen = await fixture.render(file(filePath));
            await vi.waitFor(() => expect(refused).toBeGreaterThan(0));
            await screen.pressByTestIdAsync('file-details-view-mode:file');
            expect(withoutSpaces(screen.getTextContent())).toContain(withoutSpaces(svg));
            expect(recentWorkspaceFilesState.read(recordKey)).toEqual([filePath]);
            expect(recentWorkspaceFilesState.readStrict(recordKey)).toBeUndefined();
            expect(recentWorkspaceFilesState.read(workspaceKey)).toEqual(['legacy-only.txt']);

            refuse = false;
            const recoveredPath = 'assets/recovered.svg';
            transfer.setPayload(new TextEncoder().encode(svg), recoveredPath);
            await screen.update(fixture.wrap(file(recoveredPath)));
            await vi.waitFor(() => expect(recentWorkspaceFilesState.readStrict(recordKey)).toEqual([recoveredPath, filePath]));
            await screen.pressByTestIdAsync('file-details-view-mode:file');
            expect(withoutSpaces(screen.getTextContent())).toContain(withoutSpaces(svg));
            expect(recentWorkspaceFilesState.read(workspaceKey)).toEqual(['legacy-only.txt']);
        } finally { write.mockRestore(); await screen?.unmount(); }
    });

    it.each([
        { platform: 'web', formFactor: 'tablet' },
        { platform: 'web', formFactor: 'phone' },
        { platform: 'ios', formFactor: 'phone' },
    ] as const)('offers the installed external viewer through its private File holder into the real $platform/$formFactor destination mount', async ({ platform, formFactor }) => {
        viewerViewport.width = formFactor === 'phone' ? 390 : 1280;
        const checkOversize = platform === 'web' && formFactor === 'tablet';
        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const accountScope = getActiveServerAccountScope();
        if (!accountScope) throw new Error('Installed viewer fixture requires the restored Account');
        const editorSettings = { experiments: true,
            featureToggles: { 'scm.writeOperations': true, 'files.reviewComments': false,
                'files.diffSyntaxHighlighting': false, 'files.editor': true } };
        accountSettings.replaceAccountSettings('alice', { content: { t: 'plain', v: editorSettings }, version: 0 });
        await fixture.storage.getState().activateSettingsScope(accountScope);
        fixture.storage.getState().applySettingsForScope(accountScope, settingsParse(editorSettings), 0);
        // Openable content requires the daemon's byte-revision facts, not the cheap browsing stat.
        viewerStatBytes = new TextEncoder().encode('plain notes\n');
        transfer.setPayload(viewerStatBytes, 'notes.txt');
        applyProjectAccountRowsFixture(fixture.storage, { workspaceRefs: [{ ...fixture.scope,
            id: 'project:installed-viewers', label: null, createdAtMs: 1, lastOpenedAtMs: null }] });
        const screen = await fixture.render(<ModalProvider><InstalledViewerFileHost projection={installedViewerProjection(platform)} platform={platform} formFactor={formFactor} /></ModalProvider>);
        const firstChoice = 'openableContentViewer:com.external.viewer-01:text';
        const lastChoice = 'openableContentViewer:com.external.viewer-11:text';
        const openViewerChoices = () => openFileMenu(screen);
        try {
            await openViewerChoices();
            await vi.waitFor(() => expect(screen.findByTestId(choiceTestId(firstChoice)), screen.getTextContent()).not.toBeNull());
            expect(screen.findByTestId(`plugin-details-viewer-choice:${firstChoice}`)).toBeNull();
            // A real matching contribution beyond the old cap must be offered, not merely kept in a catalog.
            expect(screen.findByTestId(choiceTestId(lastChoice))).not.toBeNull();
            await vi.waitFor(() => expect(screen.findByTestId(choiceTestId(lastChoice))?.props.disabled).not.toBe(true));
            await screen.pressByTestIdAsync(choiceTestId(lastChoice));
            await vi.waitFor(() => expect(fixture.storage.getState().settings.workspaceFileViewerPreferencesV1,
                JSON.stringify({ settingsRequests, settingsVersion: fixture.storage.getState().settingsVersion,
                    settingsScope: fixture.storage.getState().settingsScope, text: screen.getTextContent() })).toMatchObject({
                v: 1, selections: { 'mime:text/plain': { kind: 'plugin', pluginId: 'com.external.viewer-11', contributionLocalId: 'text' } },
            }));
            expect(settingsRequests).toContainEqual({ method: 'POST', status: 200 });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('External viewer 11 mounted'));
            // Exercise the public host admission as well as the real File holder. A freshly returned
            // viewer can have a pending plugin-daemon connection while its independent file binding works.
            const { PluginSurfacePlacementHost } = await import('@/components/plugins/surfaces');
            const { createBoundPluginSurfaceController } = await import('@/components/plugins/surfaces/boundPluginSurfaceController');
            const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
            const readSelectedFile = async (connectionPending = false) => {
                const mounted = screen.findByType(PluginSurfacePlacementHost);
                const binding = mounted.props.binding.openableContent;
                const ref = mounted.props.launchInput;
                expect(binding.ref).toEqual(ref);
                const controller = createBoundPluginSurfaceController({
                    facts: {
                        pluginId: 'com.external.viewer-11', contributionId: 'text-viewer',
                        surfaceId: 'surfacePlacement:com.external.viewer-11:text-viewer',
                        placement: 'projectSurface', platform, ...fixture.scope,
                        occurrenceId: mounted.props.placement.occurrenceId,
                        executionOrigin: mounted.props.placement.executionOrigin,
                        accountLifetime: captureActiveServerAccountScopeLifetime(), interactionEnabled: true,
                        daemonInteractionEnabled: !connectionPending,
                        isDaemonConnectionPending: () => connectionPending,
                    },
                    binding: { openableContent: binding },
                });
                try {
                    const statResult = await controller.hostApi.handleRequest({
                        version: 1, requestId: 'selected-file-stat', surface: controller.surfaceContext,
                        method: 'statOpenableContent', payload: { ref },
                    });
                    const stat = OpenableContentStatResultV1Schema.parse(statResult);
                    if (stat.status !== 'ready') return stat;
                    return await controller.hostApi.handleRequest({
                        version: 1, requestId: 'selected-file-read', surface: controller.surfaceContext,
                        method: 'readOpenableContent', payload: { ref, expectedRevision: stat.revision, maxBytes: 256 * 1024 },
                    });
                } finally { controller.dispose(); }
            };
            expect(await readSelectedFile()).toMatchObject({ status: 'ready', content: { kind: 'utf8', text: 'plain notes\n' } });
            const { FilePageHeader } = await import('../file/FilePageHeader');
            if (checkOversize) {
                const priorReads = readInputs.length;
                oversizedViewerFile = true;
                expect(await readSelectedFile()).toEqual({ status: 'tooLarge', sizeBytes: HARD_OPENABLE_CONTENT_MAX_BYTES_V1 + 1 });
                expect(readInputs).toHaveLength(priorReads);
                expect(screen.findByType(FilePageHeader).props.menuActions).toContainEqual(
                    expect.objectContaining({ id: 'download', onSelect: expect.any(Function) }),
                );
                oversizedViewerFile = false;
            }
            const { FileEditorPanel } = await import('../file/editor/FileEditorPanel');
            await act(async () => { screen.findByType(FilePageHeader).props.edit.onPress(); });
            await vi.waitFor(() => expect(screen.findAllByType(FileEditorPanel), screen.getTextContent()).toHaveLength(1));
            await act(async () => { screen.findByType(FileEditorPanel).props.onReady?.(); });
            await vi.waitFor(() => expect(screen.findByType(FilePageHeader).props.edit.kind).toBe('done'));
            await act(async () => { screen.findByType(FilePageHeader).props.edit.onPress(); });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('External viewer 11 mounted'));
            expect(await readSelectedFile(true)).toMatchObject({ status: 'ready', content: { kind: 'utf8', text: 'plain notes\n' } });
            await openViewerChoices();
            expect(screen.findHostByTestId(choiceTestId(lastChoice))?.props.accessibilityState)
                .toMatchObject({ checked: true });
            const otherChoice = choiceTestId('openableContentViewer:com.external.viewer-10:text');
            await vi.waitFor(() => expect(screen.findByTestId(otherChoice), screen.getTextContent()).not.toBeNull());
            await screen.pressByTestIdAsync(otherChoice);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('External viewer 10 mounted'));
            await openViewerChoices();
            await screen.pressByTestIdAsync(choiceTestId('builtin'));
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('plain notes'));
            expect(screen.getTextContent()).not.toContain('External viewer 11 mounted');
            expect(settingsWrites.map(write => write.expectedVersion)).toEqual([0, 1, 2]);
            await openViewerChoices();
            expect(screen.findHostByTestId(choiceTestId('builtin'))?.props.accessibilityState)
                .toMatchObject({ checked: true });
        } finally { await screen.unmount(); }
    });



    it('shows the Project root and containing folders above a hosted file', async () => {
        applyProjectAccountRowsFixture(fixture.storage, { workspaceRefs: [{ ...fixture.scope,
            id: 'project:installed-viewers', label: null, createdAtMs: 1, lastOpenedAtMs: null }] });
        const path = 'suppliers/notes.txt';
        const screen = await fixture.render(<ModalProvider>
            <InstalledViewerFileHost projection={installedViewerProjection('web', path)} platform="web"
                formFactor="tablet" filePath={path} breadcrumbRoot="shop" />
        </ModalProvider>);
        try {
            await vi.waitFor(() => expect(screen.findByType(FilePagePluginViewerHeader)).toBeDefined());
            const breadcrumb = screen.findHostByTestId('file-details-dir');
            expect(breadcrumb).not.toBeNull();
            expect(screen.getTextContent(breadcrumb!)).toMatch(/shop.*suppliers/);
        } finally { await screen.unmount(); }
    });

    it('uses the size the hosted viewer learns and omits the fact before it is known', async () => {
        viewerStatBytes = new Uint8Array(31 * 1024).fill(65);
        transfer.setPayload(viewerStatBytes, 'notes.txt');
        const { formatFilePageBytes } = await import('../file/FilePageStates');
        const expectedSize = formatFilePageBytes(viewerStatBytes.byteLength);
        const accountScope = (await import('@/sync/domains/scope/activeServerAccountScope')).getActiveServerAccountScope();
        if (!accountScope) throw new Error('Viewer admission requires the restored Account');
        await fixture.storage.getState().activateSettingsScope(accountScope);
        applyProjectAccountRowsFixture(fixture.storage, { workspaceRefs: [{ ...fixture.scope,
            id: 'project:installed-viewers', label: null, createdAtMs: 1, lastOpenedAtMs: null }] });
        const screen = await fixture.render(<ModalProvider>
            <InstalledViewerFileHost projection={installedViewerProjection('web', undefined, '.txt')}
                platform="web" formFactor="tablet" />
        </ModalProvider>);
        try {
            await vi.waitFor(() => expect(screen.findByType(FilePagePluginViewerHeader)).toBeDefined());
            const getFacts = () => screen.getTextContent();
            expect(getFacts()).not.toContain(expectedSize);
            const { PluginSurfacePlacementHost } = await import('@/components/plugins/surfaces');
            const binding = screen.findByType(PluginSurfacePlacementHost).props.binding?.openableContent;
            if (!binding) throw new Error('Expected the mounted viewer to hold an openable file');
            await act(async () => {
                expect(await binding.stat()).toMatchObject({ status: 'ready', sizeBytes: viewerStatBytes?.byteLength });
            });
            const priorReads = readInputs.length;
            await flushHookEffects({ cycles: 4 });
            await vi.waitFor(() => expect(getFacts()).toContain(expectedSize));
            expect(readInputs).toHaveLength(priorReads);
        } finally { await screen.unmount(); }
    });

    it('shows the agent writing the hosted file, then the settled agent and age', async () => {
        applyProjectAccountRowsFixture(fixture.storage, { workspaceRefs: [{ ...fixture.scope,
            id: 'project:installed-viewers', label: null, createdAtMs: 1, lastOpenedAtMs: null }] });
        const path = 'suppliers/notes.txt';
        const now = Date.now();
        const writing = createToolCallMessageFixture({ id: 'writing-hosted-file', createdAt: now,
            tool: { id: 'writing-hosted-file', name: 'Patch', state: 'running',
                input: { changes: [{ path: `${fixture.scope.rootPath}/${path}`, kind: { type: 'update' },
                    diff: '@@ -1 +1 @@\n-before\n+after' }] },
                createdAt: now, startedAt: now, completedAt: null, description: null } });
        const session = { ...fixture.session, active: true, activeAt: now, thinking: true, thinkingAt: now,
            latestTurnId: 'hosted-file-turn', latestTurnStatus: 'in_progress' as const };
        fixture.storage.getState().applySessions([session]);
        const putMessages = (messages: readonly ReturnType<typeof createToolCallMessageFixture>[], messagesVersion: number) => {
            fixture.storage.setState({ sessionMessages: { [session.id]: createSessionMessagesFixture({
                messagesById: Object.fromEntries(messages.map(message => [message.id, message])),
                messageIdsOldestFirst: messages.map(message => message.id), isLoaded: true, messagesVersion,
            }) } });
        };
        putMessages([writing], 1);
        const screen = await fixture.render(<ModalProvider>
            <InstalledViewerFileHost projection={installedViewerProjection('web', path)} platform="web"
                formFactor="tablet" filePath={path} sessionId={session.id} />
        </ModalProvider>);
        try {
            await vi.waitFor(() => expect(screen.findByType(FilePagePluginViewerHeader)).toBeDefined());
            const completed = createToolCallMessageFixture({ id: 'finished-hosted-file', createdAt: now,
                tool: { name: 'Diff', state: 'completed', createdAt: now - 1, startedAt: now - 1,
                    completedAt: now, description: null, result: { status: 'completed' },
                    input: { files: [{ file_path: path, oldText: 'before', newText: 'after',
                        unified_diff: '@@ -1 +1 @@\n-before\n+after' }],
                        _happier: { v: 2, protocol: 'codex', provider: 'codex', rawToolName: 'CodexDiff',
                            canonicalToolName: 'Diff', sessionChangeScope: 'turn', turnId: session.latestTurnId,
                            sessionId: session.id, source: 'provider_native', confidence: 'exact',
                            turnStatus: 'completed', seqRange: { startSeqInclusive: 1, endSeqInclusive: 2 } } } } });
            const { t } = await import('@/text');
            await act(async () => {
                putMessages([writing, completed], 2);
            });
            await flushHookEffects({ cycles: 4 });
            expect.soft(screen.findHostByTestId('file-page-writing')).not.toBeNull();
            expect(screen.findHostByTestId('file-page-attribution')).toBeNull();
            await act(async () => {
                fixture.storage.getState().applySessions([{ ...session, active: false, thinking: false, latestTurnStatus: 'completed' }]);
            });
            await vi.waitFor(() => {
                const attribution = screen.findHostByTestId('file-page-attribution');
                expect(attribution).not.toBeNull();
                expect(screen.getTextContent(attribution!)).toBe(t('files.pane.page.updatedByJustNow', { agent: 'Codex' }));
                expect(screen.findHostByTestId('file-page-writing')).toBeNull();
            });
        } finally { await screen.unmount(); }
    });

    it('keeps Download and Open in Default App for a document preview on the desktop host', async () => {
        const { FilePageHeader } = await import('../file/FilePageHeader');
        const { FilePagePluginViewerHeader } = await import('../file/FilePagePluginViewerHeader');
        const { createDesktopSecureStorageBoundary } = await import('@/dev/testkit/mocks/desktopSecureStorage');
        const bridge = createDesktopSecureStorageBoundary();
        // Install the IPC boundary only while rendering the header; the Files mount above uses its own Account transport.
        const originalHost = Object.getOwnPropertyDescriptor(globalThis, '__TAURI_INTERNALS__');
        Object.defineProperty(globalThis, '__TAURI_INTERNALS__', { configurable: true, value: bridge });
        let screen: Awaited<ReturnType<typeof fixture.render>> | undefined;
        try {
            screen = await fixture.render(<FilePagePluginViewerHeader scope={fixture.scope}
                filePath="report.docx" targetKind="project" />);
            const menu = screen.findByType(FilePageHeader).props.menuActions;
            const handoffs = menu.filter((item: { id: string; disabled?: boolean }) => !item.disabled
                && (item.id === 'download' || item.id === 'openInDefaultApp'));
            expect(handoffs.map((item: { id: string }) => item.id)).toEqual(['download', 'openInDefaultApp']);
        } finally {
            try {
                await screen?.unmount();
            } finally {
                if (originalHost) Object.defineProperty(globalThis, '__TAURI_INTERNALS__', originalHost);
                else Reflect.deleteProperty(globalThis, '__TAURI_INTERNALS__');
            }
        }
    });

    it('names a viewer by its plugin display name, and says nothing more when that repeats the viewer, never its id', async () => {
        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const accountScope = getActiveServerAccountScope();
        if (!accountScope) throw new Error('Installed viewer fixture requires the restored Account');
        await fixture.storage.getState().activateSettingsScope(accountScope);
        fixture.storage.getState().applySettingsForScope(accountScope, settingsParse({}), 0);
        viewerStatBytes = new TextEncoder().encode('plain notes\n');
        transfer.setPayload(viewerStatBytes, 'notes.txt');
        applyProjectAccountRowsFixture(fixture.storage, { workspaceRefs: [{ ...fixture.scope,
            id: 'project:installed-viewers', label: null, createdAtMs: 1, lastOpenedAtMs: null }] });
        const screen = await fixture.render(<ModalProvider><InstalledViewerFileHost projection={installedViewerProjection()} platform="web" formFactor="tablet" /></ModalProvider>);
        const viewerRowText = (suffix: string) => screen.getTextContent(
            screen.findHostByTestId(choiceTestId(`openableContentViewer:com.external.viewer-${suffix}:text`))!,
        );
        try {
            await openFileMenu(screen);
            await vi.waitFor(() => expect(viewerRowText('01')).toBe('External viewer 01 Plain Text Tools'));
            expect(viewerRowText('02')).toBe('External viewer 02');
            expect(viewerRowText('11')).toBe('External viewer 11');
        } finally { await screen.unmount(); }
    });

    it('mentions the file in the one mounted composer through its real transaction owner', async () => {
        const { createExistingSessionComposerDocumentOwner } = await import('@/components/sessions/composer/existingSessionComposerDocumentOwner');
        const { projectComposerDocumentSnapshot } = await import('@/components/sessions/composer/composerSnapshotProjection');
        const { registerSessionComposerPresentationTarget } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
        const { FilePageHeader } = await import('../file/FilePageHeader');
        const { ComposerEntityDropTarget } = await import('@/components/sessions/composer/ComposerEntityDropTarget');
        const scope = { serverId: fixture.scope.serverId, accountId: 'alice' };
        const ref = { kind: 'session' as const, sessionId: fixture.session.id };
        const document = createExistingSessionComposerDocumentOwner({ scope, ref });
        document.replaceDocument({ text: 'Explain', structuredInputMentions: [], composerAttachments: [] });
        let unregister = () => {};
        try {
            await act(async () => {
                unregister = registerSessionComposerPresentationTarget({ serverId: scope.serverId, sessionId: ref.sessionId }, {
                    readRevision: () => document.read().revision,
                    readScope: () => scope,
                    readSnapshot: () => projectComposerDocumentSnapshot({ owner: document, attachmentCatalog: { entriesById: null },
                        presentation: { layout: 'wrap', focused: false, editable: true, submittable: true, submitting: false, running: false } }),
                    replace: (text, revision) => revision === document.read().revision
                        ? document.replaceDocument({ ...document.read().document, text }) : document.read().revision,
                    commitDocument: ({ expectedRevision, mutation }) => document.apply(expectedRevision, mutation),
                });
            });
            const screen = await fixture.render(<ModalProvider>
                <WorkspaceFileDetailsView targetKind="session" scopeId="session:share" scope={fixture.scope}
                    filePath={filePath} sessionIdForAugmentation={fixture.session.id} />
                <ComposerEntityDropTarget id="file-share-composer" scope={scope} refValue={ref} bounds={() => null}
                    inputRef={{ current: null }} presented editable fileScope={fixture.scope} kinds={['file']} />
            </ModalProvider>);
            await vi.waitFor(() => expect(screen.findAllByType(ImageWell)).toHaveLength(1));
            await flushHookEffects({ cycles: 4 });
            const attach = screen.findByType(FilePageHeader).props.menuActions.find((item: { id: string }) => item.id === 'mentionInComposer');
            expect(attach).toBeDefined();
            // The one composer there is needs no choice.
            await act(async () => { await attach.onSelect(); });
            expect(document.read().document.text).toContain('Explain');
            expect(document.read().document.text).toContain('logo-dark.svg');
            expect(document.read().document.structuredInputMentions).toHaveLength(1);
            await screen.unmount();
        } finally { unregister(); }
    });

    it.each([390, 1280])('opens binary bytes from the quiet card link and switches viewers in the file menu (%s px)', async width => {
        viewerViewport.width = width;
        const binaryPath = 'opaque.bin';
        const text = 'misclassified source text\n';
        fixture.storage.getState().applySettingsLocal({ filesEditorWebMonacoEnabled: true,
            featureToggles: { ...fixture.storage.getState().settings.featureToggles, 'files.editor': true } });
        transfer.setPayload(new TextEncoder().encode(text), binaryPath);
        fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, fileViewSnapshot({
            entries: [{ path: binaryPath, kind: 'modified', includeStatus: 'unmodified', pendingStatus: 'modified',
                hasIncludedDelta: false, hasPendingDelta: true, previousPath: null,
                stats: { pendingAdded: 0, pendingRemoved: 0, includedAdded: 0, includedRemoved: 0, isBinary: true } }],
        }));
        const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
        const target = { ...fixture.scope, kind: 'project' as const, workspaceRefId: 'project:text-preview' };
        const host = {
            targetKind: 'project' as const, projection: EMPTY_PLUGIN_UI_PROJECTION, platform: 'web' as const,
            scopedLaunchFacts: { ...fixture.scope, interactionEnabled: true },
            details: {
                tab: { key: `file:${binaryPath}`, kind: 'workspace-file', title: binaryPath,
                    resource: { filePath: binaryPath }, isPreview: true, isPinned: false },
                descriptor: { surfaceId: 'workspace-file', resourceKey: `file:${binaryPath}`, scope: target,
                    region: 'details', status: 'available' },
                scope: target, region: 'details', active: true, callbacks: {},
            },
        } satisfies import('./WorkspaceFileDetailsView').WorkspaceFileOpenableContentViewerHost;
        const screen = await fixture.render(<ModalProvider>
            <SurfaceStateSizeProvider size={width === 390 ? 'phone' : 'details'}>
                <WorkspaceFileDetailsView scopeId="project:text-preview" scope={fixture.scope} filePath={binaryPath}
                    sessionIdForAugmentation={null} openableContentViewer={host} />
            </SurfaceStateSizeProvider>
        </ModalProvider>);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('file-viewer-body-identity-learn-more')).not.toBeNull());
            await flushHookEffects({ cycles: 4 });
            expect(readInputs).toEqual([]);
            expect(screen.findByTestId('plugin-details-viewer-choice:text')).toBeNull();
            await openFileMenu(screen);
            expect(screen.findHostByTestId(choiceTestId('builtin'))?.props.accessibilityState)
                .toMatchObject({ checked: true });
            expect(screen.findByTestId(choiceTestId('text'))).not.toBeNull();
            await setFileMenuOpen(screen, false);
            await screen.pressByTestIdAsync('file-viewer-body-identity-learn-more');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(text.trim()));
            expect(screen.findByTestId('file-viewer-body-identity')).toBeNull();
            const { FilePageHeader } = await import('../file/FilePageHeader');
            expect(screen.findByType(FilePageHeader).props.fileEditorEnabled).toBe(false);
            expect(readInputs).toContainEqual(expect.objectContaining({ path: '/workspace/opaque.bin' }));
            await openFileMenu(screen);
            expect(screen.findHostByTestId(choiceTestId('text'))?.props.accessibilityState)
                .toMatchObject({ checked: true });
            await screen.pressByTestIdAsync(choiceTestId('builtin'));
            await vi.waitFor(() => expect(screen.findByTestId('file-viewer-body-identity'), screen.getTextContent()).not.toBeNull());
            await openFileMenu(screen);
            await screen.pressByTestIdAsync(choiceTestId('text'));
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(text.trim()));
        } finally { await screen.unmount(); }
    });

    it.each([false, true])('offers Open Changes only when the shown scope has changes for the file (changed %s)', async (changed) => {
        const textPath = 'notes.txt';
        transfer.setPayload(new TextEncoder().encode('plain notes\n'), textPath);
        if (changed) {
            scmDiff = 'diff --git a/notes.txt b/notes.txt\n@@ -1 +1 @@\n-old notes\n+plain notes\n';
            fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, fileViewSnapshot({
                entries: [{ path: textPath, kind: 'modified', includeStatus: 'unmodified', pendingStatus: 'modified',
                    hasIncludedDelta: false, hasPendingDelta: true, previousPath: null,
                    stats: { pendingAdded: 1, pendingRemoved: 1, includedAdded: 0, includedRemoved: 0, isBinary: false } }],
            }));
        }
        const onOpenChanges = vi.fn();
        const screen = await fixture.render(<ModalProvider>
            <WorkspaceFileDetailsView scopeId="workspace:open-changes" scope={fixture.scope} filePath={textPath}
                sessionIdForAugmentation={null} onOpenChanges={onOpenChanges} />
        </ModalProvider>);
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('plain notes'));
            await flushHookEffects({ cycles: 4 });
            const { FilePageHeader } = await import('../file/FilePageHeader');
            const ids = () => screen.findByType(FilePageHeader).props.menuActions.map((item: { id: string }) => item.id);
            // The same predicate as Discard all changes in this file: the two appear and disappear together.
            if (changed) await vi.waitFor(() => expect(ids()).toContain('discard'));
            expect(ids().includes('openChanges')).toBe(changed);
            expect(ids().includes('discard')).toBe(changed);
        } finally { await screen.unmount(); }
    });

    it.each([390, 1280])('omits viewer choices for a text file with only one view (%s px)', async width => {
        viewerViewport.width = width;
        const textPath = 'notes.txt';
        const text = 'plain notes\n';
        transfer.setPayload(new TextEncoder().encode(text), textPath);
        const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
        const target = { ...fixture.scope, kind: 'project' as const, workspaceRefId: 'project:text-notes' };
        const host = {
            targetKind: 'project' as const, projection: EMPTY_PLUGIN_UI_PROJECTION, platform: 'web' as const,
            scopedLaunchFacts: { ...fixture.scope, interactionEnabled: true },
            details: {
                tab: { key: `file:${textPath}`, kind: 'workspace-file', title: textPath,
                    resource: { filePath: textPath }, isPreview: true, isPinned: false },
                descriptor: { surfaceId: 'workspace-file', resourceKey: `file:${textPath}`, scope: target,
                    region: 'details', status: 'available' },
                scope: target, region: 'details', active: true, callbacks: {},
            },
        } satisfies import('./WorkspaceFileDetailsView').WorkspaceFileOpenableContentViewerHost;
        const screen = await fixture.render(<ModalProvider>
            <SurfaceStateSizeProvider size={width === 390 ? 'phone' : 'details'}>
                <WorkspaceFileDetailsView scopeId="project:text-notes" scope={fixture.scope} filePath={textPath}
                    sessionIdForAugmentation={null} openableContentViewer={host} />
            </SurfaceStateSizeProvider>
        </ModalProvider>);
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(text.trim()));
            await flushHookEffects({ cycles: 4 });
            await openFileMenu(screen);
            expect(screen.findByTestId(choiceTestId('builtin'))).toBeNull();
            expect(screen.findByTestId(choiceTestId('text'))).toBeNull();
            await setFileMenuOpen(screen, false);
            // ⋯ › Info opens the facts of this file (the text's encoding facts are an object, not a name).
            const { FilePageHeader } = await import('../file/FilePageHeader');
            const info = screen.findByType(FilePageHeader).props.menuActions.find((item: { id: string }) => item.id === 'info');
            await act(async () => { await info.onSelect(); });
            await vi.waitFor(() => expect(screen.findByTestId('file-info-dialog')).not.toBeNull());
            expect(screen.findByTestId('file-info-lines')).not.toBeNull();
            await act(async () => Modal.hideAll());
        } finally { await screen.unmount(); }
    });

    it.each([390, 1280])('keeps an unavailable saved viewer visible and disabled in the file menu (%s px)', async width => {
        viewerViewport.width = width;
        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
        const accountScope = getActiveServerAccountScope();
        if (!accountScope) throw new Error('Viewer admission requires the restored Account');
        await fixture.storage.getState().activateSettingsScope(accountScope);
        fixture.storage.getState().applySettingsForScope(accountScope, settingsParse({
            workspaceFileViewerPreferencesV1: { v: 1, selections: {
                'mime:text/plain': { kind: 'plugin', pluginId: 'com.external.removed', contributionLocalId: 'text' },
            } },
        }), 1);
        viewerStatBytes = new TextEncoder().encode('plain notes\n');
        transfer.setPayload(viewerStatBytes, 'notes.txt');
        const screen = await fixture.render(<ModalProvider>
            <InstalledViewerFileHost projection={EMPTY_PLUGIN_UI_PROJECTION} platform="web"
                formFactor={width === 390 ? 'phone' : 'tablet'} />
        </ModalProvider>);
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('plain notes'));
            await openFileMenu(screen);
            const unavailableId = choiceTestId('unavailable:com.external.removed:text');
            const { t } = await import('@/text');
            await vi.waitFor(() => {
                const unavailable = screen.findHostByTestId(unavailableId);
                expect(unavailable?.props.accessibilityState).toMatchObject({ disabled: true });
                expect(screen.getTextContent(unavailable!)).toContain(t('common.unavailable'));
            });
            expect(screen.findHostByTestId(choiceTestId('builtin'))?.props.accessibilityState)
                .toMatchObject({ checked: true });
        } finally { await screen.unmount(); }
    });

    it.each([null, 's1'])('keeps the Project link and publication source with augmentation %s', async (augmentation) => {
        applyProjectAccountRowsFixture(fixture.storage, { workspaceRefs: [{ ...fixture.scope, id: 'project-svg', label: null,
            createdAtMs: 1, lastOpenedAtMs: null }] });
        const screen = await fixture.render(<ModalProvider>
            <WorkspaceFileDetailsView scopeId="project:svg-preview" targetKind="project" workspaceRefId="project-svg"
                scope={fixture.scope} filePath={filePath} sessionIdForAugmentation={augmentation} />
        </ModalProvider>);
        try {
            await vi.waitFor(() => expect(screen.findAllByType(ImageWell)).toHaveLength(1));
            const { FilePageHeader } = await import('../file/FilePageHeader');
            const ids = screen.findByType(FilePageHeader).props.menuActions.map((item: { id: string }) => item.id);
            expect(ids).toEqual(expect.arrayContaining(['copyLink', 'info', 'background', 'saveAsArtifact']));
            await act(async () => { await screen.findByType(FilePageHeader).props.menuActions.find((item: { id: string }) => item.id === 'saveAsArtifact').onSelect(); });
            const { SaveFileAsArtifactDialog } = await import('../file/SaveFileAsArtifactDialog');
            const dialog = screen.findByType(SaveFileAsArtifactDialog);
            expect(dialog.props.source).toMatchObject({ sourceSessionId: null,
                sourceWorkspace: { machineId: fixture.scope.machineId, rootPath: fixture.scope.rootPath } });
            expect(dialog.props.onOpenArtifact).toEqual(expect.any(Function));
            await vi.waitFor(() => expect(screen.findByTestId('save-as-artifact-save')?.props.disabled).toBe(false));
            await act(async () => Modal.hideAll());
            await flushHookEffects({ cycles: 4 });
            const menu = screen.findByType(FilePageHeader).props.menuActions;
            const alerts = vi.spyOn(Modal, 'alert');
            await act(async () => { await menu.find((item: { id: string }) => item.id === 'copyLink').onSelect(); });
            const { buildWorkspaceFileLink } = await import('@/utils/url/sessionFileDeepLink');
            expect(clipboard.setStringAsync.mock.calls.at(-1)?.[0], JSON.stringify({ ui: screen.getTextContent(), alerts: alerts.mock.calls })).toBe(buildWorkspaceFileLink({
                target: { kind: 'project', workspaceRefId: 'project-svg', ...fixture.scope }, path: filePath,
            }));
            await act(async () => { await menu.find((item: { id: string }) => item.id === 'copyPath').onSelect({ altKey: true }); });
            expect(clipboard.setStringAsync).toHaveBeenLastCalledWith(`/workspace/${filePath}`);
        } finally { await screen.unmount(); }
    });

    it.each(['saveAsArtifact', 'share'])('shares nothing when the file was replaced after its viewer opened it, says why and opens the newest version (%s)', async rowId => {
        const bytes = new TextEncoder().encode('opened version');
        const onOpenLatest = vi.fn();
        const { FilePagePluginViewerHeader } = await import('../file/FilePagePluginViewerHeader');
        const { FilePageHeader } = await import('../file/FilePageHeader');
        const screen = await fixture.render(<ModalProvider>
            <FilePagePluginViewerHeader scope={fixture.scope} filePath={filePath} targetKind="project" onOpenLatest={onOpenLatest}
                readOpenedEdition={() => ({ bytes, sha256: bytesToHex(sha256(bytes)), mimeType: 'image/svg+xml' })} />
        </ModalProvider>);
        try {
            const share = () => screen.findByType(FilePageHeader).props.menuActions.find((item: { id: string }) => item.id === rowId);
            await vi.waitFor(() => expect(share()).toBeDefined());
            await act(async () => { await share().onSelect(); });
            await vi.waitFor(() => expect(screen.findByTestId('save-as-artifact-save')?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync('save-as-artifact-save');
            await vi.waitFor(() => expect(screen.findByTestId('save-as-artifact-source-changed')).not.toBeNull());
            expect(screen.findByTestId('save-as-artifact-save')).toBeNull();
            expect(actionRequests.filter(path => path.includes('artifacts'))).toEqual([]);
            await screen.pressByTestIdAsync('save-as-artifact-open-latest');
            expect(onOpenLatest).toHaveBeenCalledOnce();
        } finally { await screen.unmount(); }
    });

    it.each(['assets/logo-dark.svg', 'docs/page.html'])('offers Find for the source, not for a preview that has no text to search (%s)', async path => {
        const screen = await fixture.render(<ModalProvider>
            <WorkspaceFileDetailsView scopeId="project:preview-find" scope={fixture.scope} filePath={path} sessionIdForAugmentation={null} />
        </ModalProvider>);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('file-details-view-mode:file')).not.toBeNull());
            await screen.pressByTestIdAsync('file-details-view-mode:file');
            await vi.waitFor(() => expect(withoutSpaces(screen.getTextContent())).toContain(withoutSpaces(svg)));
            expect(screen.findByTestId('file-header-find')).not.toBeNull();
            await screen.pressByTestIdAsync('file-details-view-mode:markdown');
            await vi.waitFor(() => expect(withoutSpaces(screen.getTextContent())).not.toContain(withoutSpaces(svg)));
            expect(screen.findByTestId('file-header-find')).toBeNull();
        } finally { await screen.unmount(); }
    });

    it('opens held XML in the image Preview, switches to Source and back, then opens those held bytes in the stage', async () => {
        const screen = await fixture.render(<ModalProvider>
            <WorkspaceFileDetailsView scopeId="project:svg-preview" scope={fixture.scope} filePath={filePath} sessionIdForAugmentation={null} />
        </ModalProvider>);
        try {
            await vi.waitFor(() => expect({ actionRequests, readInputs }).toMatchObject({
                actionRequests: expect.arrayContaining(['/v1/actions/daemon.filesystem.readFile']),
                readInputs: expect.arrayContaining([expect.objectContaining({ path: '/workspace/assets/logo-dark.svg' })]),
            }));
            // An SVG renders as an image (PROGRAM D-F1): Preview is the default view and Source is one tap away.
            await vi.waitFor(() => expect(screen.findAllByType(ImageWell)).toHaveLength(1));
            // Its facts say what the picture is, never how many lines its XML has (lab FV4s "646 × 854 · SVG · 8.5 KB").
            const { FilePageHeader } = await import('../file/FilePageHeader');
            const facts = () => (screen.findByType(FilePageHeader).props.summaryFacts ?? []) as readonly string[];
            expect(facts()).toContain('SVG image');
            expect(facts().some((fact) => /line/i.test(fact))).toBe(false);
            await screen.pressByTestIdAsync('file-details-view-mode:file');
            expect(screen.findAllByType(ImageWell)).toHaveLength(0);
            expect(withoutSpaces(screen.getTextContent())).toContain(withoutSpaces(svg));
            await screen.pressByTestIdAsync('file-details-view-mode:markdown');
            expect(screen.findAllByType(ImageWell)).toHaveLength(1);
            const previewUri = screen.findByTestId('file-viewer-body-picture')!.props.source.uri as string;
            expect(previewUri).toMatch(/^blob:/);
            expect(await (await fetch(previewUri)).text()).toBe(svg);
            expect(transfer.prepares).toHaveLength(0);

            await screen.pressByTestIdAsync('file-details-view-mode:file');
            expect(screen.findAllByType(ImageWell)).toHaveLength(0);
            expect(withoutSpaces(screen.getTextContent())).toContain(withoutSpaces(svg));
            await screen.pressByTestIdAsync('file-details-view-mode:markdown');
            await screen.pressByTestIdAsync('file-viewer-body-open');
            await vi.waitFor(() => expect(screen.findByTestId('media-stage-image')).not.toBeNull());
            const stageUri = screen.findByTestId('media-stage-image')!.props.source.uri as string;
            expect(stageUri).toMatch(/^blob:/);
            expect(await (await fetch(stageUri)).text()).toBe(svg);
            // File SVG is already read text: expansion must not start a binary file acquisition.
            expect(transfer.prepares).toHaveLength(0);

            await act(async () => Modal.hideAll());
            await screen.pressByTestIdAsync('file-details-view-mode:file');
            const updatedSvg = svg.replace('black', 'white');
            transfer.setPayload(new TextEncoder().encode(updatedSvg), filePath);
            // A changed working-tree entry publishes a refresh; timestamp-only equivalent snapshots are suppressed.
            await act(async () => fixture.storage.getState().updateWorkspaceScmSnapshot(fixture.scope, fileViewSnapshot({ fetchedAt: 2,
                entries: [{ path: filePath, kind: 'modified', includeStatus: 'unmodified', pendingStatus: 'modified',
                    hasIncludedDelta: false, hasPendingDelta: true, previousPath: null,
                    stats: { pendingAdded: 1, pendingRemoved: 1, includedAdded: 0, includedRemoved: 0, isBinary: false } }],
            })));
            await vi.waitFor(() => expect(withoutSpaces(screen.getTextContent())).toContain(withoutSpaces(updatedSvg)));
            await screen.pressByTestIdAsync('file-details-view-mode:markdown');
            await screen.pressByTestIdAsync('file-viewer-body-open');
            await vi.waitFor(() => expect(screen.findByTestId('media-stage-image')).not.toBeNull());
            const updatedStageUri = screen.findByTestId('media-stage-image')!.props.source.uri as string;
            expect(await (await fetch(updatedStageUri)).text()).toBe(updatedSvg);
            expect(transfer.prepares).toHaveLength(0);
        } finally { await act(async () => { await screen.unmount(); }); }
    });
});
