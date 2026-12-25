import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StyleSheet } from 'react-native';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { FilesystemBrowserNode } from '@/components/ui/filesystemBrowser/filesystemBrowserTypes';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';

const deviceTypeState = vi.hoisted(() => ({ current: 'tablet' as 'phone' | 'tablet' }));

vi.mock('@/utils/platform/responsive', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/platform/responsive')>();
    return {
        ...actual,
        useDeviceType: () => deviceTypeState.current,
    };
});

const {
    PATH_BROWSER_MODAL_MIN_BODY_HEIGHT_PX,
    PATH_BROWSER_MODAL_WIDTH_PX,
    PathBrowserModalFooter,
} = await import('./PathBrowserModalFooter');
const { MachinePathBrowserListRow } = await import('./MachinePathBrowserListRow');
const { findExistingProjectsByNormalizedPath } = await import('./MachinePathBrowserModal');
const { getPathBrowserRowTestId } = await import('./pathBrowserTestIds');
const { t } = await import('@/text');

function managedRef(overrides: Partial<WorkspaceRefV1> = {}): WorkspaceRefV1 {
    return {
        id: 'ws-ref-remote',
        v: 2,
        kind: 'managed',
        serverId: 'server-1',
        managedId: 'managed-api-dev',
        controller: { machineId: 'ctrl-1', installationId: 'inst-1' },
        rootPath: '/home/coder/apps/api',
        createdAtMs: 1,
        ...overrides,
    } as WorkspaceRefV1;
}

function localRef(overrides: Partial<WorkspaceRefV1> = {}): WorkspaceRefV1 {
    return {
        id: 'ws-ref-local',
        serverId: 'server-1',
        machineId: 'machine-1',
        rootPath: '/Users/leeroy/code/app/',
        ...overrides,
    } as WorkspaceRefV1;
}

describe('Scene 2 path browser fidelity', () => {
    afterEach(async () => {
        deviceTypeState.current = 'tablet';
        await standardCleanup();
    });

    it('locks shared modal geometry to 640px width and 420px min body height', () => {
        expect(PATH_BROWSER_MODAL_WIDTH_PX).toBe(640);
        expect(PATH_BROWSER_MODAL_MIN_BODY_HEIGHT_PX).toBe(420);
    });

    it('removes trailing ellipsis from projects.open.aFolder and uses clean modal titles', () => {
        expect(t('projects.open.aFolder')).toBe('A folder on a machine');
        expect(t('files.pane.serverFolderTitle')).toBe('A folder on a server');
        expect(t('projects.open.alreadyAProject')).toBe('Already a project');
    });

    it('stacks the selected path above the action buttons on phone and keeps them inline on desktop', async () => {
        deviceTypeState.current = 'phone';
        const phoneScreen = await renderScreen(
            <PathBrowserModalFooter label="~/apps/api">
                <React.Fragment>
                    <span>Cancel</span>
                    <span>Use</span>
                </React.Fragment>
            </PathBrowserModalFooter>,
        );
        try {
            const stacked = phoneScreen.findHostByTestId('path-browser-footer-stacked');
            expect(stacked).not.toBeNull();
            expect(StyleSheet.flatten(stacked!.props.style).flexDirection).toBe('column');
            expect(phoneScreen.findHostByTestId('path-browser-footer-path')?.props.children).toBe('~/apps/api');
            expect(phoneScreen.findHostByTestId('path-browser-footer-actions')).not.toBeNull();
        } finally {
            await phoneScreen.unmount();
        }

        deviceTypeState.current = 'tablet';
        const desktopScreen = await renderScreen(
            <PathBrowserModalFooter label="~/apps/api">
                <React.Fragment>
                    <span>Cancel</span>
                    <span>Use</span>
                </React.Fragment>
            </PathBrowserModalFooter>,
        );
        try {
            const inline = desktopScreen.findHostByTestId('path-browser-footer-inline');
            expect(inline).not.toBeNull();
            expect(StyleSheet.flatten(inline!.props.style).flexDirection).toBe('row');
        } finally {
            await desktopScreen.unmount();
        }
    });

    it('matches existing Projects by normalized path for both managed remote workspaces and local machines', () => {
        const refs = [managedRef(), localRef()];

        const managedMatches = findExistingProjectsByNormalizedPath({
            workspaceRefs: refs,
            serverId: 'server-1',
            machineId: 'ctrl-1',
            workspace: {
                v: 2,
                kind: 'managed',
                serverId: 'server-1',
                managedId: 'managed-api-dev',
                controller: { machineId: 'ctrl-1', installationId: 'inst-1' },
                rootPath: '/home/coder',
            },
        });
        expect(managedMatches.get('/home/coder/apps/api')?.id).toBe('ws-ref-remote');
        expect(managedMatches.has('/Users/leeroy/code/app')).toBe(false);

        const localMatches = findExistingProjectsByNormalizedPath({
            workspaceRefs: refs,
            serverId: 'server-1',
            machineId: 'machine-1',
        });
        expect(localMatches.get('/Users/leeroy/code/app')?.id).toBe('ws-ref-local');
        expect(localMatches.has('/home/coder/apps/api')).toBe(false);

        const unscopedMatches = findExistingProjectsByNormalizedPath({
            workspaceRefs: refs,
            serverId: null,
            machineId: 'machine-1',
        });
        expect(unscopedMatches.size).toBe(0);
    });

    it('renders "Already a project · Open" on matching directory rows and opens the existing project directly', async () => {
        const existing = managedRef();
        const onOpenExistingProject = vi.fn();
        const onActivatePath = vi.fn();
        const node: FilesystemBrowserNode = {
            id: 'dir:/home/coder/apps/api',
            path: '/home/coder/apps/api',
            name: 'api',
            type: 'directory',
            depth: 1,
            isExpanded: false,
            isLoadingChildren: false,
            source: 'remote',
        };
        const screen = await renderScreen(
            <MachinePathBrowserListRow
                node={node}
                showDivider={false}
                selected={false}
                existingProject={existing}
                onOpenExistingProject={onOpenExistingProject}
                enableContextMenu={false}
                enableRowLongPressContextMenu={false}
                onToggleDirectory={() => {}}
                onOpenContextMenu={() => {}}
                onRetryDirectory={() => {}}
                onActivatePath={onActivatePath}
                getTreeRowProps={() => ({ accessibilityRole: 'treeitem' } as any)}
                treeActivePath={{ get: () => null, subscribe: () => () => {} } as any}
            />,
        );
        try {
            const text = screen.getTextContent();
            expect(text).toContain('Already a project');
            expect(text).toContain('Open');
            const openButton = screen.findHostByTestId(`${getPathBrowserRowTestId('/home/coder/apps/api')}-open-existing`);
            expect(openButton).not.toBeNull();
            await React.act(async () => {
                openButton!.props.onPress({ stopPropagation: () => {} });
            });
            expect(onOpenExistingProject).toHaveBeenCalledTimes(1);
            expect(onOpenExistingProject).toHaveBeenCalledWith(existing);
            expect(onActivatePath).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
        }
    });
});
