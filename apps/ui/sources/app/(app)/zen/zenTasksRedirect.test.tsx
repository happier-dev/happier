import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readTriageEntryRouteSegmentV1 } from '@happier-dev/triage-protocol/v1';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability/v1';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarationProjection';
import { normalizePluginInstalledUiDeclarations } from '@/sync/domains/plugins/ui/projection';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { storage } from '@/sync/domains/state/storageStore';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { registerSyncRuntime } from '@/sync/sync';
import { renderScreen, standardCleanup } from '@/dev/testkit';

const routeState = vi.hoisted(() => ({ params: {} as Record<string, string | string[]>, segments: [] as string[] }));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ params: () => routeState.params, segments: () => routeState.segments }).module;
});

let disposeProjection: () => void;
/** The Account's plugin read crosses the network; the app entry registers the engine that performs it. */
function registerPluginRead(acquirePluginAccountAvailability: () => () => void) {
    registerSyncRuntime({ sync: { acquirePluginAccountAvailability } } as unknown as Parameters<typeof registerSyncRuntime>[0]);
}
let publishTasksPage: (read: () => boolean, subscribe: (listener: () => void) => () => void) => void;
const triageManifestSource = '../../../../../../packages/plugins/triage/src/manifest';
const { PLUGIN_MANIFEST } = await vi.importActual<{ PLUGIN_MANIFEST: unknown }>(triageManifestSource);
beforeEach(() => {
    // Admit the real Tasks page declarations, including their retained aliases.
    const declarations = projectPluginPortableUiDeclarationsV1(PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST));
    const projection = normalizePluginInstalledUiDeclarations(declarations, 'web');
    const previousScope = storage.getState().profileScope;
    const previousApplied = getAppliedActiveServerSnapshot();
    const previouslyAvailable = isAppliedActiveServerRuntimeAvailable();
    const scope = { serverId: 'zen-home', accountId: 'zen-account' };
    storage.setState({ profileScope: scope });
    publishAppliedActiveServerSnapshot({ serverId: scope.serverId, serverUrl: 'https://zen.example', generation: 1 });
    const dispose = publishCommittedAppShellPluginUiProjection(() => null, undefined, undefined, undefined, undefined,
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, () => ({ projection, pending: false }));
    let disposePending: (() => void) | undefined;
    publishTasksPage = (settled, subscribe) => {
        disposePending = publishCommittedAppShellPluginUiProjection(() => null, undefined, subscribe, undefined, undefined,
            undefined, undefined, undefined, undefined, undefined, undefined, undefined, () => {
                const pending = !settled();
                return { projection: pending ? null : projection, pending };
            });
    };
    disposeProjection = () => {
        disposePending?.();
        dispose();
        storage.setState({ profileScope: previousScope });
        publishAppliedActiveServerSnapshot(previousApplied, previouslyAvailable);
    };
});

afterEach(() => {
    standardCleanup();
    disposeProjection();
    routeState.params = {};
    routeState.segments = [];
});

describe('retained Zen links', () => {
    it.each(['view', 'id'])('preserves the exact selected task from %s through the public route codec', async (path) => {
        const Route = (path === 'view' ? await import('./view') : await import('./[id]')).default;
        routeState.params.id = 'task,with / unicode 界';
        routeState.segments = ['(app)', 'zen', path === 'view' ? 'view' : '[id]'];
        const screen = await renderScreen(React.createElement(Route));
        const href = screen.findAll((node) => (node.type as unknown) === 'Redirect')[0]?.props.href;
        expect(href).toEqual(expect.stringContaining('/plugins/happier.triage/tasks/'));
        const segment = decodeURIComponent(href.slice(href.lastIndexOf('/') + 1));
        expect(readTriageEntryRouteSegmentV1(segment)).toEqual({
            source: { pluginId: 'happier.triage', localId: 'internal' },
            kindId: 'task', collisionScope: 'personal', entryId: routeState.params.id,
        });
    });

    it.each(['./index', './new'])('opens the existing Tasks page from %s', async (path) => {
        const Route = (path === './index' ? await import('./index') : await import('./new')).default;
        routeState.segments = ['(app)', 'zen', ...(path === './new' ? ['new'] : [])];
        const screen = await renderScreen(React.createElement(Route));
        expect(screen.findAll((node) => (node.type as unknown) === 'Redirect')[0]?.props.href)
            .toBe('/plugins/happier.triage/tasks');
    });

    it('asks for the Account\'s pages itself when it is the first thing opened', async () => {
        // The Account's plugin read runs only while a surface asks for it, so an entrance that only listens stays blank.
        let settled = false;
        const listeners = new Set<() => void>();
        publishTasksPage(() => settled, listener => { listeners.add(listener); return () => { listeners.delete(listener); }; });
        registerPluginRead(() => {
            settled = true;
            queueMicrotask(() => { for (const listener of listeners) listener(); });
            return () => {};
        });
        const Route = (await import('./index')).default;
        routeState.segments = ['(app)', 'zen'];
        const screen = await renderScreen(React.createElement(Route));
        await vi.waitFor(() => expect(screen.findAll((node) => (node.type as unknown) === 'Redirect')[0]?.props.href)
            .toBe('/plugins/happier.triage/tasks'));
    });

    it('shows the page loading, not an empty page, while the Account\'s pages are still being read', async () => {
        publishTasksPage(() => false, () => () => {});
        registerPluginRead(() => () => {});
        const Route = (await import('./index')).default;
        routeState.segments = ['(app)', 'zen'];
        const screen = await renderScreen(React.createElement(Route));
        expect(screen.findAll((node) => (node.type as unknown) === 'Redirect')).toHaveLength(0);
        expect(screen.findByTestId('plugin-app-page-route-alias')).not.toBeNull();
    });
});
