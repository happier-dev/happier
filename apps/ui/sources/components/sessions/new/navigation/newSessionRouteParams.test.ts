import { describe, expect, it } from 'vitest';

import {
    buildNewSessionInFolderRouteParams,
    buildNewSessionLaunchRouteParams,
    buildMachinePickerRouteParams,
    buildProfilePickerRouteParams,
    buildSecretRequirementRouteParams,
    buildServerPickerRouteParams,
} from '@/components/sessions/new/navigation/newSessionRouteParams';

describe('buildNewSessionLaunchRouteParams', () => {
    it('includes machine, directory, worktree, and spawn target server params when provided', () => {
        expect(
            buildNewSessionLaunchRouteParams({
                directory: '/repo',
                draftId: 'draft-id',
                machineId: 'machine-1',
                targetServerId: 'server-2',
                worktree: 'new',
            }),
        ).toEqual({
            draftId: 'draft-id',
            machineId: 'machine-1',
            directory: '/repo',
            worktree: 'new',
            spawnServerId: 'server-2',
        });
    });

    it('omits empty optional params', () => {
        expect(
            buildNewSessionLaunchRouteParams({
                directory: '/repo',
                draftId: 'draft-id',
                machineId: null,
                targetServerId: '',
            }),
        ).toEqual({
            directory: '/repo',
            draftId: 'draft-id',
        });
    });
});

describe('buildNewSessionInFolderRouteParams', () => {
    it('starts without a folder in a folder of a machine’s Chats, whatever folder was used last', () => {
        expect(buildNewSessionInFolderRouteParams({ draftId: 'draft-id', folder: {
            folderId: 'ideas', serverId: 'server-2', workspaceScopeHint: { serverId: 'server-2', machineId: 'machine-1', rootPath: '/repo' },
            workspace: { t: 'managedSessions', serverId: 'server-2', machineId: 'machine-1' },
        } })).toEqual({ draftId: 'draft-id', spawnServerId: 'server-2', machineId: 'machine-1', directoryKind: 'managed', sectionId: 'ideas' });
    });

    it('starts in the checkout of a Project’s folder', () => {
        expect(buildNewSessionInFolderRouteParams({ draftId: 'draft-id', folder: {
            folderId: 'hotfixes', serverId: 'server-2', workspaceScopeHint: { serverId: 'server-2', machineId: 'machine-1', rootPath: '/repo' },
            workspace: { t: 'workspaceRef', serverId: 'server-2', workspaceRefId: 'shop' },
        } })).toEqual({ draftId: 'draft-id', spawnServerId: 'server-2', machineId: 'machine-1', directory: '/repo', sectionId: 'hotfixes' });
    });
});

describe('buildMachinePickerRouteParams', () => {
    it('includes selected machine and target server params when provided', () => {
        expect(
            buildMachinePickerRouteParams({
                dataId: 'draft-1',
                draftId: 'draft-id',
                machinePoolId: 'pool-1',
                selectedMachineId: 'machine-1',
                targetServerId: 'server-2',
            }),
        ).toEqual({
            dataId: 'draft-1',
            draftId: 'draft-id',
            machinePoolId: 'pool-1',
            selectedId: 'machine-1',
            spawnServerId: 'server-2',
        });
    });

    it('omits empty params', () => {
        expect(
            buildMachinePickerRouteParams({
                dataId: '',
                machinePoolId: '',
                selectedMachineId: '',
                targetServerId: '',
            }),
        ).toEqual({});
    });
});

describe('buildServerPickerRouteParams', () => {
    it('includes selected server when provided', () => {
        expect(
            buildServerPickerRouteParams({
                dataId: 'draft-1',
                draftId: 'draft-id',
                targetServerId: 'server-2',
            }),
        ).toEqual({
            dataId: 'draft-1',
            draftId: 'draft-id',
            selectedId: 'server-2',
            spawnServerId: 'server-2',
        });
    });

    it('omits optional params when missing', () => {
        expect(
            buildServerPickerRouteParams({
                dataId: null,
                targetServerId: null,
            }),
        ).toEqual({});
    });
});

describe('buildProfilePickerRouteParams', () => {
    it('includes selected profile, machine, and spawn target server params when provided', () => {
        expect(
            buildProfilePickerRouteParams({
                dataId: 'draft-1',
                draftId: 'draft-id',
                selectedProfileId: 'profile-1',
                selectedMachineId: 'machine-1',
                targetServerId: 'server-2',
            }),
        ).toEqual({
            dataId: 'draft-1',
            draftId: 'draft-id',
            selectedId: 'profile-1',
            machineId: 'machine-1',
            spawnServerId: 'server-2',
        });
    });

    it('omits optional params when missing', () => {
        expect(
            buildProfilePickerRouteParams({
                dataId: null,
                selectedProfileId: null,
                selectedMachineId: null,
                targetServerId: null,
            }),
        ).toEqual({});
    });
});

describe('buildSecretRequirementRouteParams', () => {
    it('includes new-session context, machine, and spawn target server params when provided', () => {
        expect(
            buildSecretRequirementRouteParams({
                dataId: 'draft-1',
                draftId: 'draft-id',
                selectedMachineId: 'machine-1',
                targetServerId: 'server-2',
            }),
        ).toEqual({
            dataId: 'draft-1',
            draftId: 'draft-id',
            machineId: 'machine-1',
            spawnServerId: 'server-2',
        });
    });

    it('omits optional params when missing', () => {
        expect(
            buildSecretRequirementRouteParams({
                dataId: null,
                selectedMachineId: null,
                targetServerId: null,
            }),
        ).toEqual({});
    });
});
