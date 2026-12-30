import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { databaseActionMetadata } from '@happier-dev/protocol/actions/databaseActionMetadata';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { BrowserOpenViewCommandV1Schema } from '@happier-dev/protocol/browser/control/v1';
import {
    DATABASE_CAPTURE_CLEAR_ACTION_ID_V1,
    DATABASE_CAPTURE_RESOURCE_REF_V1,
    DATABASE_CAPTURE_STATUS_ACTION_ID_V1,
    DatabaseCaptureClearInputV1Schema,
    DatabaseCaptureSourceV1Schema,
} from '@happier-dev/database-protocol';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import type { LocalServiceLaunchTargetV1 } from '@happier-dev/protocol/local/services/launcher/v1';
import { renderScreen } from '@/dev/testkit';
import { createBuiltinPaneDestination } from '@/components/appShell/panes/model/selectedPaneDestination';
import type { TelemetryCaptureInvoke } from '@/components/projects/deployments/telemetryCaptureReads';
import { useAppPaneScope, type AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { requestWorkspaceBrowserOpen } from '@/components/browser/surfaces/openBrowserTargetInWorkspace';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { installSessionDetailsPanelNonRnModuleMocks } from '@/components/sessions/panes/sessionDetailsPanelNonRnModuleMocks';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { storage } from '@/sync/domains/state/storage';
import { readLocalServiceActionOutcome } from '@/components/sessions/localServices/localServiceActionOutcome';

installSessionDetailsPanelNonRnModuleMocks();
vi.mock('@/components/ui/popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal, {
        maxHeight: 640, maxWidth: 280, placement: 'bottom',
    }));

const viewport = vi.hoisted(() => ({ width: 1440 }));
vi.mock('react-native', async () => {
    const windowDimensions = () => ({ width: viewport.width, height: 1000, scale: 1, fontScale: 1 });
    const native = await (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        useWindowDimensions: windowDimensions,
    });
    return { ...native, Dimensions: { ...native.Dimensions, get: windowDimensions } };
});
// The Machine opens the view and lists it; everything else is real.
let openedView: ReturnType<typeof BrowserOpenViewCommandV1Schema.parse> | undefined;
const readOpenedView = () => openedView;
let browserOpen: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>> | undefined;
let offerCapture = false;
let captureClear: typeof browserOpen;
const runtime = installSessionPaneRuntimeTestHarness({ scopeId: 'project:wr_services',
    credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) },
    rpc: async method => {
        if (offerCapture && method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            const { pluginId, contributionId: id } = DATABASE_CAPTURE_RESOURCE_REF_V1;
            const clear = parseQualifiedPluginActionId(DATABASE_CAPTURE_CLEAR_ACTION_ID_V1)!;
            const { title, dangerLevel, confirmation, placementBindings } = databaseActionMetadata[DATABASE_CAPTURE_CLEAR_ACTION_ID_V1];
            const occurrenceId = 'telemetry-installation';
            const sourceCustody = { kind: 'development', registeredRootId: 'telemetry-source' };
            const executionOrigin = { serverIdentityId: 'srv_session_pane', sourceRef: { machineId: 'm1', pluginId, sourceCustody } };
            return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
                protocolVersion: 1,
                projection: { v: 2, generation: 1, familiesById: {},
                    installedPackagesById: { [pluginId]: { id: pluginId, displayName: 'Telemetry', version: '1.0.0', enabled: true,
                        source: { kind: 'localPath', locator: sourceCustody.registeredRootId }, occurrenceId, sourceCustody, executionOrigin } },
                    actionsById: { [buildQualifiedPluginContributionKey(clear)]: {
                        id: clear.localId, pluginId, title, dangerLevel, confirmation, placementBindings, occurrenceId, executionOrigin,
                        scopes: ['global'], surfaces: ['ui'], execution: { target: 'daemon' }, available: true,
                        authorization: { generation: { targetGeneration: occurrenceId, desiredGeneration: occurrenceId, appliedGeneration: occurrenceId },
                            resourceSelections: [], scopedGrants: [], serviceAvailability: [], operatingSystemAuthorization: [] },
                    } },
                    resourcesById: {
                        [buildQualifiedPluginContributionKey({ pluginId, localId: id })]: {
                            id, pluginId, resourceKind: 'config', scope: 'surface', execution: { target: 'daemon' },
                            contentType: 'application/json', occurrenceId, executionOrigin,
                        },
                    },
                },
            });
        }
        if (offerCapture && method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) return { ok: true, inputSchema: {} };
        if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT) {
            return { protocolVersion: 1, snapshot: { v: 1, machineId: 'm1', updatedAt: 1, targets: [] } };
        }
        if (method !== RPC_METHODS.DAEMON_BROWSER_VIEW_LIST) throw new RpcError('Method not found', RPC_ERROR_CODES.METHOD_NOT_FOUND);
        return { protocolVersion: 1, views: openedView ? [{ browserSessionId: openedView.browserSessionId, viewId: openedView.viewId,
            sourceId: 'service-view', target: openedView.target, platform: openedView.platform, adapterKind: 'chromiumSidecar', events: [],
            captureSource: { v: 1, sourceId: 'service-view', sourceKind: 'browser', supportedCodecs: ['image.mjpeg'],
                inputMode: 'shared', health: { status: 'available' } },
        }] : [] };
    },
    features: () => createRootLayoutFeaturesResponse({ features: { browser: { enabled: true }, localServices: { enabled: true, inventory: { enabled: true }, launcher: { enabled: true } } } }),
    request: async (url, init) => await captureClear?.handle(new URL(String(url)), init) ?? await browserOpen?.handle(new URL(String(url)), init) ?? (new URL(String(url)).pathname === '/v2/account/settings' ? Response.json({ version: 1,
        content: { t: 'plain', v: { actionsSettingsV1: { v: 1, actions: {},
            approvalWaivedSurfaces: { 'browser.workspace.open': ['ui'] } } } },
    }) : null),
});

describe('Project Services Browser destination', () => {
    it.each([
        { surface: 'services', width: 1440 },
        { surface: 'scripts', width: 1440 },
        { surface: 'scripts', width: 390 },
    ] as const)('opens from $surface at $width px before mounting Browser or Details', async fixture => {
        const { surface } = fixture;
        viewport.width = fixture.width;
        let phonePane: AppPaneScopeApi;
        let openFromTerminal: (() => ReturnType<typeof requestWorkspaceBrowserOpen>) | undefined;
        function TerminalOpenProbe() {
            phonePane = useAppPaneScope('project:wr_services:browser');
            const { binding: accountLifetime } = useServerCredentialAccountScopeBinding(runtime.serverId);
            openFromTerminal = accountLifetime ? () => requestWorkspaceBrowserOpen({
                scopeId: 'project:wr_services', accountLifetime, machineId: 'm1', engineOverride: 'managed',
                target: { kind: 'externalUrl', targetId: 'terminal', url: 'http://127.0.0.1:42511/' },
            }) : undefined;
            return null;
        }
        openedView = undefined;
        const { ProjectCockpitShell } = await import('./ProjectCockpitShell');
        const { ProjectRightPanelServicesView } = await import('@/components/projects/detail/services/ProjectRightPanelServicesView');
        browserOpen = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://session-pane.test',
            serverIdentityId: 'srv_session_pane', accountId: 'account-a', machineId: 'm1', actionId: 'browser.view.open',
            tokenEpoch: 0, requesterInvocation: 'optional',
            execute: input => {
                openedView = BrowserOpenViewCommandV1Schema.parse(input);
                return { v: 1, commandId: openedView.commandId, status: 'dispatched', adapterKind: 'chromiumSidecar', events: [] };
            } });
        const workspaceRef = { id: 'wr_services', serverId: runtime.serverId, machineId: 'm1', rootPath: '/repo', createdAtMs: 1 };
        applyProjectAccountRowsFixture(storage, { workspaceRefs: [workspaceRef] });
        storage.getState().applyMachines([createHydratedPlainMachineFixture({ id: 'm1', accountId: 'account-a', machine: { activeAt: Date.now() } })], true,
            { sourceServerId: runtime.serverId, sourceAccountId: 'account-a' });
        storage.getState().markMachineListSettled(runtime.serverId);
        const screen = await renderScreen(<runtime.Wrapper><ProjectCockpitShell
            workspaceRef={workspaceRef}
            scopeId="project:wr_services" activeRootPath="/repo" surface={surface} isFocused onSelectRootPath={() => {}}
        /><TerminalOpenProbe /></runtime.Wrapper>);
        const target: LocalServiceLaunchTargetV1 = { id: 'service', source: 'terminal_url', machineId: 'm1',
            title: 'Web app', subtitle: 'localhost:42511', confidence: 'high', state: 'available', actions: [],
            browserTarget: { kind: 'externalUrl', targetId: 'service', url: 'https://service.test/' } };
        await act(async () => {
            if (surface === 'services') {
                const result = await screen.tree.findByType(ProjectRightPanelServicesView).props.onOpenServiceInBrowser(target);
                expect(readLocalServiceActionOutcome(result)).toEqual({ kind: 'succeeded' });
            } else {
                const result = await openFromTerminal?.();
                expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { outcome: 'workspaceTab' } });
            }
        });
        const openedPane = fixture.width === 390 ? phonePane! : runtime.pane;
        const otherPane = fixture.width === 390 ? runtime.pane : phonePane!;
        expect(openedPane.scopeState?.details.tabs).toEqual([expect.objectContaining({ kind: 'browser-view',
            resource: expect.objectContaining({ target: expect.objectContaining({ kind: 'streamedBrowser', targetId: 'service-view' }) }) })]);
        expect(otherPane.scopeState?.details.tabs ?? []).toEqual([]);
        expect(readOpenedView()?.target).toMatchObject(surface === 'services' ? target.browserTarget! : { url: 'http://127.0.0.1:42511/' });
        screen.unmount();
        viewport.width = 1440;
    });

    it.each(['services', 'scripts'] as const)('says a folder on a server has no %s, and names the terminal', async surface => {
        const { ProjectCockpitShell } = await import('./ProjectCockpitShell');
        const workspaceRef = { v: 2 as const, kind: 'managed' as const, id: 'wr_server', serverId: runtime.serverId, managedId: 'attached', projectKey: 'project',
            controller: { machineId: 'm1', installationId: 'installation' }, rootPath: '/home/coder/repo', createdAtMs: 1 };
        applyProjectAccountRowsFixture(storage, { workspaceRefs: [workspaceRef] });
        const screen = await renderScreen(<runtime.Wrapper><ProjectCockpitShell
            workspaceRef={workspaceRef}
            scopeId="project:wr_server" activeRootPath="/home/coder/repo" surface={surface} isFocused onSelectRootPath={() => {}}
        /></runtime.Wrapper>);
        expect(screen.findByTestId('project-server-folder-unavailable')).toBeTruthy();
    });
});

describe('Project Services capture', () => {
    it.each(['page', 'rail'] as const)('reads and clears the selected checkout from the %s', async surface => {
        const { ProjectPageCatalogProvider } = await import('@/components/projects/navigation/useProjectPageCatalog');
        const { ProjectCockpitShell } = await import('./ProjectCockpitShell');
        const { ProjectRightPanel } = await import('@/components/projects/detail/ProjectRightPanel');
        const { createTelemetryCaptureFixtureTransport } = await import('@/dev/testkit/fixtures/telemetryCaptureFixtures');
        const { TelemetryCaptureTransportContext } = await import('@/components/projects/deployments/telemetryCaptureReads');
        const { holdNativeConfirmation } = await import('@/dev/testkit/harness/nativeConfirmation');
        const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
        clearDaemonMergedProjectionCacheForTests();
        const workspaceRef = { id: 'wr_services', serverId: runtime.serverId, machineId: 'm1',
            projectKey: 'web-app', rootPath: '/repo', createdAtMs: 1 };
        const sibling = { ...workspaceRef, id: 'wr_feature', rootPath: '/worktrees/feature' };
        const coverage = { lostObservations: 0, reason: null };
        const captured = new Set([workspaceRef.id, sibling.id]);
        const invoke = vi.fn<TelemetryCaptureInvoke>(async ({ actionId, input }) => {
            const source = DatabaseCaptureSourceV1Schema.parse((input as { source: unknown }).source);
            if (source.kind !== 'worktree') throw new Error('Expected worktree Capture');
            if (actionId === DATABASE_CAPTURE_STATUS_ACTION_ID_V1) {
                return { ok: true, source, coverage, enabled: true, lastReceivedAt: captured.has(source.workspaceId) ? Date.now() : null };
            }
            return { ok: true, source, items: [] };
        });
        const clearedInputs: unknown[] = [];
        // The receiving daemon carries back a review before the collector is allowed to clear a partition.
        const reviewDigest = 'a'.repeat(43);
        captureClear = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://session-pane.test',
            serverIdentityId: 'srv_session_pane', accountId: 'account-a', machineId: 'm1', actionId: ACTION_INVOKE_ACTION_ID_V1,
            tokenEpoch: 0, requesterInvocation: 'optional',
            failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null,
            execute: (input, context) => {
                const selected = ActionInvokeInputSchema.parse(context.invocation?.selectedActionInput?.input ?? input);
                expect(selected.action).toEqual(parseQualifiedPluginActionId(DATABASE_CAPTURE_CLEAR_ACTION_ID_V1));
                const { source } = DatabaseCaptureClearInputV1Schema.parse(selected.input);
                if (source.kind !== 'worktree') throw new Error('Expected worktree Capture');
                if (context.invocation?.presentUserConfirmation?.reviewDigest !== reviewDigest) {
                    return { ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
                        effectAttempted: false, details: { reviewDigest, review: { actionArgs: selected,
                            preview: { actionId: ACTION_INVOKE_ACTION_ID_V1, actionArgs: selected, summary: 'Clear capture' } } } };
                }
                clearedInputs.push(selected.input);
                captured.delete(source.workspaceId);
                return { ok: true };
            },
        });
        const transport = createTelemetryCaptureFixtureTransport(invoke, () => coverage);
        const prefix = surface === 'page' ? 'project-services-page' : 'project-rightpanel-services';
        const scopeId = 'project:wr_services';
        const render = (activeRootPath: string) => {
            const props = { workspaceRef, scopeId, activeRootPath, onSelectRootPath: () => {} };
            return <runtime.Wrapper>
                <ProjectPageCatalogProvider {...props}>
                    <TelemetryCaptureTransportContext.Provider value={transport}>
                        {surface === 'page'
                            ? <ProjectCockpitShell {...props} surface="services" isFocused />
                            : <ProjectRightPanel {...props} activePage="overview" />}
                    </TelemetryCaptureTransportContext.Provider>
                </ProjectPageCatalogProvider>
            </runtime.Wrapper>;
        };
        offerCapture = true;
        applyProjectAccountRowsFixture(storage, { workspaceRefs: [workspaceRef, sibling] });
        storage.getState().applyMachines([createHydratedPlainMachineFixture({ id: 'm1', accountId: 'account-a',
            machine: { activeAt: Date.now() } })], true, { sourceServerId: runtime.serverId, sourceAccountId: 'account-a' });
        storage.getState().markMachineListSettled(runtime.serverId);
        const screen = await renderScreen(<runtime.Wrapper />);
        const { Modal } = await import('@/modal');
        const alerts = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        try {
            if (surface === 'rail') await act(async () => runtime.pane.selectRightDestination(createBuiltinPaneDestination('services')));
            const checkCapture = async (rootPath: string, workspaceId: string, retainedId: string) => {
                captured.add(workspaceRef.id);
                captured.add(sibling.id);
                invoke.mockClear();
                clearedInputs.length = 0;
                await screen.update(render(rootPath));
                await vi.waitFor(() => expect(screen.findByTestId(`${prefix}-view:traces`), screen.getTextContent()).not.toBeNull());
                await screen.pressByTestIdAsync(`${prefix}-view:traces`);
                const callsFor = (actionId: string) => invoke.mock.calls.flatMap(([call]) => call.actionId === actionId ? [call.input] : []);
                await vi.waitFor(() => expect(callsFor(DATABASE_CAPTURE_STATUS_ACTION_ID_V1).length).toBeGreaterThan(0));
                const expected = { source: { kind: 'worktree', serverId: runtime.serverId, machineId: 'm1',
                    projectId: workspaceRef.projectKey, workspaceId } };
                expect.soft(callsFor(DATABASE_CAPTURE_STATUS_ACTION_ID_V1)).toContainEqual(expected);
                // The menu stands there once the status answer has arrived.
                await vi.waitFor(() => expect(screen.findByTestId(`${prefix}-capture-menu`)).not.toBeNull());
                await screen.pressByTestIdAsync(`${prefix}-capture-menu`);
                await vi.waitFor(() => expect(screen.findByTestId(`${prefix}-capture-menu.clear`)).not.toBeNull());
                const confirmation = holdNativeConfirmation();
                try {
                    await screen.pressByTestIdAsync(`${prefix}-capture-menu.clear`);
                    await vi.waitFor(() => expect(confirmation.presented, JSON.stringify(alerts.mock.calls)).toHaveLength(1));
                    expect(clearedInputs).toEqual([]);
                    await act(async () => confirmation.settle(true));
                    await vi.waitFor(() => expect(clearedInputs).toHaveLength(1));
                    expect.soft(clearedInputs).toEqual([expected]);
                } finally {
                    confirmation.settle(false);
                }
                expect.soft([...captured]).toEqual([retainedId]);
                await screen.pressByTestIdAsync(`${prefix}-view:servers`);
            };
            await checkCapture(workspaceRef.rootPath, workspaceRef.id, sibling.id);
            await checkCapture(sibling.rootPath, sibling.id, workspaceRef.id);
            invoke.mockClear();
            await screen.update(render('/unregistered'));
            expect.soft(Boolean(screen.findByTestId(`${prefix}-view:traces`))).toBe(false);
            expect.soft(screen.findByTestId(`${prefix}-capture-menu`)).toBeNull();
            expect(invoke).not.toHaveBeenCalled();
            expect(alerts).not.toHaveBeenCalled();
        } finally {
            alerts.mockRestore();
            captureClear = undefined;
            offerCapture = false;
            await screen.unmount();
        }
    });
});
