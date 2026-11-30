import * as React from 'react';
import { expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installPanelCommonModuleMocks } from '@/components/ui/panels/panelTestHelpers';
import { resolveCompactAppDestinations, resolveDestinationRefFromHref } from '../destinations/compactAppDestinationCatalog';
import { DestinationInstanceHost } from './DestinationInstanceHost';
import * as destinationBody from './WorkspaceDestinationBody';
import { registerWorkspaceRouteContext } from './workspaceRouteContext';
import { workspaceRouteFiles } from './workspaceRoutes';

installPanelCommonModuleMocks();
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

/**
 * Lane: Usage hunt 2 #7. A cold open fetched the addressed page's route chunk only when the shell's
 * first ready mount rendered it (1.2–2.6 s after the layouts). Launch starts it beside the layouts.
 */
it('starts the addressed page chunk at launch, so its first ready render draws the page instead of the loading frame', async () => {
    function DrawnBody() { return React.createElement('DrawnBody'); }
    const requested: string[] = [];
    const modules: Record<string, unknown> = { [workspaceRouteFiles.boards!]: { WorkspaceRouteBody: DrawnBody } };
    // Expo module loading is the external boundary: an async chunk resolves on a later task.
    registerWorkspaceRouteContext(Object.assign((key: string) => {
        requested.push(key);
        if (!(key in modules)) throw new Error(`Unexpected route module: ${key}`);
        return new Promise(resolve => setTimeout(() => resolve(modules[key]), 0));
    }, { keys: () => Object.keys(modules) }));

    const preload = (destinationBody as { preloadWorkspaceDestinationBody?: (pathname: string) => void }).preloadWorkspaceDestinationBody;
    expect(typeof preload).toBe('function');
    preload!('/boards');
    expect(requested).toEqual([workspaceRouteFiles.boards]);
    await new Promise(resolve => setTimeout(resolve, 5));

    const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
        externalSessions: false, inbox: false, workflows: true, friends: false,
    } });
    const target = resolveDestinationRefFromHref(catalog, '/boards');
    if (!target) throw new Error('Unadmitted fixture route: /boards');
    const screen = await renderScreen(<DestinationInstanceHost tabId="/boards" ref={target} pathname="/boards" focused visible>
        <destinationBody.WorkspaceDestinationBody target={target} pathname="/boards" renderSession={() => null} renderSessionDetails={() => null} />
    </DestinationInstanceHost>);
    try {
        expect(screen.root.findAllByType('DrawnBody')).toHaveLength(1);
        expect(screen.findHostByTestId('workspace-destination-body-loading')).toBeNull();
        // The render consumed the launch load; it did not request the module again.
        expect(requested).toEqual([workspaceRouteFiles.boards]);
    } finally {
        await screen.unmount();
    }
});
