import { expect, it, vi } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { DaemonBrowserContextDispatchRequestV1Schema } from '@happier-dev/protocol/browser/context/v1';
import { act } from 'react-test-renderer';

import { createMachineFixture, createMachineMetadataFixture, renderHook } from '@/dev/testkit';
import { buildBrowserAdapterCapabilities } from '@/sync/domains/browser/adapters/capabilities';
import type { BrowserControlViewState } from '@/sync/domains/browser/control';
import { createPageEditorPreview } from '@/sync/domains/browser/pageEdits/preview';
import { createPageEditorVersions } from '@/sync/domains/browser/pageEdits/versions';
import { createFrontDoorActionExecute, type FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import type { downloadDaemonWorkspaceFileToDestination } from '@/sync/domains/transfers/runtime/transferRuntime';

import { useBrowserDiagnosticsRuntime } from '../diagnostics/useBrowserDiagnosticsRuntime';
import { usePageEditor, type PageEditorBinding } from './usePageEditor';
import { usePageEditorRuntime } from './usePageEditorRuntime';
import { createPageEditorSay } from './usePageEditorSay';

const { machineRpc, download } = vi.hoisted(() => ({ machineRpc: vi.fn(), download: vi.fn() }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpc,
}));
vi.mock('@/sync/domains/transfers/runtime/transferRuntime', () => ({
    downloadDaemonWorkspaceFileToDestination: download,
}));

const lifetime: ServerAccountScopeLifetime = {
    scope: { serverId: 'home', accountId: 'owner' }, isCurrent: () => true,
    onRetire: () => ({ dispose() {} }),
};
const view: BrowserControlViewState = {
    browserSessionId: 'browser', viewId: 'page', navigationGeneration: 3,
    adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface', platform: 'web',
    adapterCapabilities: buildBrowserAdapterCapabilities({
        adapterKind: 'chromiumSidecar', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'],
    }),
    target: { kind: 'externalUrl', targetId: 'preview-target', url: 'https://site.test/shop' }, currentUrl: 'https://site.test/shop',
    pendingUrl: null, currentUrlExpiresAt: null, title: null, faviconUrl: null, loadingState: 'ready',
    loadingProgress: null, canGoBack: false, canGoForward: false, securityOrigin: 'https://site.test',
    lastError: null, openerViewId: null, adapterRefreshStatus: 'idle', adapterRefreshError: null,
};

it('uses only the displayed Account and managed document to pick in CSS pixels on demand', async () => {
    const execute = vi.fn(async (...[, input]: Parameters<FrontDoorActionExecute>) => {
        const { pickerRequestId } = getActionSpec('browser.diagnostics.elementPicker.start').inputSchema.parse(input);
        return { ok: true as const, result: {
            v: 1, pickerRequestId, viewId: view.viewId,
            navigationGeneration: view.navigationGeneration, tier: 'cdp', status: 'selected',
            audited: true, selectorPath: 'role=button[name="Buy"][context="Blue row"]',
            rect: { x: 10, y: 20, width: 40, height: 30 }, accessibleName: 'Buy',
        } };
    });
    let activeView: BrowserControlViewState | null = view;
    let account = lifetime;
    const hook = await renderHook(() => {
        const browserDiagnostics = useBrowserDiagnosticsRuntime({
            view, enabled: true, daemonSnapshotMachineId: 'machine', daemonSnapshotServerId: 'home',
            actionExecute: execute, actionContext: { serverId: 'home', expectedAccountId: 'owner' },
        });
        return usePageEditorRuntime({ view: activeView, lifetime: account, browserDiagnostics,
            browserContext: null, viewport: { width: 1200, height: 800, deviceScaleFactor: 2 } });
    });
    const before = hook.getCurrent();
    expect(execute).not.toHaveBeenCalled();
    expect(await before.diagnostics?.picker?.pick({ x: 40, y: 60 })).toMatchObject({
        kind: 'picked', part: { kind: 'button', target: { selector: 'role=button[name="Buy"][context="Blue row"]' },
            rect: { x: 20, y: 40, width: 80, height: 60 } },
    });
    expect(execute).toHaveBeenCalledWith('browser.diagnostics.elementPicker.start', expect.objectContaining({
        browserSessionId: 'browser', viewId: 'page', navigationGeneration: 3, point: { x: 20, y: 30 },
    }), expect.objectContaining({ serverId: 'home', expectedAccountId: 'owner' }));
    await hook.rerender();
    expect(hook.getCurrent()).toBe(before);
    account = { ...lifetime, scope: { ...lifetime.scope, accountId: 'other' } };
    await hook.rerender();
    expect(await hook.getCurrent().diagnostics?.picker?.pick({ x: 40, y: 60 })).toEqual({ kind: 'unavailable' });
    activeView = null;
    await hook.rerender();
    expect(hook.getCurrent().diagnostics).toBeUndefined();
    expect(execute).toHaveBeenCalledTimes(1);
});

it('sends the displayed Project page before any Session context model exists and preserves Browser privacy', async () => {
    let blocked = false;
    const execute = createFrontDoorActionExecute({
        execute: async (id, input) => {
            expect(id).toBe('browser.context.capturePage');
            expect(input).toMatchObject({ browserSessionId: view.browserSessionId, viewId: view.viewId,
                navigationGeneration: view.navigationGeneration });
            return { ok: true, result: {
                v: 1, kind: 'browserPageReference', contextId: 'live-page', capturedAtMs: 1000, sourceViewId: view.viewId,
                sourceAdapterKind: 'chromiumSidecar', fidelity: 'cdp', navigationGeneration: view.navigationGeneration,
                ...(blocked
                    ? { lifecycleState: 'sensitiveFieldsPresent', redactionLevel: 'blocked', disabledReason: 'Browser policy refused capture' }
                    : { lifecycleState: 'available', redactionLevel: 'metadataOnly', url: view.currentUrl }),
            } };
        },
    });
    const hook = await renderHook(() => {
        const browserDiagnostics = useBrowserDiagnosticsRuntime({
            view, enabled: true, daemonSnapshotMachineId: 'machine', daemonSnapshotServerId: lifetime.scope.serverId,
            actionExecute: execute, actionContext: { serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId },
        });
        return usePageEditorRuntime({ view, lifetime, browserDiagnostics, browserContext: null, viewport: null });
    });
    const submit = vi.fn(async () => ({ kind: 'sent' as const, sessionId: 'first-session' }));
    const say = createPageEditorSay({ lifetime,
        readBrowser: () => hook.getCurrent().diagnostics?.readBrowserContext?.() ?? null,
        readNewSession: () => ({ agent: null, submit }),
    });
    try {
        blocked = true;
        await expect(say.session.say('Tell me about this page', null)).rejects.toMatchObject({
            code: 'browser_context_sensitive_fields_present',
        });
        expect(submit).not.toHaveBeenCalled();
        blocked = false;
        await expect(say.session.say('Tell me about this page', null)).resolves.toMatchObject({ sessionId: 'first-session' });
        expect(submit).toHaveBeenCalledWith(expect.objectContaining({ text: 'Tell me about this page',
            structuredInput: expect.objectContaining({ browserContext: expect.objectContaining({
                contexts: [expect.objectContaining({ kind: 'browserPageReference', url: view.currentUrl })],
            }) }),
        }));
    } finally {
        await hook.unmount();
    }
});

it('takes the changed version picture from the displayed document after its edits apply', async () => {
    const original = 'Original';
    const variant = 'Version B';
    let displayed = original;
    const execute = createFrontDoorActionExecute({
        execute: async (id, input) => {
            if (id !== 'browser.diagnostics.eval') throw new Error(`Unexpected Browser action ${id}`);
            const request = getActionSpec(id).inputSchema.parse(input);
            const encoded = /document, (\{[^\n]*\})/u.exec(request.expression)?.[1];
            const command = JSON.parse(encoded ?? '{}');
            if (command.kind === 'apply') displayed = command.edits[0]?.text ?? original;
            return { ok: true, result: {
                v: 1, evalRequestId: request.evalRequestId, viewId: request.viewId,
                navigationGeneration: request.navigationGeneration, status: 'completed', tier: 'cdp', audited: true,
                result: { type: 'string', value: JSON.stringify({ kind: command.kind === 'apply' ? 'applied' : 'removed' }) },
            } };
        },
    });
    const machine = createMachineFixture({ id: 'machine', metadata: createMachineMetadataFixture({ happyHomeDir: '/machine-home' }) });
    const { machineListByServerId, machineRecordsByServerId, machineListStatusByServerId } = storage.getState();
    let pixels: Uint8Array;
    machineRpc.mockImplementationOnce(async ({ serverId, payload }: Readonly<{ serverId: string; payload: unknown }>) => {
        expect(serverId).toBe(lifetime.scope.serverId);
        const capture = DaemonBrowserContextDispatchRequestV1Schema.parse(payload);
        expect(capture).toMatchObject({ machineId: machine.id, actionId: 'browser.context.captureScreenshot',
            input: { browserSessionId: view.browserSessionId, viewId: view.viewId, navigationGeneration: view.navigationGeneration } });
        pixels = new TextEncoder().encode(displayed);
        return { protocolVersion: 1, result: {
            v: 1, kind: 'browserScreenshot', contextId: 'captured-view', capturedAtMs: 1000, sourceViewId: view.viewId,
            sourceAdapterKind: 'chromiumSidecar', fidelity: 'cdp', navigationGeneration: view.navigationGeneration,
            lifecycleState: 'available', redactionLevel: 'none',
            media: { mediaId: 'image', mediaKind: 'image', width: 40, height: 30, sizeBytes: pixels.length,
                file: { sessionId: view.browserSessionId, storage: 'daemon', path: 'captures/source.png', mimeType: 'image/png', sha256: 'a'.repeat(64) } },
            viewport: { width: 40, height: 30 },
        } };
    });
    download.mockImplementationOnce(async (input: Parameters<typeof downloadDaemonWorkspaceFileToDestination>[0]) => {
        expect(input).toMatchObject({ serverId: lifetime.scope.serverId, machineId: machine.id,
            rootPath: '/machine-home', request: { path: 'captures/source.png' } });
        await input.destination.writeBytes(pixels);
        await input.destination.close();
        return { ok: true };
    });
    const runtime = await renderHook(() => {
        const browserDiagnostics = useBrowserDiagnosticsRuntime({ view, enabled: true,
            daemonSnapshotMachineId: 'machine', daemonSnapshotServerId: 'home', actionExecute: execute,
            actionContext: { serverId: 'home', expectedAccountId: 'owner' } });
        return usePageEditorRuntime({ view, lifetime, browserDiagnostics, browserContext: null, viewport: null });
    });
    const previewInput = runtime.getCurrent().diagnostics?.preview;
    if (!previewInput || !view.currentUrl) throw new Error('Expected the managed Browser preview');
    const preview = createPageEditorPreview({ ...previewInput, view: { ...view, currentUrl: view.currentUrl } });
    const draftSource = createPageEditorVersions();
    draftSource.addVersion();
    const binding = { browser: view, preview, draftSource, accountId: lifetime.scope.accountId,
        navigationKey: 'shop:3', environmentId: 'production', openTarget: async () => {} } satisfies PageEditorBinding;
    const editor = await renderHook(() => usePageEditor(binding));
    try {
        const { serverId } = lifetime.scope;
        storage.setState({
            machineListByServerId: { ...machineListByServerId, [serverId]: [machine] },
            machineRecordsByServerId: { ...machineRecordsByServerId, [serverId]: { [machine.id]: machine } },
            machineListStatusByServerId: { ...machineListStatusByServerId, [serverId]: 'idle' },
        });
        await act(async () => { editor.getCurrent().change({ kind: 'put', entry: {
            id: 'buy-text', hidden: false, device: 'both', partKind: 'button', partName: 'Buy',
            payload: { kind: 'text', target: { kind: 'id', id: 'buy', matchCount: 1 }, text: variant },
        } }); });
        const current = editor.getCurrent();
        expect(displayed).toBe(variant);
        const picture = await current.picture(current.activeVersionId);
        expect(machineRpc).toHaveBeenCalledOnce();
        expect(download).toHaveBeenCalledOnce();
        expect(picture).toBe('data:image/png;base64,VmVyc2lvbiBC');
    } finally {
        await editor.unmount();
        preview.dispose();
        await runtime.unmount();
        storage.setState({ machineListByServerId, machineRecordsByServerId, machineListStatusByServerId });
    }
});
