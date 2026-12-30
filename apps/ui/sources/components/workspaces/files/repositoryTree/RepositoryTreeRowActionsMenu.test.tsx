import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { buildSessionWorkspaceLocationV1 } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';
import { act } from 'react-test-renderer';
import { createSessionFixture, renderScreen } from '@/dev/testkit';
import type { RepositoryTreeRowActionMenuItemId } from './RepositoryTreeRowActionsMenu';
import type { FileMenuContext } from '@/components/workspaces/files/file/fileMenus';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));
// Only portal placement/window measurement is substituted; menu rows and selection stay real.
vi.mock('@/components/ui/popover', async importOriginal => (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

const device = vi.hoisted(() => ({ current: 'tablet' as 'phone' | 'tablet' }));
vi.mock('@/utils/platform/responsive', async importOriginal => ({ ...(await importOriginal<typeof import('@/utils/platform/responsive')>()), useDeviceType: () => device.current }));

const { RepositoryTreeRowActionsMenu } = await import('./RepositoryTreeRowActionsMenu');
const { ActionListSection } = await import('@/components/ui/lists/ActionListSection');

describe('canonical repository row menu', () => {
    async function render(input: { path?: string; kind: 'file' | 'directory'; downloadActionsEnabled: boolean; disableWriteActions?: boolean; fileMenuContext?: FileMenuContext;
        share?: import('./RepositoryTreeRowActionsMenu').RepositoryTreeRowShareTarget;
        folderCreation?: { newFolder: boolean; upload: boolean } }) {
        const selected: RepositoryTreeRowActionMenuItemId[] = [];
        const screen = await renderScreen(<RepositoryTreeRowActionsMenu path={input.path ?? "folder.ts"} kind={input.kind}
            downloadActionsEnabled={input.downloadActionsEnabled} disableWriteActions={input.disableWriteActions ?? false}
            fileMenuContext={input.fileMenuContext} share={input.share} folderCreation={input.folderCreation}
            control={{ open: true, onOpenChange: () => {}, triggerHidden: true }} onSelect={item => selected.push(item)} />);
        return { screen, selected };
    }

    it('consumes shared file-menu callbacks once and preserves canonical offline admission', async () => {
        const copyLink = vi.fn();
        const discardAll = vi.fn();
        const context: FileMenuContext = { machineReachable: false, unavailableReason: 'offline', hasCachedContent: false,
            platform: 'ios', copyLink, changes: { discardAll } };
        const { screen } = await render({ kind: 'file', downloadActionsEnabled: false, fileMenuContext: context });
        expect(screen.findByTestId('repository-tree-menuitem-copyLink')).toBeTruthy();
        expect(screen.findByTestId('repository-tree-menuitem-discard')).toBeTruthy();
        expect(screen.findByTestId('repository-tree-menuitem-discard')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('repository-tree-menuitem-copyLink');
        expect(copyLink).toHaveBeenCalledOnce();
        expect(discardAll).not.toHaveBeenCalled();
    });

    it.each(['file', 'directory'] as const)('keeps a managed %s out of the physical Machine Artifact publication flow', async kind => {
        const scope = { serverId: 'home', machineId: 'controller', rootPath: '/repo' };
        const actionScope = { serverId: scope.serverId, accountId: 'owner' };
        const workspace = { v: 2, kind: 'managed', serverId: scope.serverId, workspaceId: 'checkout',
            managedId: 'guest', controller: { machineId: scope.machineId, installationId: 'installation' }, rootPath: scope.rootPath } as const;
        const { screen: physical } = await render({ kind, downloadActionsEnabled: false,
            share: { actionScope, workspaceScope: scope } });
        const { screen: managed } = await render({ kind, downloadActionsEnabled: false,
            share: { actionScope, workspaceScope: { ...scope, workspace } } });
        expect(physical.findByTestId('repository-tree-menuitem-saveAsArtifact')).toBeTruthy();
        expect(managed.findByTestId('repository-tree-menuitem-saveAsArtifact')).toBeNull();
    });

    it('keeps Copy path for a managed PDF when it has no export source', async () => {
        const { Platform } = await import('react-native');
        const priorPlatform = Platform.OS;
        Platform.OS = 'android';
        const scope = { serverId: 'home', machineId: 'controller', rootPath: '/repo' };
        const workspace = { v: 2, kind: 'managed', serverId: scope.serverId, workspaceId: 'checkout',
            managedId: 'guest', controller: { machineId: scope.machineId, installationId: 'installation' },
            rootPath: scope.rootPath } as const;
        try {
            const { screen, selected } = await render({
                path: 'report.pdf', kind: 'file', downloadActionsEnabled: false,
                share: { actionScope: null, workspaceScope: { ...scope, workspace } },
            });
            try {
                expect(screen.findByTestId('repository-tree-menuitem-copy-path')).toBeTruthy();
                expect(screen.findByTestId('repository-tree-menuitem-download')).toBeNull();
                expect(screen.findByTestId('repository-tree-menuitem-openInDefaultApp')).toBeNull();
                expect(screen.findByTestId('repository-tree-menuitem-shareFile')).toBeNull();
                await screen.pressByTestIdAsync('repository-tree-menuitem-copy-path');
                expect(selected).toEqual(['repository-tree-menuitem-copy-path']);
            } finally { await screen.unmount(); }
        } finally { Platform.OS = priorPlatform; }
    });

    it('offers file and directory downloads by actual entry kind and dispatches the selected action', async () => {
        const file = await render({ kind: 'file', downloadActionsEnabled: true });
        expect(file.screen.findByTestId('repository-tree-menuitem-download')).toBeTruthy();
        expect(file.screen.findByTestId('repository-tree-menuitem-zip')).toBeTruthy();
        await file.screen.pressByTestIdAsync('repository-tree-menuitem-download');
        await vi.waitFor(() => expect(file.selected).toEqual(['repository-tree-menuitem-download']));
        const directory = await render({ kind: 'directory', downloadActionsEnabled: true });
        expect(directory.screen.findByTestId('repository-tree-menuitem-download')).toBeNull();
        expect(directory.screen.findByTestId('repository-tree-menuitem-zip')).toBeTruthy();
    });

    it('omits unavailable transfer actions while keeping disabled writes and local Copy path truthful', async () => {
        const { screen, selected } = await render({ kind: 'file', downloadActionsEnabled: false, disableWriteActions: true });
        expect(screen.findByTestId('repository-tree-menuitem-download')).toBeNull();
        expect(screen.findByTestId('repository-tree-menuitem-zip')).toBeNull();
        expect(screen.findByTestId('repository-tree-menuitem-rename')?.props.disabled).toBe(true);
        expect(screen.findByTestId('repository-tree-menuitem-delete')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('repository-tree-menuitem-copy-path');
        await vi.waitFor(() => expect(selected).toEqual(['repository-tree-menuitem-copy-path']));
    });

    it('keeps Mention available for files and folders while link sharing requires a destination', async () => {
        const workspaceScope = { serverId: 'home-a', machineId: 'machine-a', rootPath: '/repo' };
        const share = { workspaceScope, actionScope: { serverId: 'home-a', accountId: 'account-a' },
            linkTarget: { kind: 'session' as const, sessionId: 'session-a', serverId: 'home-a' },
            composer: { scope: { serverId: 'home-a', accountId: 'account-a' }, ref: { kind: 'session' as const, sessionId: 'session-a' }, workspace: workspaceScope } };
        const file = await render({ kind: 'file', downloadActionsEnabled: false, share });
        expect(file.screen.findByTestId('repository-tree-menuitem-copyLink')).toBeTruthy();
        expect(file.screen.findByTestId('repository-tree-menuitem-mentionInComposer')).toBeTruthy();
        const noTargets = await render({ kind: 'file', downloadActionsEnabled: false, share: { workspaceScope, actionScope: share.actionScope } });
        expect(noTargets.screen.findByTestId('repository-tree-menuitem-copyLink')).toBeNull();
        expect(noTargets.screen.findByTestId('repository-tree-menuitem-mentionInComposer')).toBeTruthy();
        const folder = await render({ kind: 'directory', downloadActionsEnabled: false, share });
        expect(folder.screen.findByTestId('repository-tree-menuitem-copyLink')).toBeNull();
        expect(folder.screen.findByTestId('repository-tree-menuitem-mentionInComposer')).toBeTruthy();
    });
    it('hands the row location and the Session workspace root to the native opener only for this computer', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        const { getSystemTasksRunner } = await import('@/components/systemTasks/systemTasksRuntime');
        const { publishLocalDaemonStatus, readLocalDaemonSharedState } = await import(
            '@/components/settings/machines/localControl/localDaemonSharedState'
        );
        const serverId = 'home-for-file-handoff';
        const machineId = 'local-file-machine';
        const session = createSessionFixture({
            id: 'session-for-file-handoff',
            serverId,
            metadata: {
                machineId,
                host: 'local.test',
                path: '/agent/workspace',
                sessionWorkspaceLocationV1: buildSessionWorkspaceLocationV1({
                    machineId,
                    agentPath: '/agent/workspace',
                    machinePath: '/machine/workspace',
                }),
            },
        });
        const invoke = vi.fn(async () => undefined);
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
        vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' });
        const runner = getSystemTasksRunner();
        const priorStatus = readLocalDaemonSharedState(runner).status;
        const priorSessions = storage.getState().sessions;
        storage.setState({ sessions: { ...priorSessions, [session.id]: session } });
        publishLocalDaemonStatus(runner, { machineId });
        try {
            const { screen } = await render({
                kind: 'file', downloadActionsEnabled: false, disableWriteActions: true,
                fileMenuContext: { platform: 'tauri', machineReachable: false, unavailableReason: 'offline', hasCachedContent: false },
                share: {
                    workspaceScope: { serverId, machineId, rootPath: '/machine/workspace/nested' },
                    actionScope: null,
                    linkTarget: { kind: 'session', serverId, sessionId: session.id },
                },
            });
            await screen.pressByTestIdAsync('repository-tree-menuitem-openInDefaultApp');
            await screen.pressByTestIdAsync('repository-tree-menuitem-revealInFileManager');
            const target = { workspaceRoot: '/machine/workspace', filePath: '/machine/workspace/nested/folder.ts' };
            expect(invoke.mock.calls).toEqual([
                ['desktop_handoff_workspace_file', { ...target, action: 'open' }],
                ['desktop_handoff_workspace_file', { ...target, action: 'reveal' }],
            ]);

            await act(async () => publishLocalDaemonStatus(runner, { machineId: 'different-machine' }));
            expect(screen.findByTestId('repository-tree-menuitem-revealInFileManager')).toBeNull();
            expect(screen.findByTestId('repository-tree-menuitem-openInDefaultApp')?.props.disabled).toBe(true);
        } finally {
            publishLocalDaemonStatus(runner, priorStatus);
            storage.setState({ sessions: priorSessions });
            vi.unstubAllGlobals();
        }
    });

    describe('Delete', () => {
        async function sections(kind: 'file' | 'directory') {
            const { screen } = await render({ kind, downloadActionsEnabled: true, folderCreation: { newFolder: true, upload: true } });
            return screen.findAllByType(ActionListSection).map(section => section.props.actions as ReadonlyArray<{ id: string; subtitle?: string }>);
        }

        it.each(['file', 'directory'] as const)('closes a %s menu alone in its own section, set apart from the other actions', async kind => {
            device.current = 'tablet';
            const all = await sections(kind);
            const last = all.at(-1)!;
            expect(last.map(action => action.id)).toEqual(['repository-tree-menuitem-delete']);
            expect(all.length).toBeGreaterThan(1);
            expect(last[0]!.subtitle).toBeUndefined();
        });

        it.each(['file', 'directory'] as const)('says what deleting a %s removes in the phone sheet', async kind => {
            device.current = 'phone';
            try {
                const last = (await sections(kind)).at(-1)!;
                expect(last[0]!.subtitle).toBe(kind === 'file'
                    ? 'files.repositoryTree.actions.deleteFileConsequence'
                    : 'files.repositoryTree.actions.deleteFolderConsequence');
            } finally { device.current = 'tablet'; }
        });
    });
});
