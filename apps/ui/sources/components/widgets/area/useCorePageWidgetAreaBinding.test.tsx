import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { buildWidgetSurfaceArtifactIdV1, buildWidgetSurfaceArtifactHeaderV1, createUsageWidgetPresets, WidgetAreaPresetV1Schema, WidgetInstanceActionOutputSchemasV1 } from '@happier-dev/protocol/widgets';
import { renderHook, renderScreen } from '@/dev/testkit';
import { DestinationInstanceContext } from '@/components/appShell/workspace/destinationInstanceContext';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createCommittedFiberRenderCounter, readTestRendererRoot } from '@/dev/testkit/performance/committedFiberCounts';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { installSessionDetailsPanelNonRnModuleMocks } from '@/components/sessions/panes/sessionDetailsPanelNonRnModuleMocks';
import { USAGE_WIDGET_PRESET_IDS } from '@/components/settings/usage/usageWidgetPresets';
import { readPresentationNotice, readPresentationNotices, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { readUsageWidgetPageContext, readUsageWidgetPageScope } from '@/components/settings/usage/usageWidgetPageContext';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { storage } from '@/sync/domains/state/storageStore';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import type { WidgetAreaPort } from './useWidgetAreaLayout';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { encodeBase64 } from '@/encryption/base64';
import { ACTION_ID_FAMILIES_V1 } from '@happier-dev/protocol/actions/actionIds';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

installSessionDetailsPanelNonRnModuleMocks();
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
let actionPolicy = normalizeActionsSettingsV1({ v: 1 });
let artifactReadFails = false;
let artifactReadFailureStatus = 500;
let artifactReadError: Error | undefined;
let artifactReadInvalid = false;
let artifactBatchReadFails = false;
let artifactBatchFailureStatus = 503;
let beforeArtifactRead: ((artifactId: string) => Promise<void>) | undefined;
let beforeInventoryRead: (() => Promise<void>) | undefined;
let layoutReadRequests = 0;
let layoutInventoryRequests = 0;
let layoutReadPaths: string[] = [];
let audienceReadPaths: string[] = [];
async function artifactHttp(url: RequestInfo | URL, init?: RequestInit, boundary = artifacts) {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/access/grants') && (init?.method ?? 'GET') === 'GET') audienceReadPaths.push(path);
    if ((path === '/v1/artifacts/read' && init?.method === 'POST')
        || (/^\/v1\/artifacts\/[^/]+$/.test(path) && (init?.method ?? 'GET') === 'GET')) {
        layoutReadRequests++;
        layoutReadPaths.push(path);
    }
    if (path === '/v1/artifacts' && (init?.method ?? 'GET') === 'GET') {
        layoutInventoryRequests++;
        await beforeInventoryRead?.();
    }
    if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: { actionsSettingsV1: actionPolicy } }, version: 0 });
    if (artifactBatchReadFails && path === '/v1/artifacts/read' && init?.method === 'POST')
        return Response.json({ error: artifactBatchFailureStatus === 503 ? 'database_transaction_timeout' : 'content_unavailable' },
            { status: artifactBatchFailureStatus });
    if (/^\/v1\/artifacts\/[^/]+$/.test(path) && (init?.method ?? 'GET') === 'GET')
        await beforeArtifactRead?.(decodeURIComponent(path.slice('/v1/artifacts/'.length)));
    if (artifactReadError && /^\/v1\/artifacts\/[^/]+$/.test(path) && (init?.method ?? 'GET') === 'GET')
        throw artifactReadError;
    if (artifactReadInvalid && /^\/v1\/artifacts\/[^/]+$/.test(path) && (init?.method ?? 'GET') === 'GET')
        return Response.json(createPlainArtifactHttpFixture({ id: decodeURIComponent(path.slice('/v1/artifacts/'.length)),
            isDecrypted: true, header: { title: 'Unreadable layout' }, title: 'Unreadable layout', body: '{}',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, 'account-a'));
    if (artifactReadFails && /^\/v1\/artifacts\/[^/]+$/.test(path) && (init?.method ?? 'GET') === 'GET')
        return Response.json({ error: artifactReadFailureStatus === 503 ? 'database_transaction_timeout'
            : artifactReadFailureStatus === 403 ? 'artifact_access_forbidden' : 'Failed to get artifact' },
            { status: artifactReadFailureStatus });
    return boundary.handle(path + new URL(String(url)).search, init);
}
const runtime = installSessionPaneRuntimeTestHarness({ request: artifactHttp });
// Load the rendered area graph after installing HTTP boundaries, outside the timed Account journey.
const { WidgetArea } = await import('./WidgetArea');
const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { t } = await import('@/text');
const { ModalProvider } = await import('@/modal/ModalProvider');
// Resolve the real review renderer before the timed confirmation journeys.
await import('@/components/approvals/ActionConfirmationReview');
function setActionPolicy(policy: ReturnType<typeof normalizeActionsSettingsV1>) {
    actionPolicy = policy;
    storage.setState({ settingsScope: { serverId: runtime.serverId, accountId: 'account-a' },
        settings: { ...storage.getState().settings, actionsSettingsV1: policy } });
}
let disposeActionLoader: (() => void) | undefined;
let useCorePageWidgetAreaBinding: typeof import('./useCorePageWidgetAreaBinding')['useCorePageWidgetAreaBinding'];
let useWidgetAreaLayouts: typeof import('@/components/projects/overview/useProjectDashboards')['useWidgetAreaLayouts'];
let useWidgetAreaLayout: typeof import('./useWidgetAreaLayout')['useWidgetAreaLayout'];
let useCorePageWidgetAreaLayoutBar: typeof import('./useCorePageWidgetAreaLayoutBar')['useCorePageWidgetAreaLayoutBar'];
let WidgetAreaPresetLine: typeof import('./WidgetAreaPresetLine')['WidgetAreaPresetLine'];
let useUsageWidgetAreaBinding: typeof import('@/components/settings/usage/useUsageWidgetAreaBinding')['useUsageWidgetAreaBinding'];
beforeAll(async () => {
    const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    disposeActionLoader = await installRealActionExecutorModuleLoader();
    ({ useCorePageWidgetAreaBinding } = await import('./useCorePageWidgetAreaBinding'));
    ({ useWidgetAreaLayouts } = await import('@/components/projects/overview/useProjectDashboards'));
    ({ useWidgetAreaLayout } = await import('./useWidgetAreaLayout'));
    ({ useCorePageWidgetAreaLayoutBar } = await import('./useCorePageWidgetAreaLayoutBar'));
    ({ WidgetAreaPresetLine } = await import('./WidgetAreaPresetLine'));
    ({ useUsageWidgetAreaBinding } = await import('@/components/settings/usage/useUsageWidgetAreaBinding'));
});
afterAll(() => disposeActionLoader?.());
beforeEach(() => {
    artifacts.clear(); retirePresentationNotice();
    artifactReadFails = false;
    artifactReadFailureStatus = 500;
    artifactReadError = undefined;
    artifactReadInvalid = false;
    artifactBatchReadFails = false;
    artifactBatchFailureStatus = 503;
    beforeArtifactRead = undefined;
    beforeInventoryRead = undefined;
    layoutReadRequests = 0;
    layoutInventoryRequests = 0;
    layoutReadPaths = [];
    audienceReadPaths = [];
    // These layout-owner scenarios exercise acknowledged edits under the user's explicit policy.
    setActionPolicy(normalizeActionsSettingsV1({ v: 1,
        approvalWaivedSurfaces: { 'widgets.item.rename': ['ui'], 'widgets.item.move': ['ui'],
            'widgets.area.layout.create': ['ui'], 'widgets.area.layout.reset': ['ui'], 'widgets.area.layout.undo': ['ui'] },
    }));
});

it('reads each audience once when Overview mounts before the saved-view inventory settles', async () => {
    const presets = createUsageWidgetPresets();
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets };
    const inventoryReady = createDeferred<void>();
    beforeInventoryRead = () => inventoryReady.promise;
    const seeded = presets.slice(0, 2).map(preset => {
        const { id, name, items } = WidgetAreaPresetV1Schema.parse(preset);
        const surface = { serverId: runtime.serverId, accountId: 'account-a', owner: { kind: 'corePage' as const, pageId: 'usage', area: 'main', layoutId: id } };
        const layout = { v: 1 as const, surface, name, items };
        const row = createPlainArtifactHttpFixture({ id: buildWidgetSurfaceArtifactIdV1(surface), isDecrypted: true,
            rawHeader: buildWidgetSurfaceArtifactHeaderV1(layout), header: { title: name }, title: name,
            body: JSON.stringify(layout), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, 'account-a');
        artifacts.replaceStoredRow(row);
        return { row, layout };
    });
    // The profiled Account already has these rows. Hydrate them through the real
    // Artifact reader before measuring mount, rather than injecting an admission.
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(runtime.serverId);
    try { for (const { row } of seeded) await account.homeHubArtifactTransport.read(row.id); }
    finally { account.dispose(); }
    audienceReadPaths = [];
    const hook = await renderHook(() => {
        const binding = useCorePageWidgetAreaBinding(input);
        const area = useWidgetAreaLayout(binding.port!, input.context);
        const bar = useCorePageWidgetAreaLayoutBar({ binding, area, presets });
        return { binding, area, bar };
    });
    try {
        await vi.waitFor(() => expect(hook.getCurrent().area.state.status).toBe('ready'));
        expect(Object.fromEntries(seeded.map(({ row, layout }) => [layout.surface.owner.layoutId,
            audienceReadPaths.filter(path => path === `/v1/artifacts/${row.id}/access/grants`).length]))).toEqual({ overview: 1, costs: 0 });
        inventoryReady.resolve();
        await vi.waitFor(() => expect(hook.getCurrent().bar.inventoryStatus).toBe('ready'));
        for (const { row } of seeded) expect(audienceReadPaths.filter(path => path === `/v1/artifacts/${row.id}/access/grants`), row.id).toHaveLength(1);
        expect(hook.getCurrent().bar.layouts.find(row => row.id === 'overview')?.edited).toBe(false);
        // A newer inventory revision must not borrow the old selected body's comparison.
        const selected = seeded[0]!;
        const updated = createPlainArtifactHttpFixture({ id: selected.row.id, isDecrypted: true,
            rawHeader: buildWidgetSurfaceArtifactHeaderV1(selected.layout), header: { title: selected.layout.name }, title: selected.layout.name,
            body: JSON.stringify({ ...selected.layout, items: [] }), headerVersion: 1, bodyVersion: 2, seq: 2, createdAt: 1, updatedAt: 2 }, 'account-a');
        artifacts.replaceStoredRow(updated);
        await act(async () => {
            const result = await hook.getCurrent().binding.executeLayoutAction('widgets.area.layout.list', {
                surface: { ...selected.layout.surface, owner: { kind: 'corePage', pageId: 'usage', area: 'main' } },
            });
            expect(result.ok).toBe(true);
            const listed = WidgetInstanceActionOutputSchemasV1['widgets.area.layout.list'].parse(result.ok ? result.result : null);
            expect(listed.layouts.find(row => row.artifactId === selected.row.id)?.isEdited).toBe(true);
        });
        await vi.waitFor(() => expect(hook.getCurrent().bar.layouts.find(row => row.id === 'overview')?.edited).toBe(true));
        expect(audienceReadPaths.filter(path => path === `/v1/artifacts/${selected.row.id}/access/grants`).length).toBeGreaterThan(1);
    } finally { inventoryReady.resolve(); await hook.unmount(); }
});

it('admits every Usage view through the real layout and inventory owners', async () => {
    const presets = createUsageWidgetPresets();
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets };
    const hook = await renderHook(() => {
        const binding = useCorePageWidgetAreaBinding(input);
        const area = useWidgetAreaLayout(binding.port!, input.context);
        const inventory = useWidgetAreaLayouts({ surface: binding.surface, execute: binding.executeLayoutAction });
        return { binding, area, inventory, bar: useCorePageWidgetAreaLayoutBar({ binding, area, presets }) };
    });
    try {
        await vi.waitFor(() => expect(hook.getCurrent().bar.inventoryStatus).toBe('ready'));
        setActionPolicy(normalizeActionsSettingsV1({ v: 1, actions: {
            [ACTION_ID_FAMILIES_V1.widgets[19]]: { disabledSurfaces: ['agent'] },
        } }));
        await act(async () => {
            expect(await hook.getCurrent().binding.selectLayout('costs', {
                surface: 'agent', authority: 'account_automation',
            })).toMatchObject({ ok: false });
        });
        expect(hook.getCurrent().bar.selectedId).toBe('overview');
        for (const layoutId of USAGE_WIDGET_PRESET_IDS) {
            if (layoutId !== 'overview') await act(async () => {
                expect(await hook.getCurrent().binding.selectLayout(layoutId)).toMatchObject({ ok: true });
            });
            await vi.waitFor(() => expect(hook.getCurrent().area.state).toMatchObject({ status: 'ready',
                surface: { owner: { layoutId } }, items: presets.find(preset => preset.id === layoutId)!.items }));
            expect(hook.getCurrent().bar.selectedId).toBe(layoutId);
            expect(hook.getCurrent().area.state).not.toHaveProperty('readFailure');
        }
        await vi.waitFor(() => expect(hook.getCurrent().inventory.state.status).toBe('ready'));
        setActionPolicy(normalizeActionsSettingsV1({ v: 1, actions: {
            [ACTION_ID_FAMILIES_V1.widgets[22]]: { disabledSurfaces: ['agent'] },
        } }));
        const readsBeforeAgentRetry = layoutInventoryRequests;
        await act(async () => {
            await hook.getCurrent().inventory.reload({ surface: 'agent', authority: 'account_automation' });
        });
        expect(layoutInventoryRequests).toBe(readsBeforeAgentRetry);
        expect(hook.getCurrent().inventory.state.readFailure).toBeDefined();
        await act(async () => { await hook.getCurrent().inventory.reload(); });
        expect(hook.getCurrent().inventory.state.status).toBe('ready');
    } finally { await hook.unmount(); }
});

it('opens named-view prompts through their mounted owner and preserves the actual confirmer authority', async () => {
    const presets = createUsageWidgetPresets();
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets };
    const mounted: { reader: ReturnType<typeof useOptionalCurrentUiContextReader>;
        bar?: ReturnType<typeof useCorePageWidgetAreaLayoutBar> } = { reader: null };
    function Page() {
        const binding = useCorePageWidgetAreaBinding(input);
        const area = useWidgetAreaLayout(binding.port!, input.context);
        mounted.bar = useCorePageWidgetAreaLayoutBar({ binding, area, presets });
        mounted.reader = useOptionalCurrentUiContextReader();
        return null;
    }
    const screen = await renderMountedCurrentUiContext(<Page />, { withModalProvider: true });
    const command = (title: string) => mounted.reader?.readCurrentUiContext()?.commands.find(row => row.title === title);
    const invoke = async (title: string, value?: { value: string }, ui = false, expected: object = { ok: true }) => {
        const current = command(title);
        expect(current, title).toBeDefined();
        await act(async () => {
            expect(await createDefaultActionExecutor().execute(ACTION_ID_FAMILIES_V1.current_ui_context[1],
                { commandId: current!.id, ...(value ? { input: value } : {}) },
                ui ? { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } }
                    : { surface: 'agent', authority: 'account_automation' })).toMatchObject(expected);
        });
    };
    try {
        await vi.waitFor(() => expect(mounted.bar?.inventoryStatus).toBe('ready'));
        const createTitle = t('usage.board.page.newViewTitle');
        await invoke(createTitle);
        await invoke(createTitle, { value: 'Agent refused view' });
        setActionPolicy(normalizeActionsSettingsV1({ v: 1, actions: {
            [ACTION_ID_FAMILIES_V1.widgets[23]]: { disabledSurfaces: ['agent'] },
        }, approvalWaivedSurfaces: { [ACTION_ID_FAMILIES_V1.widgets[23]]: ['ui'] } }));
        await invoke(t('common.create'), undefined, false, { ok: false, errorCode: 'action_disabled' });
        await vi.waitFor(() => expect(command(createTitle)).toBeDefined());
        expect(mounted.bar?.layouts.some(row => row.name === 'Agent refused view')).toBe(false);
        await act(async () => { await mounted.bar!.create(); });
        await invoke(createTitle, { value: 'Personal view' }, true);
        await invoke(t('common.create'), undefined, true);
        await vi.waitFor(() => expect(mounted.bar?.selectedName).toBe('Personal view'));
        const renameTitle = t('usage.board.page.renameViewTitle');
        await invoke(renameTitle);
        await vi.waitFor(() => expect(command(t('common.save'))).toBeDefined());
        const cancelLabel: unknown = screen.findByTestId('web-prompt-cancel')?.props.accessibilityLabel;
        if (typeof cancelLabel !== 'string') throw new Error('Expected a labelled Cancel control in the Rename prompt');
        await invoke(cancelLabel, undefined, false, { ok: false, errorCode: 'cancelled' });
        await vi.waitFor(() => expect(command(renameTitle)).toBeDefined());
        expect(mounted.bar?.selectedName).toBe('Personal view');
    } finally { await screen.unmount(); }
});

it.each([false, true])('commits selection before destination reads and keeps the latest click (second click: %s)', async secondClick => {
    const { selectMountedWidgetAreaLayout } = await import('@/sync/domains/widgets/widgetAreaLayoutSelection');
    const selections: string[] = [];
    const presets = ['overview', 'costs', 'plans'].map(id => ({ id, name: id, items: [] }));
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets,
        onSelectLayout: (id: string) => selections.push(id) };
    const hook = await renderHook(() => {
        const binding = useCorePageWidgetAreaBinding(input);
        const area = useWidgetAreaLayout(binding.port!, input.context);
        return { binding, area, bar: useCorePageWidgetAreaLayoutBar({ binding, area, presets }) };
    });
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const results: Promise<unknown>[] = [];
    try {
        await vi.waitFor(() => expect(hook.getCurrent().area.state.status).toBe('ready'));
        const surface = hook.getCurrent().binding.surface!;
        if (surface.owner.kind !== 'corePage') throw new Error('Expected core page');
        const owner = surface.owner;
        beforeArtifactRead = async id => {
            if (id !== buildWidgetSurfaceArtifactIdV1(surface)) await pending;
        };
        await act(async () => {
            results.push(selectMountedWidgetAreaLayout({ ...surface, owner: { ...owner, layoutId: 'costs' } }));
            // No microtask, transport completion, or second click can be needed to acknowledge intent.
            expect(selections).toEqual(['costs']);
        });
        expect(hook.getCurrent().bar.selectedId).toBe('costs');
        expect(hook.getCurrent().area.state.status).toBe('loading');
        if (secondClick) {
            await act(async () => {
                results.push(selectMountedWidgetAreaLayout({ ...surface, owner: { ...owner, layoutId: 'plans' } }));
                expect(selections).toEqual(['costs', 'plans']);
            });
            expect(hook.getCurrent().bar.selectedId).toBe('plans');
            expect(hook.getCurrent().area.state.status).toBe('loading');
        }
        release();
        await act(async () => { await Promise.all(results); });
        await vi.waitFor(() => expect(hook.getCurrent().area.state).toMatchObject({ status: 'ready',
            surface: { owner: { layoutId: secondClick ? 'plans' : 'costs' } } }));
        expect(hook.getCurrent().bar.selectedId).toBe(secondClick ? 'plans' : 'costs');
        expect(selections).toEqual(secondClick ? ['costs', 'plans'] : ['costs']);
        const selected = { ...surface, owner: { ...owner, layoutId: secondClick ? 'plans' : 'costs' } };
        expect(layoutReadPaths.filter(path => path === `/v1/artifacts/${buildWidgetSurfaceArtifactIdV1(selected)}`)).toHaveLength(1);
    } finally {
        release();
        await Promise.allSettled(results);
        beforeArtifactRead = undefined;
        await hook.unmount();
    }
});

it('reads a cold core-page layout once and returns to a warm layout without a read or a loading frame', async () => {
    const { selectMountedWidgetAreaLayout } = await import('@/sync/domains/widgets/widgetAreaLayoutSelection');
    const presets = ['overview', 'costs'].map(id => ({ id, name: id, items: [] }));
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets };
    const frames: string[] = [];
    const hook = await renderHook(() => {
        const binding = useCorePageWidgetAreaBinding(input);
        const area = useWidgetAreaLayout(binding.port!, input.context);
        React.useLayoutEffect(() => { frames.push(area.state.status); });
        return { binding, area, bar: useCorePageWidgetAreaLayoutBar({ binding, area, presets }) };
    });
    try {
        await vi.waitFor(() => expect(hook.getCurrent().bar.inventoryStatus).toBe('ready'));
        await vi.waitFor(() => expect(hook.getCurrent().area.state.status).toBe('ready'));
        layoutReadRequests = 0;
        layoutInventoryRequests = 0;
        layoutReadPaths = [];
        const surface = hook.getCurrent().binding.surface!;
        if (surface.owner.kind !== 'corePage') throw new Error('Expected core page');
        const destination = { ...surface, owner: { ...surface.owner, layoutId: 'costs' } };
        const destinationPath = `/v1/artifacts/${buildWidgetSurfaceArtifactIdV1(destination)}`;
        await act(async () => {
            expect(await selectMountedWidgetAreaLayout(destination)).toMatchObject({ ok: true });
        });
        await vi.waitFor(() => expect(hook.getCurrent().area.state).toMatchObject({ status: 'ready', surface: { owner: { layoutId: 'costs' } } }));
        expect(layoutReadPaths.filter(path => path === destinationPath), JSON.stringify(layoutReadPaths)).toHaveLength(1);
        expect(layoutInventoryRequests).toBe(0);
        const firstAdmission = hook.getCurrent().area.state;
        if (firstAdmission.status !== 'ready') throw new Error('Expected the admitted Costs layout');
        await act(async () => {
            expect(await selectMountedWidgetAreaLayout(surface)).toMatchObject({ ok: true });
        });
        await vi.waitFor(() => expect(hook.getCurrent().area.state).toMatchObject({ status: 'ready', surface }));
        frames.length = 0;
        layoutReadRequests = 0;
        await act(async () => {
            expect(await selectMountedWidgetAreaLayout(destination)).toMatchObject({ ok: true });
        });
        expect(hook.getCurrent().area.state).toMatchObject({ status: 'ready', surface: destination });
        const warm = hook.getCurrent().area.state;
        if (warm.status !== 'ready') throw new Error('Expected the warm Costs layout');
        expect.soft(layoutReadRequests).toBe(0);
        expect.soft(frames).not.toContain('loading');
        expect.soft(warm.items).toBe(firstAdmission.items);
        expect.soft(warm.placements).toBe(firstAdmission.placements);
    } finally { await hook.unmount(); }
});

it('hands a completed selection read to an area mounted afterward', async () => {
    const { selectMountedWidgetAreaLayout } = await import('@/sync/domains/widgets/widgetAreaLayoutSelection');
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: [
        { id: 'overview', name: 'Overview', items: [] }, { id: 'costs', name: 'Costs', items: [] },
    ] };
    const binding = await renderHook(() => useCorePageWidgetAreaBinding(input));
    let disposeArea: (() => Promise<void>) | undefined;
    try {
        const surface = binding.getCurrent().surface!;
        if (surface.owner.kind !== 'corePage') throw new Error('Expected core page');
        const destination = { ...surface, owner: { ...surface.owner, layoutId: 'costs' } };
        await act(async () => {
            expect(await selectMountedWidgetAreaLayout(destination)).toMatchObject({ ok: true });
        });
        const destinationPath = `/v1/artifacts/${buildWidgetSurfaceArtifactIdV1(destination)}`;
        const beforeMount = layoutReadPaths.filter(path => path === destinationPath).length;
        expect(beforeMount).toBe(1);
        const area = await renderHook(() => useWidgetAreaLayout(binding.getCurrent().port!, input.context));
        disposeArea = area.unmount;
        await vi.waitFor(() => expect(area.getCurrent().state).toMatchObject({ status: 'ready', surface: destination }));
        expect(layoutReadPaths.filter(path => path === destinationPath)).toHaveLength(beforeMount);
    } finally { await disposeArea?.(); await binding.unmount(); }
});

it.each([true, false])('acknowledges selection only when cancellation follows its effect (cancelBeforeSelection=%s)', async cancelBeforeSelection => {
    const { selectMountedWidgetAreaLayout } = await import('@/sync/domains/widgets/widgetAreaLayoutSelection');
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: [
        { id: 'overview', name: 'Overview', items: [] }, { id: 'costs', name: 'Costs', items: [] },
    ] };
    const hook = await renderHook(() => useCorePageWidgetAreaBinding(input));
    try {
        const surface = hook.getCurrent().surface!;
        if (surface.owner.kind !== 'corePage') throw new Error('Expected core page');
        const destination = { ...surface, owner: { ...surface.owner, layoutId: 'costs' } };
        const controller = new AbortController();
        if (cancelBeforeSelection) controller.abort();
        const result = selectMountedWidgetAreaLayout(destination, controller.signal);
        controller.abort();
        await act(async () => { expect(await result).toEqual(cancelBeforeSelection
            ? { ok: false, errorCode: 'cancelled', error: 'cancelled' }
            : { ok: true, result: { surface: destination } }); });
        expect(hook.getCurrent().surface?.owner).toMatchObject({ layoutId: cancelBeforeSelection ? 'overview' : 'costs' });
        expect(layoutReadPaths.filter(path => path === `/v1/artifacts/${buildWidgetSurfaceArtifactIdV1(destination)}`)).toHaveLength(0);
    } finally { await hook.unmount(); }
});

it('re-reads a selected layout if its Artifact changes before the area takes the settled read', async () => {
    const { selectMountedWidgetAreaLayout } = await import('@/sync/domains/widgets/widgetAreaLayoutSelection');
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: [
        { id: 'overview', name: 'Overview', items: [] }, { id: 'costs', name: 'Costs', items: [] },
    ] };
    const binding = await renderHook(() => useCorePageWidgetAreaBinding(input));
    let disposeArea: (() => Promise<void>) | undefined;
    try {
        const surface = binding.getCurrent().surface!;
        if (surface.owner.kind !== 'corePage') throw new Error('Expected core page');
        await act(async () => { expect(await binding.getCurrent().createLayout('alternate', 'Alternate')).toMatchObject({ ok: true }); });
        const destination = { ...surface, owner: { ...surface.owner, layoutId: 'alternate' } };
        const path = `/v1/artifacts/${buildWidgetSurfaceArtifactIdV1(destination)}`;
        const beforeSelection = layoutReadPaths.filter(readPath => readPath === path).length;
        await act(async () => { expect(await selectMountedWidgetAreaLayout(destination)).toMatchObject({ ok: true }); });
        const id = buildWidgetSurfaceArtifactIdV1(destination);
        const original = storage.getState().artifacts[id];
        expect(original).toBeDefined();
        await act(async () => { storage.setState({ artifacts: { ...storage.getState().artifacts, [id]: { ...original! } } }); });
        const beforeMount = layoutReadPaths.filter(readPath => readPath === path).length;
        expect(beforeMount).toBe(beforeSelection + 1);
        const originalPort = binding.getCurrent().port!;
        let mountedLists = 0;
        const port = { ...originalPort, execute: async (...args: Parameters<typeof originalPort.execute>) => {
            if (args[0].actionId === 'widgets.item.list') mountedLists++;
            return originalPort.execute(...args);
        } };
        const area = await renderHook(() => useWidgetAreaLayout(port, input.context));
        disposeArea = area.unmount;
        await vi.waitFor(() => expect(area.getCurrent().state).toMatchObject({ status: 'ready', surface: destination }));
        expect(mountedLists).toBe(1);
        expect(layoutReadPaths.filter(readPath => readPath === path).length).toBeGreaterThan(beforeMount);
    } finally { await disposeArea?.(); await binding.unmount(); }
});

it('keeps a pending view inventory admitted across scroll-driven host callback publication', async () => {
    const { ScrollView } = await import('react-native');
    const entered = createDeferred<void>();
    const settle = createDeferred<void>();
    beforeInventoryRead = async () => { entered.resolve(); await settle.promise; };
    const presets = [{ id: 'agents', name: 'Agents', items: [] }];
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets };
    let current!: Readonly<{ area: ReturnType<typeof useWidgetAreaLayout>; bar: ReturnType<typeof useCorePageWidgetAreaLayoutBar> }>;
    function Host() {
        const [offset, setOffset] = React.useState(0);
        // Republish the host callback without changing its page/Account scope.
        const onSelectLayout = React.useCallback((_layoutId: string) => {}, [offset]);
        const binding = useCorePageWidgetAreaBinding({ ...input, onSelectLayout });
        const area = useWidgetAreaLayout(binding.port!, input.context);
        current = { area, bar: useCorePageWidgetAreaLayoutBar({ binding, area, presets }) };
        return <ScrollView testID="inventory-page" onScroll={event => setOffset(event.nativeEvent.contentOffset.y)} />;
    }
    const screen = await renderScreen(<Host />);
    try {
        await entered.promise;
        await act(async () => { screen.findByTestId('inventory-page')!.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 1800 } } }); });
        await act(async () => { screen.findByTestId('inventory-page')!.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 0 } } }); });
        await act(async () => { settle.resolve(); });
        await vi.waitFor(() => expect(current.bar.inventoryStatus).not.toBe('loading'));
        expect(current.bar.readFailure).toBeUndefined();
        expect(current.bar.inventoryStatus).toBe('ready');
        expect(current.bar.selectedId).toBe('agents');
        expect(current.area.state).toMatchObject({ status: 'ready', surface: { owner: { layoutId: 'agents' } } });
    } finally { settle.resolve(); beforeInventoryRead = undefined; await screen.unmount(); }
});

it('refreshes the layout inventory when its host preset changes', async () => {
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {} };
    const presets = (name: string) => [{ id: 'overview', name, items: [] }];
    const hook = await renderHook(({ name }: { name: string }) => {
        const ownedPresets = React.useMemo(() => presets(name), [name]);
        const binding = useCorePageWidgetAreaBinding({ ...input, presets: ownedPresets });
        return useWidgetAreaLayouts({ surface: binding.surface, execute: binding.executeLayoutAction });
    }, { initialProps: { name: 'Original' } });
    try {
        await vi.waitFor(() => expect(hook.getCurrent().state.dashboards.map(row => row.name)).toEqual(['Original']));
        await hook.rerender({ name: 'Updated' });
        await vi.waitFor(() => expect(hook.getCurrent().state.dashboards.map(row => row.name)).toEqual(['Updated']));
    } finally { await hook.unmount(); }
});

async function mountNamedViewPrompt(
    pageId: string,
    presets: NonNullable<Parameters<typeof useCorePageWidgetAreaBinding>[0]['presets']>,
    displayPresets: Parameters<typeof useCorePageWidgetAreaLayoutBar>[0]['presets'] = presets,
) {
    const input = { serverId: runtime.serverId, pageId, area: 'main', context: {}, presets };
    let bar!: ReturnType<typeof useCorePageWidgetAreaLayoutBar>;
    function Page() {
        const binding = useCorePageWidgetAreaBinding(input);
        const area = useWidgetAreaLayout(binding.port!, input.context);
        bar = useCorePageWidgetAreaLayoutBar({ binding, area, presets: displayPresets });
        return null;
    }
    const screen = await renderMountedCurrentUiContext(<Page />, { withModalProvider: true });
    const submitName = async (name: string) => {
        await vi.waitFor(() => expect(screen.findByTestId('web-prompt-input')).not.toBeNull());
        await act(async () => { screen.findByTestId('web-prompt-input')!.props.onChangeText(name); });
        await screen.pressByTestIdAsync('web-prompt-confirm');
    };
    return { screen, bar: () => bar, submitName };
}

it.each([
    { pageId: 'machines', presetId: 'overview' },
    { pageId: 'public-profile', presetId: 'minimal' },
])('shows the acknowledged personal preset name through the $pageId layout inventory and Rename Action', async ({ pageId, presetId }) => {
    setActionPolicy(normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'widgets.area.layout.rename': ['ui'] } }));
    const presets = [{ id: presetId, name: 'Canonical stock', items: [] }];
    const displayPresets = [{ id: presetId, name: 'Translated stock' }];
    const { screen, bar, submitName } = await mountNamedViewPrompt(pageId, presets, displayPresets);
    try {
        await vi.waitFor(() => expect(bar().actions?.rename).toBeTypeOf('function'));
        expect(bar().selectedName).toBe('Translated stock');
        await act(async () => { await bar().actions!.rename!(); });
        await submitName('My view');
        await vi.waitFor(() => expect(bar().selectedName).toBe('My view'));
        expect(bar().layouts).toMatchObject([{ id: presetId, name: 'My view', isPreset: true }]);
        await act(async () => { await bar().actions!.rename!(); });
        await vi.waitFor(() => expect(screen.findByTestId('web-prompt-input')?.props.value).toBe('My view'));
        await screen.pressByTestIdAsync('web-prompt-cancel');
    } finally { await screen.unmount(); }
});

it('keeps personal layout actions among personal neighbors and selects through the page command', async () => {
    setActionPolicy(normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
        'widgets.area.layout.create': ['ui'], 'widgets.area.layout.reorder': ['ui'], 'widgets.area.layout.delete': ['ui'],
    } }));
    const presets = [{ id: 'overview', name: 'Overview', items: [] }, { id: 'costs', name: 'Costs', items: [] }];
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets };
    const selections: string[] = [];
    const hook = await renderHook(() => {
        const binding = useCorePageWidgetAreaBinding(input);
        const area = useWidgetAreaLayout(binding.port!, input.context);
        const bar = useCorePageWidgetAreaLayoutBar({ binding, area, presets,
            selectLayout: async (id: string) => { selections.push(id); await binding.selectLayout(id); } });
        return { binding, bar };
    });
    try {
        await vi.waitFor(() => expect(hook.getCurrent().bar.inventoryStatus).toBe('ready'));
        expect(hook.getCurrent().bar.personalActions).toBeNull();
        await vi.waitFor(() => expect(hook.getCurrent().bar.actions?.delete).toHaveProperty('disabledReason'));
        await act(async () => {
            expect(await hook.getCurrent().binding.createLayout('first', 'First')).toMatchObject({ ok: true });
            expect(await hook.getCurrent().binding.createLayout('second', 'Second')).toMatchObject({ ok: true });
        });
        await vi.waitFor(() => expect(hook.getCurrent().bar.layouts.map(row => row.id)).toEqual(['overview', 'costs', 'first', 'second']));
        await act(async () => { hook.getCurrent().bar.onSelect('first'); });
        await vi.waitFor(() => expect(hook.getCurrent().bar.selectedId).toBe('first'));
        expect(selections).toEqual(['first']);
        expect(hook.getCurrent().bar.personalActions?.moveBefore).toBeUndefined();
        expect(hook.getCurrent().bar.personalActions?.moveAfter?.name).toBe('Second');
        await act(async () => { hook.getCurrent().bar.onSelect('second'); });
        await vi.waitFor(() => expect(hook.getCurrent().bar.selectedId).toBe('second'));
        expect(hook.getCurrent().bar.personalActions?.moveBefore?.name).toBe('First');
        expect(hook.getCurrent().bar.personalActions?.moveAfter).toBeUndefined();
        await act(async () => { hook.getCurrent().bar.personalActions?.moveBefore?.onPress(); });
        await vi.waitFor(() => expect(hook.getCurrent().bar.layouts.map(row => row.id)).toEqual(['overview', 'costs', 'second', 'first']));
        await act(async () => {
            const deletion = hook.getCurrent().bar.personalActions?.delete;
            if (!deletion || !('onPress' in deletion)) throw new Error('Expected personal-view deletion');
            await deletion.onPress();
        });
        await vi.waitFor(() => expect(hook.getCurrent().bar.selectedId).toBe('overview'));
        expect(hook.getCurrent().bar.layouts.map(row => row.id)).toEqual(['overview', 'costs', 'first']);
        expect(selections).toEqual(['first', 'second', 'overview']);
    } finally { await hook.unmount(); }
});

it.each(['public-profile', 'usage'])('creates and selects a copied view through the %s layout bar', async pageId => {
    const presets = [{ id: 'minimal', name: 'Minimal', items: [] }];
    const { screen, bar, submitName } = await mountNamedViewPrompt(pageId, presets);
    try {
        await vi.waitFor(() => expect(bar().onCreate).toBeTypeOf('function'));
        await act(async () => { await bar().create(); });
        await submitName('Quiet week');
        await vi.waitFor(() => expect(bar().selectedName).toBe('Quiet week'));
        expect(bar().layouts).toHaveLength(2);
        expect(readPresentationNotice()?.severity).not.toBe('error');
    } finally { await screen.unmount(); }
});

type PagePlace = 'in front' | 'beside another page' | 'under a window';
let pagePlace: PagePlace = 'in front';
/** The facts the workspace shell hands its page: a window on top takes input, never the pane's own focus. */
function Destination(props: React.PropsWithChildren) {
    const focused = pagePlace !== 'beside another page';
    return <PluginSurfaceFocusEligibilityProvider active={pagePlace === 'in front'} presentationActive>
        <DestinationInstanceContext.Provider value={{ tabId: 'usage', ref: { kind: 'settings', params: {} }, pathname: '/settings/usage',
            visible: true, focused, isFocused: () => focused }}>{props.children}</DestinationInstanceContext.Provider>
    </PluginSurfaceFocusEligibilityProvider>;
}
beforeEach(() => { pagePlace = 'in front'; });

it.each(['in front', 'beside another page', 'under a window'] as const)('shows the first view after the view on screen is deleted (page %s)', async place => {
    setActionPolicy(normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
        'widgets.area.layout.create': ['ui'], 'widgets.area.layout.delete': ['ui'] } }));
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: createUsageWidgetPresets(),
        onSelectLayout: vi.fn() };
    const hook = await renderHook(() => {
        const binding = useCorePageWidgetAreaBinding(input);
        return { binding, area: useWidgetAreaLayout(binding.port!, input.context) };
    }, { wrapper: Destination });
    try {
        await act(async () => { expect(await hook.getCurrent().binding.createLayout('mine', 'Mine')).toMatchObject({ ok: true }); });
        await act(async () => { expect(await hook.getCurrent().binding.selectLayout('mine')).toMatchObject({ ok: true }); });
        await vi.waitFor(() => expect(hook.getCurrent().area.state).toMatchObject({ status: 'ready', surface: { owner: { layoutId: 'mine' } } }));
        pagePlace = place;
        await hook.rerender();
        const { binding } = hook.getCurrent();
        await act(async () => {
            const read = await binding.port!.execute({ actionId: 'widgets.item.list' });
            const { revision } = WidgetInstanceActionOutputSchemasV1['widgets.item.list'].parse(read.ok ? read.result : null);
            expect(await binding.executeLayoutAction('widgets.area.layout.delete', { surface: binding.surface!, expectedRevision: revision ?? null }))
                .toMatchObject({ ok: true });
        });
        await vi.waitFor(() => expect(hook.getCurrent().area.state).toMatchObject({ status: 'ready',
            surface: { owner: { layoutId: 'overview' } }, items: input.presets[0]!.items }));
        // Otherwise the address belongs to the page or window on top.
        expect(input.onSelectLayout.mock.calls).toEqual(place === 'in front' ? [['mine'], ['overview']] : [['mine']]);
    } finally { await hook.unmount(); }
});

it.each(['in front', 'beside another page', 'under a window'] as const)('shows the first view when the address names a view the Home no longer has (page %s)', async place => {
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: createUsageWidgetPresets(), onSelectLayout: vi.fn() };
    pagePlace = place;
    const hook = await renderHook(() => {
        const [address, setAddress] = React.useState('deleted-elsewhere');
        const binding = useCorePageWidgetAreaBinding({ ...input, initialLayoutId: address,
            onSelectLayout: React.useCallback((id: string) => { input.onSelectLayout(id); setAddress(id); }, []) });
        return useWidgetAreaLayout(binding.port!, input.context);
    }, { wrapper: Destination });
    try {
        await vi.waitFor(() => expect(hook.getCurrent().state).toMatchObject({ status: 'ready',
            surface: { owner: { layoutId: 'overview' } }, items: input.presets[0]!.items }));
        expect(input.onSelectLayout.mock.calls).toEqual(place === 'in front' ? [['overview']] : []);
    } finally { await hook.unmount(); }
});

it.each([500, 503, 'unreachable'] as const)('stays on the view the address names while its read is held and after it fails (%s)', async failure => {
    const surface = { serverId: runtime.serverId, accountId: 'account-a',
        owner: { kind: 'corePage' as const, pageId: 'usage', area: 'main', layoutId: 'mine' } };
    const layout = { v: 1 as const, surface, name: 'Mine', items: [] };
    artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id: buildWidgetSurfaceArtifactIdV1(surface), isDecrypted: true,
        rawHeader: buildWidgetSurfaceArtifactHeaderV1(layout), header: { title: 'Mine' }, title: 'Mine',
        body: JSON.stringify(layout), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, 'account-a'));
    const entered = createDeferred<void>();
    const held = createDeferred<void>();
    beforeArtifactRead = async () => { entered.resolve(); await held.promise; };
    if (failure === 'unreachable') artifactReadError = new TypeError('Failed to fetch');
    else { artifactReadFails = true; artifactReadFailureStatus = failure; }
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: createUsageWidgetPresets(),
        initialLayoutId: 'mine', onSelectLayout: vi.fn() };
    const hook = await renderHook(() => {
        const binding = useCorePageWidgetAreaBinding(input);
        return { binding, area: useWidgetAreaLayout(binding.port!, input.context) };
    }, { wrapper: Destination });
    const named = () => {
        expect(hook.getCurrent().binding.surface).toEqual(surface);
        expect(input.onSelectLayout).not.toHaveBeenCalled();
    };
    try {
        await entered.promise;
        expect(hook.getCurrent().area.state.status).toBe('loading');
        named();
        held.resolve();
        await vi.waitFor(() => expect(hook.getCurrent().area.state.status).toBe('unavailable'));
        named();
        artifactReadFails = false;
        artifactReadError = undefined;
        await act(async () => { await hook.getCurrent().area.reload(); });
        await vi.waitFor(() => expect(hook.getCurrent().area.state).toMatchObject({ status: 'ready', surface: { owner: { layoutId: 'mine' } } }));
        named();
    } finally { held.resolve(); await hook.unmount(); }
});

it('reports the typed refusal when a new view is created but cannot be selected', async () => {
    setActionPolicy(normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'widgets.area.layout.create': ['ui'] }, actions: {
        'widgets.area.layout.select': { disabledSurfaces: ['ui'] },
    } }));
    const presets = [{ id: 'minimal', name: 'Minimal', items: [] }];
    const { screen, bar, submitName } = await mountNamedViewPrompt('public-profile', presets);
    try {
        await vi.waitFor(() => expect(bar().onCreate).toBeTypeOf('function'));
        await act(async () => { await bar().create(); });
        await submitName('Quiet week');
        await vi.waitFor(() => expect(bar().layouts.map(layout => layout.name)).toContain('Quiet week'));
        await vi.waitFor(() => expect(readPresentationNotices()).toContainEqual(expect.objectContaining({
            key: 'widget-area-layout:outcome', severity: 'error',
        })));
        expect(bar().selectedId).toBe('minimal');
    } finally { await screen.unmount(); }
});

it.each([500, 503, 'AbortError', 'invalidRecord', 'batch503', 'batch403'] as const)('never restores Costs after Work HTTP %s and Retry reads Work', async status => {
    const destinationRead = createDeferred<void>();
    let inventory!: ReturnType<typeof useCorePageWidgetAreaLayoutBar>;
    let encryptedHome: Awaited<ReturnType<typeof serveActionHomes>> | undefined;
    if (status === 'batch503' || status === 'batch403') {
        const secret = new Uint8Array(32).fill(24);
        const boundary = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'e2ee' });
        encryptedHome = await serveActionHomes({ homes: [{ key: 'encrypted', serverUrl: 'https://layout-read-e2ee.test',
            accountId: 'account-a', accountMode: 'e2ee', credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: 'account-a' })).toString('base64url')}.signature`,
                secret: encodeBase64(secret, 'base64url') },
            encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret }) }],
            route: async request => {
                const init = { method: request.method, headers: request.headers, signal: request.signal,
                    ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) };
                return await artifactHttp(request.url, init, boundary)
                    ?? createEmptyAccountBootstrapHttpResponse(request.path, init) ?? undefined;
            } });
    }
    const input = { serverId: encryptedHome?.homes.encrypted!.id ?? runtime.serverId, pageId: 'usage', area: 'main', initialLayoutId: 'costs', context: {}, presets: ['costs', 'work'].map(id => ({
        id, name: id, items: [{ kind: 'widget' as const, instance: { v: 1 as const, id: `${id}-body`,
            definition: { kind: 'builtin' as const, id: 'project_about' }, bindings: {} } }],
    })) };
    let current!: { binding: ReturnType<typeof useCorePageWidgetAreaBinding>; layout: ReturnType<typeof useWidgetAreaLayout> };
    function Composition() {
        const binding = useCorePageWidgetAreaBinding(input);
        // Observe the automatic read's settlement; do not issue a second read to make it finish.
        const port = React.useMemo<WidgetAreaPort | null>(() => {
            const original = binding.port;
            return original && { ...original, execute: async (operation, signal, target) => {
                try { return await original.execute(operation, signal, target); }
                finally {
                    if (operation.actionId === 'widgets.item.list' && original.surface?.owner.kind === 'corePage'
                        && original.surface.owner.layoutId === 'work') destinationRead.resolve();
                }
            } };
        }, [binding.port]);
        const layout = useWidgetAreaLayout(port!, input.context);
        inventory = useCorePageWidgetAreaLayoutBar({ binding, area: layout, presets: input.presets });
        current = { binding, layout };
        return <WidgetArea port={port} context={input.context} layout={layout} geometry="grid"
            title="Usage" surfaceName="Usage" testID="core.area" />;
    }
    const screen = await renderScreen(<Composition />);
    try {
        await vi.waitFor(() => expect(current.layout.state).toMatchObject({ status: 'ready', surface: { owner: { layoutId: 'costs' } } }));
        await vi.waitFor(() => expect(inventory.inventoryStatus).toBe('ready'));
        if (status === 'AbortError') artifactReadError = new DOMException('Superseded layout read', 'AbortError');
        else if (status === 'invalidRecord') artifactReadInvalid = true;
        else if (status === 'batch503' || status === 'batch403') {
            artifactBatchFailureStatus = status === 'batch403' ? 403 : 503;
            artifactBatchReadFails = true;
        }
        else { artifactReadFailureStatus = status; artifactReadFails = true; }
        await act(async () => { await current.binding.selectLayout('work'); });
        expect(current.binding.surface).toMatchObject({ owner: { layoutId: 'work' } });
        expect(inventory.selectedId).toBe('work');
        await act(async () => { await destinationRead.promise; });
        // Selection changes document identity. Only a refresh of the SAME view may retain its cards.
        await vi.waitFor(() => expect(current.layout.state).toMatchObject({ status: 'unavailable',
            reasonCode: status === 'AbortError' ? 'cancelled' : status === 'invalidRecord' ? 'invalid_widget_area_record'
                : status === 503 || status === 'batch503' ? 'database_transaction_timeout'
                    : status === 'batch403' ? 'artifact_content_unavailable' : 'widget_area_unavailable' }));
        expect(screen.findAllHostsByTestId('core.area.readFailed')).toHaveLength(0);
        expect(screen.findByTestId('core.area.unavailable')).not.toBeNull();
        expect(screen.findByTestId('core.area.widget.costs-body.body')).toBeNull();
        artifactReadFails = false;
        artifactReadError = undefined;
        artifactReadInvalid = false;
        artifactBatchReadFails = false;
        await screen.pressByTestIdAsync('core.area.retry');
        await vi.waitFor(() => expect(current.layout.state).toMatchObject({ status: 'ready', surface: { owner: { layoutId: 'work' } } }));
        expect(current.layout.state).not.toHaveProperty('readFailure');
        expect(screen.findByTestId('core.area.widget.work-body.body')).not.toBeNull();
        expect(screen.findByTestId('core.area.widget.costs-body.body')).toBeNull();
    } finally { artifactReadFails = false; artifactReadError = undefined; artifactReadInvalid = false; artifactBatchReadFails = false;
        await screen.unmount(); await encryptedHome?.dispose(); }
});

it('re-admits the Usage area on reconnect while its pre-reconnect Artifact read is held', async () => {
    const entered = createDeferred<void>();
    const held = createDeferred<void>();
    let reads = 0;
    beforeArtifactRead = async () => {
        if (++reads === 1) { entered.resolve(); await held.promise; }
    };
    const names = Object.fromEntries(USAGE_WIDGET_PRESET_IDS.map(id => [id, id])) as Record<(typeof USAGE_WIDGET_PRESET_IDS)[number], string>;
    const providedContext = {};
    const hook = await renderHook(() => {
        const binding = useUsageWidgetAreaBinding({ serverId: runtime.serverId, providedContext, names });
        return { binding, layout: useWidgetAreaLayout(binding.port!, binding.context) };
    });
    try {
        await entered.promise;
        expect(hook.getCurrent().layout.state.status).toBe('loading');
        await act(async () => { publishHomeAccountChange(runtime.serverId, undefined, { source: 'connected' }); });
        await vi.waitFor(() => expect(hook.getCurrent().layout.state).toMatchObject({
            status: 'ready', context: hook.getCurrent().binding.context,
        }));
        expect(reads).toBe(2);
        held.resolve();
        await act(async () => { await held.promise; });
        expect(hook.getCurrent().layout.state.status).toBe('ready');
        expect(hook.getCurrent().layout.state).not.toHaveProperty('readFailure');
    } finally { held.resolve(); beforeArtifactRead = undefined; await hook.unmount(); }
});

it('retries the latest Usage period and Machine scope after a failed fourth switch', async () => {
    const names = Object.fromEntries(USAGE_WIDGET_PRESET_IDS.map(id => [id, id])) as Record<typeof USAGE_WIDGET_PRESET_IDS[number], string>;
    const hook = await renderHook(({ period, machine }: { period: '7days' | '30days'; machine?: string }) => {
        const providedContext = React.useMemo(() => readUsageWidgetPageContext(readUsageWidgetPageScope(normalizeUsageQuery({
            period: { relative: period }, ...(machine ? { machines: [machine] } : {}),
        }))), [period, machine]);
        const binding = useUsageWidgetAreaBinding({ serverId: runtime.serverId, providedContext, names });
        return { binding, layout: useWidgetAreaLayout(binding.port!, binding.context) };
    }, { initialProps: { period: '7days' as '7days' | '30days', machine: undefined as string | undefined } });
    const settled = () => vi.waitFor(() => {
        expect(hook.getCurrent().layout.state).toMatchObject({ status: 'ready', context: hook.getCurrent().binding.context });
        expect(hook.getCurrent().layout.state).not.toHaveProperty('readFailure');
    });
    try {
        await settled();
        await hook.rerender({ period: '30days', machine: undefined });
        await settled();
        await hook.rerender({ period: '30days', machine: 'machine-a' });
        await settled();
        await hook.rerender({ period: '7days', machine: 'machine-a' });
        await settled();
        const admitted = hook.getCurrent().layout.state;
        artifactReadFails = true;
        artifactBatchFailureStatus = 500;
        artifactBatchReadFails = true;
        await hook.rerender({ period: '30days', machine: 'machine-a' });
        await act(async () => { await hook.getCurrent().layout.reload(); });
        await vi.waitFor(() => expect(hook.getCurrent().layout.state).toMatchObject({
            status: 'ready', readFailure: { reasonCode: 'widget_area_unavailable' },
        }));
        expect(hook.getCurrent().layout.state).toMatchObject({ context: admitted.status === 'ready' ? admitted.context : {} });
        // Retry while the boundary is still failing must make a fresh request too.
        let requests = layoutReadRequests;
        await act(async () => {
            expect(await hook.getCurrent().layout.reload()).toMatchObject({ status: 'unavailable', reasonCode: 'widget_area_unavailable' });
        });
        expect(layoutReadRequests).toBeGreaterThan(requests);
        artifactReadFails = false;
        artifactBatchReadFails = false;
        await act(async () => {
            expect(await hook.getCurrent().binding.port!.execute({ actionId: 'widgets.item.list' })).toMatchObject({ ok: true });
        });
        requests = layoutReadRequests;
        await act(async () => { await hook.getCurrent().layout.reload(); });
        expect(layoutReadRequests).toBeGreaterThan(requests);
        await settled();
    } finally { artifactReadFails = false; artifactBatchReadFails = false; await hook.unmount(); }
});

it('resolves widget Refresh from a warm Usage layout without a second Artifact read', async () => {
    const names = Object.fromEntries(USAGE_WIDGET_PRESET_IDS.map(id => [id, id])) as Record<typeof USAGE_WIDGET_PRESET_IDS[number], string>;
    const providedContext = readUsageWidgetPageContext(readUsageWidgetPageScope(normalizeUsageQuery({ period: { relative: '7days' } })));
    const hook = await renderHook(() => {
        const binding = useUsageWidgetAreaBinding({ serverId: runtime.serverId, providedContext, names });
        return { binding, layout: useWidgetAreaLayout(binding.port!, binding.context) };
    });
    try {
        await vi.waitFor(() => expect(hook.getCurrent().layout.state.status).toBe('ready'));
        const { binding, layout } = hook.getCurrent();
        if (!binding.surface || layout.state.status !== 'ready') throw new Error('Expected the mounted Usage preset');
        const instance = layout.state.placements.find(row => row.instance.definition.kind === 'builtin')?.instance;
        if (!instance) throw new Error('Expected a native Usage widget');
        const reads = layoutReadRequests;
        const result = await createDefaultActionExecutor().execute('widgets.item.refresh', { ref: { surface: binding.surface, instanceId: instance.id } }, {
            surface: 'ui', authority: 'present_user', serverId: runtime.serverId, expectedAccountId: 'account-a',
        });
        expect(result).toMatchObject({ ok: false, errorCode: 'widget_refresh_unavailable' });
        expect(layoutReadRequests - reads).toBe(1);
    } finally { await hook.unmount(); }
});

it('keeps admitted widget frames still when the Usage cost basis settles and shows layout recovery', async () => {
    const { UsagePageCaptionHost, useUsageCostBasisChipRepeatsPage } = await import('@/components/settings/usage/widgets/usageBodyKit');
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: [
        { id: 'overview', name: 'Overview', items: [{ kind: 'widget' as const, instance: {
            v: 1 as const, id: 'displayed', definition: { kind: 'builtin' as const, id: 'project_about' }, bindings: {},
        } }] },
    ] };
    let current!: { binding: ReturnType<typeof useCorePageWidgetAreaBinding>; layout: ReturnType<typeof useWidgetAreaLayout> };
    const dashboard = { addLabel: 'Add widget', emptyTitle: 'No widgets' };
    const BasisChip = React.memo(function BasisChip() {
        return useUsageCostBasisChipRepeatsPage('api_equivalent', false) ? null : <span />;
    });
    function Composition({ header, costBasisKind }: Readonly<{ header: number; costBasisKind: string | null }>) {
        const binding = useCorePageWidgetAreaBinding(input);
        const layout = useWidgetAreaLayout(binding.port!, input.context);
        current = { binding, layout };
        return <>
            <header>{header}</header>
            <UsagePageCaptionHost metric="cost" basisSaid costBasisKind={costBasisKind}>
                <BasisChip />
                <WidgetArea port={binding.port} context={input.context} layout={layout} geometry="grid"
                    title="Overview" surfaceName="Overview" dashboard={dashboard} testID="core.area" />
            </UsagePageCaptionHost>
        </>;
    }
    const counts = createCommittedFiberRenderCounter();
    let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;
    function renderArrival(header: number, costBasisKind: string | null = null) {
        return <React.Profiler id="core-page" onRender={() => { if (readRoot) counts.onCommitRoot(readRoot()); }}>
            <Composition header={header} costBasisKind={costBasisKind} />
        </React.Profiler>;
    }
    const screen = await renderScreen(renderArrival(0));
    readRoot = readTestRendererRoot(screen.tree.root);
    try {
        await vi.waitFor(() => expect(current.layout.state).toMatchObject({ status: 'ready', placements: [{ instance: { id: 'displayed' } }] }));
        const admitted = current.layout.state;
        const body = screen.findByTestId('core.area.widget.displayed.body');
        expect(body).not.toBeNull();
        counts.start();
        for (let arrival = 1; arrival <= 3; arrival += 1) await screen.update(renderArrival(arrival));
        counts.stop();
        expect(counts.read().renders.get('WidgetAreaWithLayout') ?? 0).toBe(0);
        expect(screen.findByType(BasisChip).children).toHaveLength(1);
        counts.start();
        await screen.update(renderArrival(3, 'api_equivalent'));
        expect(screen.findByType(BasisChip).children).toHaveLength(0);
        await screen.update(renderArrival(3));
        expect(screen.findByType(BasisChip).children).toHaveLength(1);
        counts.stop();
        expect(counts.read().renders.get('WidgetAreaItem') ?? 0).toBe(0);
        artifactReadFails = true;
        await act(async () => {
            expect(await current.layout.reload()).toMatchObject({ status: 'unavailable', reasonCode: 'widget_area_unavailable' });
        });
        const failed = current.layout.state;
        expect(failed).toMatchObject({ status: 'ready', readFailure: { reasonCode: 'widget_area_unavailable' } });
        expect(failed.status === 'ready' && admitted.status === 'ready' && failed.placements === admitted.placements).toBe(true);
        expect(failed.status === 'ready' && failed.isReadPending()).toBe(false);
        expect(admitted.status === 'ready' && admitted.isCurrent()).toBe(true);
        expect(screen.findByTestId('core.area.widget.displayed.body')).toBe(body);
        expect(screen.findByTestId('core.area.readFailed')).not.toBeNull();
        artifactReadFails = false;
        await screen.pressByTestIdAsync('core.area.retry');
        await vi.waitFor(() => expect(screen.findByTestId('core.area.readFailed')).toBeNull());
        expect(screen.findByTestId('core.area.widget.displayed.body')).toBe(body);
        expect(current.layout.state).not.toHaveProperty('readFailure');
        await act(async () => {
            expect(await current.binding.port!.execute({ actionId: 'widgets.item.rename', instanceId: 'displayed', displayName: 'Recovered' }))
                .toMatchObject({ ok: true });
        });
        await act(async () => {
            await current.layout.reload();
        });
        await vi.waitFor(() => expect(current.layout.state).toMatchObject({ status: 'ready', placements: [{ instance: { displayName: 'Recovered' } }] }));
    } finally { artifactReadFails = false; await screen.unmount(); }
});

it.each(['desktop dismissal', 'phone Done', 'bound phone dismissal'] as const)(
    'closes the retained Add gallery through %s after a layout refresh refuses access', async dismissal => {
    const { Popover } = await import('@/components/ui/popover/Popover');
    const { WidgetAddSurface } = await import('../add/WidgetAddSurface');
    const { WidgetSheetShell } = await import('../flow/WidgetFlowShell');
    const { BaseModal } = await import('@/modal/components/BaseModal');
    const { Dimensions } = await import('react-native');
    const phone = dismissal !== 'desktop dismissal';
    const originalDimensions = Dimensions.get('window');
    const dimensions = phone ? vi.spyOn(Dimensions, 'get').mockReturnValue({ ...originalDimensions, width: 390, height: 844 }) : null;
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: [{ id: 'overview', name: 'Overview', items: [] }] };
    let ready = false;
    let reload!: ReturnType<typeof useWidgetAreaLayout>['reload'];
    function Area() {
        const { port } = useCorePageWidgetAreaBinding(input);
        const layout = useWidgetAreaLayout(port!, input.context);
        ready = layout.state.status === 'ready';
        reload = layout.reload;
        return <WidgetArea port={port} context={input.context} layout={layout} geometry="grid"
            title="Overview" surfaceName="Overview" testID="core.area" />;
    }
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        const mounted = await (dismissal === 'bound phone dismissal'
            ? renderMountedCurrentUiContext(<Area />)
            : renderScreen(<Area />));
        screen = mounted;
        const gallery = () => mounted.findAllByType(WidgetAddSurface).find(node => node.props.testID === 'core.area.addPopover');
        await vi.waitFor(() => expect(ready).toBe(true));
        await screen.pressByTestIdAsync('core.area.add');
        expect(gallery()).toBeDefined();
        artifactReadFails = true;
        await act(async () => { await reload(); });
        expect(screen.findByTestId('core.area.readFailed')).not.toBeNull();
        expect(gallery()).toBeDefined();
        artifactReadFailureStatus = 403;
        await act(async () => { await reload(); });
        expect(screen.findByTestId('core.area.unavailable')).not.toBeNull();
        expect(gallery()).toBeDefined();
        if (dismissal === 'phone Done') {
            await screen.pressByTestIdAsync('core.area.addPopover.done');
        } else if (dismissal === 'bound phone dismissal') {
            const modal = gallery()!.findByType(WidgetSheetShell).findByType(BaseModal);
            const { onClose } = modal.props;
            if (!onClose) throw new Error('Expected the widget sheet to expose a close callback');
            await act(async () => { onClose(); });
        } else {
            const popover = gallery()!.findByType(Popover);
            const { onRequestClose } = popover.props;
            if (!onRequestClose) throw new Error('Expected the widget popover to expose a close callback');
            await act(async () => { onRequestClose(); });
        }
        expect(gallery()).toBeUndefined();
        expect(screen.findByTestId('core.area.unavailable')).not.toBeNull();
    } finally {
        artifactReadFails = false;
        try { await screen?.unmount(); }
        finally { dimensions?.mockRestore(); }
    }
});

it.each(['account retirement', 'server deactivation', 'unmount'] as const)('refuses admitted core-page writes from a captured port after %s', async retirement => {
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const snapshot = getActiveServerSnapshot();
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: [
        { id: 'overview', name: 'Overview', items: [{ kind: 'widget' as const, instance: {
            v: 1 as const, id: 'displayed', definition: { kind: 'builtin' as const, id: 'project_about' }, bindings: {},
        } }] },
    ] };
    const hook = await renderHook(() => useCorePageWidgetAreaBinding(input));
    let unmounted = false;
    try {
        const port = hook.getCurrent().port!;
        const target = { surface: hook.getCurrent().surface!, context: input.context };
        const artifactId = buildWidgetSurfaceArtifactIdV1(target.surface);
        // This exact admitted outward-write path must work while its owner is mounted and current.
        await act(async () => {
            const control = await port.execute({ actionId: 'widgets.item.rename', instanceId: 'displayed', displayName: 'Admitted control' }, undefined, target);
            expect(control).toMatchObject({ ok: true });
        });
        const persisted = artifacts.readPlainBody(artifactId);
        expect(persisted).not.toBeNull();
        expect(JSON.parse(persisted!)).toMatchObject({ items: [{ instance: { displayName: 'Admitted control' } }] });
        if (retirement === 'unmount') {
            await hook.unmount();
            unmounted = true;
        } else {
            await act(async () => {
                if (retirement === 'account retirement') retireActiveServerAccountScopeLifetime();
                else publishAppliedActiveServerSnapshot(snapshot, false);
            });
        }
        expect(await port.execute({ actionId: 'widgets.item.rename', instanceId: 'displayed', displayName: 'Retired write' }, undefined, target))
            .toMatchObject({ ok: false, errorCode: 'widget_area_scope_retired' });
        expect(artifacts.readPlainBody(artifactId)).toBe(persisted);
    } finally {
        if (!unmounted) await hook.unmount();
    }
});

it('renews named layouts after same-Account activation without a Profile scope change', async () => {
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const snapshot = getActiveServerSnapshot();
    publishAppliedActiveServerSnapshot(snapshot, false);
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: [{ id: 'overview', name: 'Overview', items: [] }] };
    const hook = await renderHook(() => {
        const binding = useCorePageWidgetAreaBinding(input);
        return { binding, layouts: useWidgetAreaLayouts({ surface: binding.surface, execute: binding.executeLayoutAction }) };
    });
    try {
        expect(hook.getCurrent().binding.surface).toBeNull();
        await act(async () => { publishAppliedActiveServerSnapshot(snapshot); });
        await vi.waitFor(() => expect(hook.getCurrent().layouts.state.dashboards.map(row => row.name)).toEqual(['Overview']));
        const retiredPort = hook.getCurrent().binding.port!;
        await act(async () => { publishAppliedActiveServerSnapshot(snapshot, false); });
        expect(hook.getCurrent().binding.surface).toBeNull();
        expect(await retiredPort.execute({ actionId: 'widgets.item.list' })).toMatchObject({ ok: false, errorCode: 'widget_area_scope_retired' });
        await act(async () => { publishAppliedActiveServerSnapshot(snapshot); });
        await vi.waitFor(() => expect(hook.getCurrent().layouts.state.dashboards.map(row => row.name)).toEqual(['Overview']));
    } finally { await hook.unmount(); publishAppliedActiveServerSnapshot(snapshot); }
});

it('keeps an untouched Usage widget unchanged while its configured UI edit awaits native confirmation', async () => {
    setActionPolicy(normalizeActionsSettingsV1({ v: 1,
        actions: { 'widgets.item.rename': { approvalRequiredSurfaces: ['ui'] } },
    }));
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: [
        { id: 'overview', name: 'Overview', items: [{ kind: 'widget' as const, instance: {
            v: 1 as const, id: 'displayed', definition: { kind: 'builtin' as const, id: 'project_about' }, bindings: {},
        } }] },
    ] };
    let binding!: ReturnType<typeof useCorePageWidgetAreaBinding>;
    function Page() { binding = useCorePageWidgetAreaBinding(input); return null; }
    const screen = await renderScreen(<ModalProvider><Page /></ModalProvider>);
    try {
        const surface = binding.surface!;
        let pending!: ReturnType<NonNullable<typeof binding.port>['execute']>;
        await act(async () => { pending = binding.port!.execute({ actionId: 'widgets.item.rename', instanceId: 'displayed', displayName: 'Personal' }); });
        await vi.waitFor(() => expect(screen.findByTestId('actions.confirmation-review.decision-reject')).not.toBeNull());
        expect(artifacts.readPlainBody(buildWidgetSurfaceArtifactIdV1(surface))).toBeNull();
        expect(artifacts.list()).toEqual([]);
        await screen.pressByTestIdAsync('actions.confirmation-review.decision-reject');
        await expect(pending).resolves.toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        expect(artifacts.readPlainBody(buildWidgetSurfaceArtifactIdV1(surface))).toBeNull();
    } finally { await screen.unmount(); }
});

it('keeps a new Usage view unapplied while native confirmation is open', async () => {
    setActionPolicy(normalizeActionsSettingsV1({ v: 1,
        actions: { 'widgets.area.layout.create': { approvalRequiredSurfaces: ['ui'] } },
    }));
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: [
        { id: 'overview', name: 'Overview', items: [] },
    ] };
    let current!: { binding: ReturnType<typeof useCorePageWidgetAreaBinding>; layouts: ReturnType<typeof useWidgetAreaLayouts> };
    function Page() {
        const binding = useCorePageWidgetAreaBinding(input);
        current = { binding, layouts: useWidgetAreaLayouts({ surface: binding.surface, execute: binding.executeLayoutAction }) };
        return null;
    }
    const screen = await renderScreen(<ModalProvider><Page /></ModalProvider>);
    try {
        await vi.waitFor(() => expect(current.layouts.state.status).toBe('ready'));
        let created!: ReturnType<typeof current.layouts.create>;
        await act(async () => { created = current.layouts.create('Personal', current.binding.surface!); });
        await vi.waitFor(() => expect(screen.findByTestId('actions.confirmation-review.decision-reject')).not.toBeNull());
        expect(current.layouts.state.dashboards.map(row => row.name)).toEqual(['Overview']);
        expect(current.layouts.approvalId).toBeNull();
        expect(artifacts.list()).toEqual([]);
        await screen.pressByTestIdAsync('actions.confirmation-review.decision-reject');
        await expect(created).resolves.toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        expect(current.layouts.state.dashboards.map(row => row.name)).toEqual(['Overview']);
    } finally { await screen.unmount(); }
});

it('keeps an edited preset and offers no Undo while Reset awaits native confirmation', async () => {
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: [
        { id: 'overview', name: 'Overview', items: [{ kind: 'widget' as const, instance: {
            v: 1 as const, id: 'displayed', definition: { kind: 'builtin' as const, id: 'project_about' }, bindings: {},
        } }] },
    ] };
    let binding: ReturnType<typeof useCorePageWidgetAreaBinding> | undefined;
    function Composition() {
        binding = useCorePageWidgetAreaBinding(input);
        return binding.surface ? <WidgetAreaPresetLine preset={{ id: 'overview', name: 'Overview', isEdited: true, changes: [] }}
            surface={binding.surface} presetActions={binding} testID="pending.preset" /> : null;
    }
    const screen = await renderScreen(<ModalProvider><Composition /></ModalProvider>);
    try {
        const port = binding!.port!;
        await act(async () => { expect(await port.execute({ actionId: 'widgets.item.rename', instanceId: 'displayed', displayName: 'Personal' })).toMatchObject({ ok: true }); });
        const artifactId = buildWidgetSurfaceArtifactIdV1(binding!.surface!);
        const before = artifacts.readPlainBody(artifactId);
        setActionPolicy(normalizeActionsSettingsV1({ v: 1,
            actions: { 'widgets.area.layout.reset': { approvalRequiredSurfaces: ['ui'] } },
        }));
        await screen.pressByTestIdAsync('pending.preset.reset');
        await vi.waitFor(() => expect(screen.findByTestId('actions.confirmation-review.decision-reject')).not.toBeNull());
        expect(readPresentationNotice()?.undo).toBeUndefined();
        expect(artifacts.readPlainBody(artifactId)).toBe(before);
        expect(artifacts.list().map(row => row.id)).toEqual([artifactId]);
        await screen.pressByTestIdAsync('actions.confirmation-review.decision-reject');
        expect(artifacts.readPlainBody(artifactId)).toBe(before);
        expect(readPresentationNotice()?.undo).toBeUndefined();
    } finally { await screen.unmount(); }
});

it('retains the selected user view while Delete awaits native confirmation', async () => {
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: [
        { id: 'overview', name: 'Overview', items: [] },
    ] };
    let current!: { binding: ReturnType<typeof useCorePageWidgetAreaBinding>; layouts: ReturnType<typeof useWidgetAreaLayouts> };
    function Page() {
        const binding = useCorePageWidgetAreaBinding(input);
        current = { binding, layouts: useWidgetAreaLayouts({ surface: binding.surface, execute: binding.executeLayoutAction }) };
        return null;
    }
    const screen = await renderScreen(<ModalProvider><Page /></ModalProvider>);
    try {
        await act(async () => { expect(await current.binding.createLayout('personal', 'Personal')).toMatchObject({ ok: true }); });
        await act(async () => { await current.layouts.reload(); });
        await vi.waitFor(() => expect(current.layouts.state.dashboards.some(row => row.name === 'Personal')).toBe(true));
        const personal = current.layouts.state.dashboards.find(row => row.name === 'Personal')!;
        const before = artifacts.readPlainBody(personal.artifactId);
        await act(async () => { expect(await current.binding.selectLayout('personal')).toMatchObject({ ok: true }); });
        setActionPolicy(normalizeActionsSettingsV1({ v: 1,
            actions: { 'widgets.area.layout.delete': { approvalRequiredSurfaces: ['ui'] } },
        }));
        let removed!: ReturnType<typeof current.layouts.remove>;
        await act(async () => { removed = current.layouts.remove(personal); });
        await vi.waitFor(() => expect(screen.findByTestId('actions.confirmation-review.decision-reject')).not.toBeNull());
        expect(current.binding.surface).toMatchObject({ owner: { layoutId: 'personal' } });
        expect(artifacts.readPlainBody(personal.artifactId)).toBe(before);
        expect(current.layouts.approvalId).toBeNull();
        expect(artifacts.list().map(row => row.id)).toEqual([personal.artifactId]);
        await screen.pressByTestIdAsync('actions.confirmation-review.decision-reject');
        await expect(removed).resolves.toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        expect(current.binding.surface).toMatchObject({ owner: { layoutId: 'personal' } });
        expect(artifacts.readPlainBody(personal.artifactId)).toBe(before);
    } finally { await screen.unmount(); }
});

it('reads the route-selected preset on the first admitted surface without first reading Overview', async () => {
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, initialLayoutId: 'work', presets: [
        { id: 'overview', name: 'Overview', items: [] },
        { id: 'work', name: 'Work', items: [{ kind: 'widget' as const, instance: {
            v: 1 as const, id: 'work-body', definition: { kind: 'builtin' as const, id: 'project_about' }, bindings: {},
        } }] },
    ] };
    const hook = await renderHook(() => {
        const binding = useCorePageWidgetAreaBinding(input);
        return { binding, layout: useWidgetAreaLayout(binding.port!, input.context) };
    });
    expect(hook.getCurrent().binding.surface).toMatchObject({ owner: { layoutId: 'work' } });
    await vi.waitFor(() => expect(hook.getCurrent().layout.state).toMatchObject({ status: 'ready',
        surface: { owner: { layoutId: 'work' } }, placements: [{ instance: { id: 'work-body' } }] }));
    expect(artifacts.list()).toEqual([]);
    await hook.unmount();
});

it('resets and copies the exact displayed view while a different view is selected', async () => {
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: [
        { id: 'overview', name: 'Overview', items: [{ kind: 'widget' as const, instance: {
            v: 1 as const, id: 'displayed', definition: { kind: 'builtin' as const, id: 'project_about' }, bindings: {},
        } }] }, { id: 'work', name: 'Work', items: [] },
    ] };
    const hook = await renderHook(() => useCorePageWidgetAreaBinding(input));
    const displayed = hook.getCurrent().surface!;
    expect(await hook.getCurrent().port!.execute({ actionId: 'widgets.item.rename', instanceId: 'displayed', displayName: 'Personal' })).toMatchObject({ ok: true });
    await act(async () => { expect(await hook.getCurrent().selectLayout('work')).toMatchObject({ ok: true }); });
    const copy = await hook.getCurrent().executeLayoutAction('widgets.area.layout.create', {
        surface: hook.getCurrent().surface, layoutId: 'copy', name: 'Copy', fromSurface: displayed,
    });
    expect(copy).toMatchObject({ ok: true });
    if (!copy.ok) throw new Error(copy.errorCode);
    const copied = WidgetInstanceActionOutputSchemasV1['widgets.area.layout.create'].parse(copy.result);
    expect(JSON.parse(artifacts.readPlainBody(copied.artifactId)!)).toMatchObject({ items: [{ instance: { id: 'displayed', displayName: 'Personal' } }] });
    expect(await hook.getCurrent().port!.execute({ actionId: 'widgets.item.rename', instanceId: 'displayed', displayName: 'Edited displayed' }, undefined,
        { surface: displayed, context: input.context })).toMatchObject({ ok: true });
    expect(JSON.parse(artifacts.readPlainBody(buildWidgetSurfaceArtifactIdV1(displayed))!)).toMatchObject({ items: [{ instance: { displayName: 'Edited displayed' } }] });
    expect(await hook.getCurrent().port!.execute({ actionId: 'widgets.item.rename', instanceId: 'displayed', displayName: 'Wrong owner' }, undefined,
        { surface: { ...displayed, accountId: 'other-account' }, context: input.context })).toMatchObject({ ok: false });
    const reset = await hook.getCurrent().resetPreset(displayed);
    expect(reset).toMatchObject({ ok: true, result: { undo: { surface: displayed } } });
    expect(hook.getCurrent().surface).toMatchObject({ owner: { layoutId: 'work' } });
    await hook.unmount();
});

it('updates the mounted core-page model after removing both children from a group without remounting', async () => {
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: [
        { id: 'overview', name: 'Overview', items: [{ kind: 'group' as const, id: 'group', children: ['first', 'last'].map(id => ({
            kind: 'widget' as const, frameStyle: 'card' as const,
            instance: { v: 1 as const, id, definition: { kind: 'builtin' as const, id: 'project_about' }, bindings: {} },
        })) }] },
    ] };
    const hook = await renderHook(() => {
        const binding = useCorePageWidgetAreaBinding(input);
        const layout = useWidgetAreaLayout(binding.port!, input.context);
        return { binding, layout };
    });
    await vi.waitFor(() => expect(hook.getCurrent().layout.state).toMatchObject({ status: 'ready', items: [{ kind: 'group' }] }));
    await act(async () => {
        expect(await hook.getCurrent().binding.createLayout('personal', 'Personal')).toMatchObject({ ok: true });
        expect(await hook.getCurrent().binding.selectLayout('personal')).toMatchObject({ ok: true });
    });
    await vi.waitFor(() => expect(hook.getCurrent().layout.state).toMatchObject({ status: 'ready', documentState: 'present',
        surface: { owner: { layoutId: 'personal' } }, items: [{ kind: 'group' }] }));
    for (const id of ['first', 'last']) {
        let acknowledgement: ReturnType<ReturnType<typeof hook.getCurrent>['layout']['write']> | undefined;
        // Do not batch the entire network write and reread into one React commit:
        // the live page renders the Artifact publication before the acknowledgement.
        act(() => {
            acknowledgement = hook.getCurrent().layout.write({ actionId: 'widgets.item.move', instanceId: id, toIndex: 1, groupId: null });
        });
        await vi.waitFor(() => {
            const state = hook.getCurrent().layout.state;
            expect(state.status).toBe('ready');
            if (state.status !== 'ready') throw new Error('Expected ready layout');
            expect(state.isCurrent()).toBe(true);
            expect(state.items.some(item => item.kind === 'widget' && item.instance.id === id && item.frameStyle === 'card')).toBe(true);
            expect(state.items.filter(item => item.kind === 'group').map(item => item.children.map(child => child.instance.id)))
                .toEqual(id === 'first' ? [['last']] : []);
        });
        expect(await acknowledgement).toEqual({ kind: 'applied' });
    }
    await hook.unmount();
});

it('discovers externally created layouts and ignores other areas without remounting', async () => {
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: [
        { id: 'overview', name: 'Overview', items: [] },
    ] };
    const hook = await renderHook(() => {
        const binding = useCorePageWidgetAreaBinding(input);
        const other = useCorePageWidgetAreaBinding({ ...input, pageId: 'other-page' });
        const layouts = useWidgetAreaLayouts({ surface: binding.surface, execute: binding.executeLayoutAction });
        return { binding, other, layouts };
    });
    await vi.waitFor(() => expect(hook.getCurrent().layouts.state.status).toBe('ready'));
    const previous = hook.getCurrent().layouts.state;
    await act(async () => { expect(await hook.getCurrent().other.createLayout('unrelated', 'Other')).toMatchObject({ ok: true }); });
    expect(hook.getCurrent().layouts.state).toBe(previous);
    await act(async () => { expect(await hook.getCurrent().binding.createLayout('agent-created', 'Agent view')).toMatchObject({ ok: true }); });
    await vi.waitFor(() => expect(hook.getCurrent().layouts.state.dashboards.map(row => row.name)).toContain('Agent view'));
    await hook.unmount();
});

it('does not rescan the layout Artifact inventory for unrelated store updates', async () => {
    const baseline = storage.getState();
    let enumerations = 0;
    // Observe the real store's full-inventory work without replacing its classification logic.
    const observed = new Proxy(baseline.artifacts, { ownKeys(target) {
        enumerations++;
        return Reflect.ownKeys(target);
    } });
    storage.setState({ artifacts: observed });
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: [
        { id: 'overview', name: 'Overview', items: [] },
    ] };
    const hook = await renderHook(() => {
        const binding = useCorePageWidgetAreaBinding(input);
        return useWidgetAreaLayouts({ surface: binding.surface, execute: binding.executeLayoutAction });
    });
    try {
        await vi.waitFor(() => expect(hook.getCurrent().state.status).toBe('ready'));
        const admitted = hook.getCurrent().state;
        enumerations = 0;
        await act(async () => { storage.setState({ isSessionDraftsReady: !baseline.isSessionDraftsReady }); });
        expect(hook.getCurrent().state).toBe(admitted);
        expect(enumerations).toBe(0);
    } finally {
        await hook.unmount();
        storage.setState({ artifacts: baseline.artifacts, isSessionDraftsReady: baseline.isSessionDraftsReady });
    }
});

it('keeps the Usage tabs and the live preset projection in agreement after edit, Reset and Undo without remounting', async () => {
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: [
        { id: 'overview', name: 'Overview', items: [{ kind: 'widget' as const,
            instance: { v: 1 as const, id: 'child', definition: { kind: 'builtin' as const, id: 'project_about' }, bindings: {} } }] },
        { id: 'costs', name: 'Costs', items: [] },
    ] };
    const hook = await renderHook(() => {
        const binding = useCorePageWidgetAreaBinding(input);
        const layouts = useWidgetAreaLayouts({ surface: binding.surface, execute: binding.executeLayoutAction });
        const layout = useWidgetAreaLayout(binding.port!, input.context);
        return { binding, layouts, layout };
    });
    const check = async (isEdited: boolean) => vi.waitFor(() => {
        expect(hook.getCurrent().layouts.state.dashboards.find(row => row.name === 'Overview')?.isEdited).toBe(isEdited);
        expect(hook.getCurrent().layout.state).toMatchObject({ status: 'ready', preset: { isEdited } });
    });
    await check(false);
    await act(async () => { expect(await hook.getCurrent().binding.port!.execute({ actionId: 'widgets.item.rename', instanceId: 'child', displayName: 'Mine' })).toMatchObject({ ok: true }); });
    await check(true);
    // The line's words come from the layout owner's own comparison, through the area read.
    expect(hook.getCurrent().layout.state).toMatchObject({ preset: { changes: [{ kind: 'changed', item: { instance: { id: 'child', displayName: 'Mine' } } }] } });
    let reset!: Awaited<ReturnType<ReturnType<typeof hook.getCurrent>['binding']['resetPreset']>>;
    await act(async () => { reset = await hook.getCurrent().binding.resetPreset(); });
    expect(reset.ok).toBe(true);
    const capture = reset.ok ? WidgetInstanceActionOutputSchemasV1['widgets.area.layout.reset'].parse(reset.result).undo : null;
    await check(false);
    expect(capture).toBeTruthy();
    await act(async () => { expect(await hook.getCurrent().binding.undoReset(capture!)).toMatchObject({ ok: true }); });
    await check(true);
    await hook.unmount();
});

it('restores a reset Usage preset through its Undo notice after selecting a different preset', async () => {
    const names = Object.fromEntries(USAGE_WIDGET_PRESET_IDS.map(id => [id, id])) as Record<typeof USAGE_WIDGET_PRESET_IDS[number], string>;
    const providedContext = readUsageWidgetPageContext(readUsageWidgetPageScope(normalizeUsageQuery({ period: { startMs: 1000 } })));
    let binding: ReturnType<typeof useUsageWidgetAreaBinding> | undefined;
    function Composition() {
        binding = useUsageWidgetAreaBinding({ serverId: runtime.serverId, providedContext, names });
        const operations = { presetActions: { resetPreset: binding.resetPreset, undoReset: binding.undoReset } };
        return binding.surface ? <WidgetAreaPresetLine preset={{ id: 'overview', name: 'overview', isEdited: true, changes: [] }}
            surface={binding.surface} {...operations} testID="usage.preset" /> : null;
    }
    const screen = await renderScreen(<Composition />);
    const port = binding?.port;
    if (!port?.surface) throw new Error('missing_usage_binding');
    const overviewArtifactId = buildWidgetSurfaceArtifactIdV1(port.surface);
    const edited = await port.execute({ actionId: 'widgets.item.rename', instanceId: 'overview:group:0:widget:0', displayName: 'Personal daily' });
    if (!edited.ok) throw new Error(`setup_edit_failed: ${edited.errorCode}: ${edited.error}`);
    expect(edited).toMatchObject({ ok: true });
    const before = await port.execute({ actionId: 'widgets.item.list' });
    if (!before.ok) throw new Error(before.errorCode);
    const editedItems = WidgetInstanceActionOutputSchemasV1['widgets.item.list'].parse(before.result).items;
    await screen.pressByTestIdAsync('usage.preset.reset');
    await vi.waitFor(() => expect(readPresentationNotice()).toMatchObject({ severity: 'info', undo: { run: expect.any(Function) } }));
    const reset = await port.execute({ actionId: 'widgets.item.list' });
    if (!reset.ok) throw new Error(reset.errorCode);
    const resetItems = WidgetInstanceActionOutputSchemasV1['widgets.item.list'].parse(reset.result).items;
    expect(resetItems).toEqual(binding!.presets[0]!.items);
    const undo = readPresentationNotice()!.undo!;
    await act(async () => { expect(await binding!.selectLayout('costs')).toMatchObject({ ok: true }); });
    const costs = binding?.port;
    if (!costs?.surface) throw new Error('missing_costs_binding');
    expect(costs.surface.owner).toMatchObject({ layoutId: 'costs' });
    const costsBeforeUndo = await costs.execute({ actionId: 'widgets.item.list' });
    await act(async () => { undo.run(); });
    await vi.waitFor(async () => {
        const persisted = artifacts.readPlainBody(overviewArtifactId);
        expect(persisted && JSON.parse(persisted)).toMatchObject({ items: editedItems });
    });
    expect(await costs.execute({ actionId: 'widgets.item.list' })).toEqual(costsBeforeUndo);
    await act(async () => { expect(await binding!.selectLayout('overview')).toMatchObject({ ok: true }); });
    expect(await binding!.port!.execute({ actionId: 'widgets.item.list' })).toMatchObject({ ok: true, result: { items: editedItems } });
    await screen.unmount();
});

it('binds every core-page host preset and selects an independently persisted copy through public Actions', async () => {
    const input = { serverId: runtime.serverId, pageId: 'usage', area: 'main', context: {}, presets: [
        { id: 'overview', name: 'Overview', items: [{ kind: 'group' as const, id: 'details', children: [{ kind: 'widget' as const,
            instance: { v: 1 as const, id: 'child', definition: { kind: 'builtin' as const, id: 'project_about' }, bindings: {} } }] }] },
        { id: 'costs', name: 'Costs', items: [] },
    ] };
    const hook = await renderHook(() => useCorePageWidgetAreaBinding(input));
    const listed = await hook.getCurrent().listLayouts();
    expect(listed).toMatchObject({ ok: true, result: { layouts: [{ name: 'Overview' }, { name: 'Costs' }] } });
    expect(artifacts.list()).toEqual([]);
    const created = await hook.getCurrent().createLayout('mine', 'Mine');
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error(created.errorCode);
    const copy = WidgetInstanceActionOutputSchemasV1['widgets.area.layout.create'].parse(created.result);
    expect(JSON.parse(artifacts.readPlainBody(copy.artifactId)!)).toMatchObject({ name: 'Mine', items: [
        { kind: 'group', id: 'details', children: [{ instance: { id: 'child' } }] },
    ] });
    await act(async () => { expect(await hook.getCurrent().selectLayout('mine')).toMatchObject({ ok: true }); });
    expect(hook.getCurrent().surface).toMatchObject({ owner: { layoutId: 'mine' } });
    expect(await hook.getCurrent().port!.execute({ actionId: 'widgets.item.list' })).toMatchObject({ ok: true,
        result: { state: 'present', items: [{ kind: 'group', id: 'details' }] } });
    await act(async () => { expect(await hook.getCurrent().selectLayout('costs')).toMatchObject({ ok: true }); });
    expect(await hook.getCurrent().port!.execute({ actionId: 'widgets.item.list' })).toMatchObject({ ok: true,
        result: { state: 'missing', items: [] } });
    expect(artifacts.list()).toHaveLength(1);
    await hook.unmount();
});
