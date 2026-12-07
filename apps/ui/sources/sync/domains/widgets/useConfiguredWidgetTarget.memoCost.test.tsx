import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import * as widgetsProtocol from '@happier-dev/protocol/widgets';
import type { WidgetInstanceV1 } from '@happier-dev/protocol/widgets';
import { renderHook } from '@/dev/testkit';
import { restoreServerAccountForTest, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';
import { getActiveServerAccountScope, captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readWidgetDescriptor } from '@/components/widgets/widgetCatalog';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

it('memoizes input resolution across parent re-renders and skips resolution completely when disabled', async () => {
    const { useConfiguredWidgetTarget } = await import('@/sync/domains/widgets/useConfiguredWidgetTarget');
    const http = createHomeHubArtifactHttpBoundary('widget-perf-viewer');
    const connection = await restoreServerAccountForTest({
        serverUrl: 'https://widget-perf.test',
        accountId: 'widget-perf-viewer',
        request: http.request,
    });
    const viewer = getActiveServerAccountScope()!;
    const definition = { kind: 'builtin' as const, id: 'usage_period_summary' as const };
    const descriptor = readWidgetDescriptor(null, definition)!;
    const instance: WidgetInstanceV1 = {
        v: 1,
        id: 'widget-perf-instance',
        definition,
        bindings: {},
    };
    const runtime = {
        pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION,
        pluginBrowserProjection: null,
        phase: 'current' as const,
        interactionEnabled: true,
        machineId: null,
        serverId: viewer.serverId,
        platform: 'web' as const,
        accountLifetime: captureActiveServerAccountScopeLifetime(),
    };
    const scope = { ...viewer, owner: { kind: 'home' as const } };
    const providedContext = {};

    const resolveSpy = vi.spyOn(widgetsProtocol, 'resolveConfiguredWidgetInputs');
    const hook = await renderHook(({ enabled, tick }: { enabled: boolean; tick: number }) => {
        void tick;
        return useConfiguredWidgetTarget({
            scope,
            instance,
            descriptor,
            providedContext,
            appRuntime: runtime,
            enabled,
        });
    }, { initialProps: { enabled: true, tick: 0 } });

    try {
        const firstResolution = hook.getCurrent();
        expect(resolveSpy.mock.calls.length).toBeGreaterThan(0);
        resolveSpy.mockClear();

        // Parent re-renders with identical widget inputs: MUST NOT re-run resolveConfiguredWidgetInputs
        // and MUST preserve the exact resolution object reference!
        await hook.rerender({ enabled: true, tick: 1 });
        await hook.rerender({ enabled: true, tick: 2 });
        await hook.rerender({ enabled: true, tick: 3 });
        expect(resolveSpy).toHaveBeenCalledTimes(0);
        expect(hook.getCurrent()).toBe(firstResolution);

        // Disabled mode MUST skip input resolution completely!
        resolveSpy.mockClear();
        await hook.rerender({ enabled: false, tick: 4 });
        expect(hook.getCurrent()).toEqual({ status: 'unavailable', reasonCode: 'widget_inactive' });
        expect(resolveSpy).toHaveBeenCalledTimes(0);

        // Unrelated store updates MUST NOT trigger re-resolution or re-renders.
        await act(async () => {
            const state = storage.getState();
            const unrelated = createSessionFixture({ id: 'unrelated-session-1', serverId: viewer.serverId });
            storage.setState({
                sessions: { ...state.sessions, [unrelated.id]: unrelated },
                profile: { ...state.profile, firstName: 'Changed Name' },
            });
        });
        expect(resolveSpy).toHaveBeenCalledTimes(0);
    } finally {
        resolveSpy.mockRestore();
        await hook.unmount();
        await connection.dispose();
    }
});
