import { expect, it, vi } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';

import { renderHook } from '@/dev/testkit';
import { buildBrowserAdapterCapabilities } from '@/sync/domains/browser/adapters/capabilities';
import type { BrowserControlViewState } from '@/sync/domains/browser/control';
import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { useBrowserDiagnosticsRuntime } from '../diagnostics/useBrowserDiagnosticsRuntime';
import { usePageEditorRuntime } from './usePageEditorRuntime';

it('uses only the displayed Account and managed document to pick in CSS pixels on demand', async () => {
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
        target: { kind: 'externalUrl', url: 'https://site.test/shop' }, currentUrl: 'https://site.test/shop',
        pendingUrl: null, currentUrlExpiresAt: null, title: null, faviconUrl: null, loadingState: 'ready',
        loadingProgress: null, canGoBack: false, canGoForward: false, securityOrigin: 'https://site.test',
        lastError: null, openerViewId: null, adapterRefreshStatus: 'idle', adapterRefreshError: null,
    };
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
    expect(await before.diagnostics?.picker?.({ x: 40, y: 60 })).toMatchObject({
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
    expect(await hook.getCurrent().diagnostics?.picker?.({ x: 40, y: 60 })).toEqual({ kind: 'unavailable' });
    activeView = null;
    await hook.rerender();
    expect(hook.getCurrent().diagnostics).toBeUndefined();
    expect(execute).toHaveBeenCalledTimes(1);
});
