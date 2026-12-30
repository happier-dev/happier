import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { BROWSER_REQUEST_RULES_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { BrowserOpenViewCommandV1Schema } from '@happier-dev/protocol/browser/control/v1';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { renderScreen } from '@/dev/testkit';
import type { AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { installSessionDetailsPanelNonRnModuleMocks } from '@/components/sessions/panes/sessionDetailsPanelNonRnModuleMocks';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createVisitorChange, createVisitorVersion, createVisitorVersionActions, VISITOR_VERSIONS_NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';

const modal = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock());
vi.mock('@/modal', () => modal.module);
// The system's router: where the person is now.
const route = vi.hoisted(() => ({ href: null as string | null, listeners: new Set<() => void>() }));
const go = (href: string | null) => { route.href = href; route.listeners.forEach(listener => listener()); };
installSessionDetailsPanelNonRnModuleMocks({ router: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    params: () => Object.fromEntries(new URL(route.href ?? '/', 'https://app.test').searchParams),
    router: { push: href => { go(String(href)); } },
}).module });
vi.mock('@/components/ui/popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 280, placement: 'bottom' }));
// Loaded behind the router above.
const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
const { takePageEditorRequest } = await import('@/components/browser/pageEditor/openPageEditor');
const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { storage } = await import('@/sync/domains/state/storage');
const viewport = vi.hoisted(() => ({ width: 1440 }));
vi.mock('react-native', async () => {
    const windowDimensions = () => ({ width: viewport.width, height: 1000, scale: 1, fontScale: 1 });
    const native = await (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ useWindowDimensions: windowDimensions });
    return { ...native, Dimensions: { ...native.Dimensions, get: windowDimensions } };
});

let opened: ReturnType<typeof BrowserOpenViewCommandV1Schema.parse> | undefined;
let machineAway = false;
const homeActions: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>>[] = [];
const runtime = installSessionPaneRuntimeTestHarness({ scopeId: 'project:shop',
    credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) },
    rpc: async method => {
        if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT) return { protocolVersion: 1, snapshot: { v: 1, machineId: 'm1', updatedAt: 1, targets: [] } };
        if (method !== RPC_METHODS.DAEMON_BROWSER_VIEW_LIST) throw new RpcError('Method not found', RPC_ERROR_CODES.METHOD_NOT_FOUND);
        return { protocolVersion: 1, views: opened ? [{ browserSessionId: opened.browserSessionId, viewId: opened.viewId, sourceId: 'shop-stream',
            target: opened.target, platform: opened.platform, adapterKind: 'chromiumSidecar', events: [],
            captureSource: { v: 1, sourceId: 'shop-stream', sourceKind: 'browser', supportedCodecs: ['image.mjpeg'], inputMode: 'shared', health: { status: 'available' } } }] : [] };
    },
    features: () => createRootLayoutFeaturesResponse({ features: { browser: { enabled: true }, localServices: { enabled: true, inventory: { enabled: true }, launcher: { enabled: true } } } }),
    request: async (url, init) => {
        for (const action of homeActions) {
            const answer = await action.handle(new URL(String(url)), init);
            if (answer) return answer;
        }
        return new URL(String(url)).pathname === '/v2/account/settings' ? Response.json({ version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'browser.workspace.open': ['ui'] } } } } }) : null;
    },
});

const look = { versionId: 'a', us: true, names: ['Nora'], share: 10 };
const checkout = (id: string, machineId: string, lastOpenedAtMs: number) => ({ id, serverId: runtime.serverId, machineId, rootPath: `/${id}`, createdAtMs: 1, lastOpenedAtMs,
    source: { sourceId: 'site', role: 'original' as const } });
let phonePane: AppPaneScopeApi;

/** The flag of an App page, which has no Browser, and the Project the person is taken to. */
async function openFlag(checkouts: readonly ReturnType<typeof checkout>[], online: Readonly<Record<string, boolean>>) {
    applyProjectAccountRowsFixture(storage, { workspaceRefs: checkouts });
    storage.getState().applyMachines(Object.entries(online).map(([id, active]) => createHydratedPlainMachineFixture({ id, accountId: 'account-a',
        machine: { active, activeAt: active ? Date.now() : 1 } })), true, { sourceServerId: runtime.serverId, sourceAccountId: 'account-a' });
    storage.getState().markMachineListSettled(runtime.serverId);
    const { ProjectDetailScreen } = await import('@/components/projects/ProjectDetailScreen');
    const { DeploymentFlagView } = await import('@/components/projects/deployments/versions/DeploymentFlagView');
    const { useChangeOnPage } = await import('@/components/projects/deployments/versions/useChangeOnPage');
    const version = createVisitorVersion({ audience: { us: true, people: [], groups: [], share: 10 } });
    const nothing = () => {};
    let lifetime: NonNullable<ReturnType<typeof useServerCredentialAccountScopeBinding>['binding']> | null = null;
    /** Its account reader ends with the page, as in the App. */
    function FlagPage() {
        const { binding } = useServerCredentialAccountScopeBinding(runtime.serverId);
        return binding ? <Flag account={binding} /> : null;
    }
    function Flag({ account }: Readonly<{ account: NonNullable<typeof lifetime> }>) {
        const page = { projectSourceId: 'site', environmentId: version.environmentId, key: version.key, address: 'https://shop.example.test/', onOpenApproval: nothing };
        const onChange = useChangeOnPage(account, page);
        const onLook = useChangeOnPage(account, { ...page, look });
        return <DeploymentFlagView change={createVisitorChange({ environments: [version] })} environmentId={version.environmentId} us={null}
            pageChange={{ entries: [], ...(onChange && onLook ? { onChange, onLook } : {}) }} actions={createVisitorVersionActions()} nowMs={VISITOR_VERSIONS_NOW}
            onBack={nothing} onSelectEnvironment={nothing} onOpenTest={nothing} />;
    }
    function App() {
        const href = React.useSyncExternalStore(listener => { route.listeners.add(listener); return () => { route.listeners.delete(listener); }; }, () => route.href);
        const { binding } = useServerCredentialAccountScopeBinding(runtime.serverId);
        phonePane = useAppPaneScope('project:shop:browser');
        lifetime = binding;
        const project = checkouts.find(ref => href?.startsWith(`/projects/${ref.id}`));
        if (project) return <ProjectDetailScreen workspaceRefId={project.id} serverId={project.serverId} paneScopeId="project:shop" page="scripts" surface="scripts" isFocused />;
        return href === null ? <FlagPage /> : null;
    }
    const screen = await renderScreen(<runtime.Wrapper><App /></runtime.Wrapper>);
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('visitor-flag.look')).not.toBeNull()); });
    return { screen, readLifetime: () => lifetime! };
}

beforeEach(async () => {
    route.href = null;
    opened = undefined;
    machineAway = false;
    modal.spies.alert.mockClear();
    const home = { serverUrl: 'https://session-pane.test', serverIdentityId: 'srv_session_pane', accountId: 'account-a', machineId: 'm1', tokenEpoch: 0, requesterInvocation: 'optional' as const };
    homeActions.splice(0, homeActions.length,
        await createExternalActionAccountHttpBoundary({ ...home, actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, execute: () => ({ ok: true, changed: true }) }),
        await createExternalActionAccountHttpBoundary({ ...home, actionId: 'browser.view.open', execute: input => {
            if (machineAway) return { ok: false, errorCode: 'machine_offline', error: 'machine_offline' };
            opened = BrowserOpenViewCommandV1Schema.parse(input);
            return { v: 1, commandId: opened.commandId, status: 'dispatched', adapterKind: 'chromiumSidecar', events: [] };
        } }));
});
afterEach(() => { viewport.width = 1440; });

it.each([1440, 390])('takes a flag in Insights to its page in the Project of a connected computer at %d px', async width => {
    viewport.width = width;
    const { screen, readLifetime } = await openFlag([checkout('laptop', 'away', 9), checkout('desk', 'm1', 5)], { away: false, m1: true });
    await screen.pressByTestIdAsync('visitor-flag.look');
    expect(route.href).toMatch(/^\/projects\/desk/);
    await act(async () => { await vi.waitFor(() => expect(opened, JSON.stringify(modal.spies.alert.mock.calls)).toBeDefined()); });
    const pane = () => (width === 390 ? phonePane : runtime.pane).scopeState?.details.tabs ?? [];
    await act(async () => { await vi.waitFor(() => expect(pane()).toHaveLength(1)); });
    if (width === 1440) expect(runtime.pane.scopeState?.mainHidden).toBe(true);
    expect(opened!.target).toMatchObject({ kind: 'externalUrl', url: 'https://shop.example.test/' });
    let request: ReturnType<typeof takePageEditorRequest> = null;
    await act(async () => { await vi.waitFor(() => { request ??= takePageEditorRequest(readLifetime(), opened!); expect(request).not.toBeNull(); }); });
    expect(request).toMatchObject({ projectSourceId: 'site', key: 'basket-button', address: 'https://shop.example.test/', look });
    // The same address again, by a reload or Forward, only shows the Project.
    const first = { browserSessionId: opened!.browserSessionId, viewId: opened!.viewId };
    opened = undefined;
    const project = route.href;
    await act(async () => go('/elsewhere'));
    await act(async () => go(project));
    expect(opened).toBeUndefined();
    // From the flag again, while the Project is still hidden behind the first page.
    await act(async () => go(null));
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('visitor-flag.look')).not.toBeNull()); });
    await screen.pressByTestIdAsync('visitor-flag.look');
    await act(async () => { await vi.waitFor(() => expect(opened).toBeDefined()); });
    // The same page again, not one browser more on the computer.
    expect(opened).toMatchObject(first);
    expect(modal.spies.alert).not.toHaveBeenCalled();
    await screen.unmount();
});

it('stays on the flag and names the computer when every checkout is on one that is away', async () => {
    const { t } = await import('@/text');
    const { resolveActionExecutionFailureMessage } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
    const { screen } = await openFlag([checkout('laptop', 'away', 9)], { away: false });
    await screen.pressByTestIdAsync('visitor-flag.look');
    await act(async () => { await vi.waitFor(() => expect(modal.spies.alert).toHaveBeenCalledOnce()); });
    const words = resolveActionExecutionFailureMessage({ ok: false, errorCode: 'machine_offline', error: 'machine_offline' }, '');
    expect(words).toBeTruthy();
    expect(modal.spies.alert.mock.calls[0]?.slice(0, 2)).toEqual([t('pageEditor.notOpened'), words]);
    expect(route.href).toBeNull();
    await screen.unmount();
});

it('says why the page did not open when the computer goes away on the way there', async () => {
    const { screen } = await openFlag([checkout('desk', 'm1', 5)], { m1: true });
    machineAway = true;
    await screen.pressByTestIdAsync('visitor-flag.look');
    await act(async () => { await vi.waitFor(() => expect(modal.spies.alert).toHaveBeenCalledOnce()); });
    expect(route.href).toMatch(/^\/projects\/desk/);
    expect(runtime.pane.scopeState?.details.tabs ?? []).toEqual([]);
    await screen.unmount();
});

it('says that no computer has the Project, and leads to where it is opened on one', async () => {
    modal.spies.confirm.mockResolvedValueOnce(true);
    const { screen } = await openFlag([], {});
    await screen.pressByTestIdAsync('visitor-flag.look');
    await act(async () => { await vi.waitFor(() => expect(route.href).toMatch(/^\/projects\/sources\?source=site/)); });
    expect(modal.spies.confirm).toHaveBeenCalledOnce();
    expect(modal.spies.alert).not.toHaveBeenCalled();
    await screen.unmount();
});
