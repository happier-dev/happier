import * as React from 'react';

import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { act } from 'react-test-renderer';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import type { PluginSurfaceOpenHandler } from '@/components/plugins/surfaces/openPluginSurface';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let workspaceRefsV1: WorkspaceRefV1[] = [];
const projectPaneOpenSurfaceSpy = vi.hoisted(() => vi.fn(async () => ({ ok: true as const })));
const settingListeners = new Set<() => void>();
function notifySettingsChanged() {
    for (const listener of settingListeners) {
        listener();
    }
}

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'web' },
        View: React.forwardRef((props: any, ref: any) => React.createElement('View', { ...props, ref }, props.children)),
        Pressable: (props: any) => React.createElement('Pressable', props, props.children),
        Dimensions: { get: () => ({ width: 1024, height: 768, scale: 1, fontScale: 1 }) },
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const { createPartialStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
    const machineDisplays = {};
    return createPartialStorageModuleMock(importOriginal, {
        // No Machine is named here; a selection keeps its identity like the real store's.
        useMachineDisplayById: (select: (displays: Record<string, never>) => unknown) => {
            const selected = select(machineDisplays);
            return React.useMemo(() => selected, [JSON.stringify(selected)]);
        },
        useWorkspaceRefs: () => {
            return React.useSyncExternalStore(
                (listener) => {
                    settingListeners.add(listener);
                    return () => {
                        settingListeners.delete(listener);
                    };
                },
                () => workspaceRefsV1,
                () => workspaceRefsV1,
            );
        },
        useLocalSetting: (key: string) => {
            if (key !== 'uiMultiPanePanelsEnabled') return undefined;
            return React.useSyncExternalStore(
                (listener) => {
                    settingListeners.add(listener);
                    return () => {
                        settingListeners.delete(listener);
                    };
                },
                () => true,
                () => true,
            );
        },
    });
});

vi.mock('@/hooks/server/useActiveServerSnapshot', () => ({
    useActiveServerSnapshot: () => ({ serverId: 's1' }),
}));

// A real (empty) projection model: the Project page catalog selects its sidebar placements from it.
const scopedProjection = vi.hoisted(() => ({ model: null as unknown }));
vi.mock('@/components/plugins/projection/useScopedPluginUiProjection', async () => {
    const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
    scopedProjection.model = { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 9 };
    return { useScopedPluginUiProjection: () => ({
        pluginUiProjection: scopedProjection.model,
        pluginBrowserProjection: null,
        phase: 'current',
        interactionEnabled: true,
        machineId: 'm1',
        serverId: 's1',
        platform: 'web',
    }) };
});

vi.mock('@/components/appShell/panes/hooks/useAppPaneScope', async (importOriginal) => ({
    ...await importOriginal<Record<string, unknown>>(),
    useAppPaneScope: () => ({
        scopeState: { right: { isOpen: false, activeTabId: null } },
        openRight: () => undefined,
        closeRight: () => undefined,
        setRightTab: () => undefined,
    }),
}));

vi.mock('@/components/appShell/panes/AppPaneScopeHost', () => ({
    AppPaneScopeHost: (props: any) => {
        React.useEffect(() => {
            props.onPluginSurfaceOpenChange?.(projectPaneOpenSurfaceSpy);
            return () => props.onPluginSurfaceOpenChange?.(undefined);
        }, [props.onPluginSurfaceOpenChange]);
        return React.createElement('AppPaneScopeHost', props, props.main ?? null);
    },
}));

vi.mock('./detail/ProjectRightPanel', () => ({
    ProjectRightPanel: () => React.createElement('ProjectRightPanelStub'),
}));

vi.mock('./detail/ProjectDetailsMainPanel', () => ({
    ProjectDetailsMainPanel: () => React.createElement('ProjectDetailsMainPanelStub'),
}));

const { ProjectDetailScreen } = await import('./ProjectDetailScreen');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { ProjectPagePaneScopeHost } = await import('./detail/PluginProjectPageBody');

describe('ProjectDetailScreen', () => {
    it('forwards the fresh Project AppPane owner through the incumbent shell callback', async () => {
        workspaceRefsV1 = [{
            id: 'wr_1',
            serverId: 's1',
            machineId: 'm1',
            rootPath: '/repo',
            label: null,
            createdAtMs: 0,
            lastOpenedAtMs: null,
        }];
        let currentOwner: PluginSurfaceOpenHandler | undefined;
        const onPluginSurfaceOpenChange = vi.fn((next: PluginSurfaceOpenHandler | undefined) => {
            currentOwner = next;
        });
        // Test the public shell callback before its prop is added to the
        // component's declared contract; the mock only models the real host's
        // callback boundary and does not recreate its navigation logic.
        const ProjectDetailScreenWithFreshEntry = ProjectDetailScreen as React.ComponentType<{
            workspaceRefId: string;
            onPluginSurfaceOpenChange?: (next: PluginSurfaceOpenHandler | undefined) => void;
        }>;

        const screen = await renderScreen(
            <AppPaneProvider>
                <ProjectDetailScreenWithFreshEntry
                    workspaceRefId="wr_1"
                    onPluginSurfaceOpenChange={onPluginSurfaceOpenChange}
                />
            </AppPaneProvider>,
        );
        await act(async () => {});

        expect(screen.tree.findByType('AppPaneScopeHost' as never).props.onPluginSurfaceOpenChange)
            .toBe(onPluginSurfaceOpenChange);
        expect(currentOwner).toBe(projectPaneOpenSurfaceSpy);
    });

    it('supplies the direct Project AppPane adapter with its one scoped projection/currentness fact set', async () => {
        workspaceRefsV1 = [{
            id: 'wr_1',
            serverId: 's1',
            machineId: 'm1',
            rootPath: '/repo',
            label: null,
            createdAtMs: 0,
            lastOpenedAtMs: null,
        }];

        const screen = await renderScreen(<AppPaneProvider><ProjectDetailScreen workspaceRefId="wr_1" /></AppPaneProvider>);

        expect(screen.tree.findByType(ProjectPagePaneScopeHost).props.surfaceScope).toEqual({
            targetKind: 'project',
            projectId: 'wr_1',
            machineId: 'm1',
            serverId: 's1',
            pluginUiProjection: scopedProjection.model,
            projectionPhase: 'current',
            interactionEnabled: true,
            platform: 'web',
        });
    });

    it('does not change hook ordering when the workspace ref becomes available after initial render', async () => {
        workspaceRefsV1 = [];

        await renderScreen(
            <AppPaneProvider><ProjectDetailScreen workspaceRefId="wr_1" /></AppPaneProvider>,
        );

        workspaceRefsV1 = [{
            id: 'wr_1',
            serverId: 's1',
            machineId: 'm1',
            rootPath: '/repo',
            label: null,
            createdAtMs: 0,
            lastOpenedAtMs: null,
        }];

        let error: unknown = null;
        try {
            await act(async () => {
                notifySettingsChanged();
            });
        } catch (err) {
            error = err;
        }
        expect(error).toBe(null);
    });
});
