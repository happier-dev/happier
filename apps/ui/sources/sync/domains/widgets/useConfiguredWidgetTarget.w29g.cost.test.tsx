import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import * as widgetsProtocol from '@happier-dev/protocol/widgets';
import type { WidgetInstanceV1 } from '@happier-dev/protocol/widgets';
import { renderHook } from '@/dev/testkit';
import { restoreServerAccountForTest, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { storage } from '@/sync/domains/state/storage';
import { getActiveServerAccountScope, captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readWidgetDescriptor } from '@/components/widgets/widgetCatalog';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

it('skips re-running resolveConfiguredWidgetInputs on non-viewer widgets when connectedAccountProjection or resourcesById churns (W29-G)', async () => {
    const { useConfiguredWidgetTarget } = await import('@/sync/domains/widgets/useConfiguredWidgetTarget');
    const http = createHomeHubArtifactHttpBoundary('widget-w29g-viewer');
    const connection = await restoreServerAccountForTest({
        serverUrl: 'https://widget-w29g.test',
        accountId: 'widget-w29g-viewer',
        request: http.request,
    });
    const viewer = getActiveServerAccountScope()!;
    const definition = { kind: 'builtin' as const, id: 'usage_period_summary' as const };
    const descriptor = readWidgetDescriptor(null, definition)!;
    const instance: WidgetInstanceV1 = {
        v: 1,
        id: 'widget-w29g-usage',
        definition,
        bindings: {},
    };
    const lifetime = captureActiveServerAccountScopeLifetime();
    const scope = { ...viewer, owner: { kind: 'home' as const } };
    const providedContext = {};

    const makeRuntime = (generation: number) => ({
        pluginUiProjection: {
            ...EMPTY_PLUGIN_UI_PROJECTION,
            generation,
            resourcesById: { [`plugin/res-${generation}`]: { id: `res-${generation}` } } as unknown as typeof EMPTY_PLUGIN_UI_PROJECTION.resourcesById,
        },
        pluginBrowserProjection: null,
        phase: 'current' as const,
        interactionEnabled: true,
        machineId: null,
        serverId: viewer.serverId,
        platform: 'web' as const,
        accountLifetime: lifetime,
        connectedAccountProjection: {
            kind: 'ready' as const,
            descriptors: [],
        },
    });

    const resolveSpy = vi.spyOn(widgetsProtocol, 'resolveConfiguredWidgetInputs');
    const hook = await renderHook(
        ({ generation }: { generation: number }) => useConfiguredWidgetTarget({
            scope,
            instance,
            descriptor,
            providedContext,
            appRuntime: makeRuntime(generation),
            enabled: true,
        }),
        { initialProps: { generation: 1 } },
    );

    try {
        const initialResolution = hook.getCurrent();
        expect(resolveSpy).toHaveBeenCalledTimes(1);
        resolveSpy.mockClear();

        // Unrelated projection churn (fresh resourcesById + connectedAccountProjection) and connectedAccountsV4 profile updates
        // must NOT re-run resolveConfiguredWidgetInputs for a widget with zero viewer/connected-account bindings!
        await hook.rerender({ generation: 2 });
        await hook.rerender({ generation: 3 });
        await act(async () => {
            const state = storage.getState();
            storage.setState({
                profile: {
                    ...state.profile,
                    connectedAccountsV4: [...(state.profile.connectedAccountsV4 ?? [])],
                },
            });
        });

        expect(resolveSpy).toHaveBeenCalledTimes(0);
        expect(hook.getCurrent().status).toBe(initialResolution.status);
    } finally {
        resolveSpy.mockRestore();
        await hook.unmount();
        await connection.dispose();
    }
});
