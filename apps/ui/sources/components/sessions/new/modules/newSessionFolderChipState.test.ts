import { describe, expect, it } from 'vitest';

import { resolveContainerProjectFolderChoice, resolveNewSessionFolderChipState } from './newSessionFolderChipState';

describe('resolveContainerProjectFolderChoice', () => {
    it('offers an existing container its reported folder, ticked while the Session would start there', () => {
        const existing = { createsDevcontainer: false, directoryKind: 'path' as const, selectedPath: '~',
            machineHomeDir: '/home/node', devcontainerWorkspaceFolder: '/home/node' };
        expect(resolveContainerProjectFolderChoice(existing)).toEqual({ selected: true });
        expect(resolveContainerProjectFolderChoice({ ...existing, selectedPath: '/srv/other' })).toEqual({ selected: false });
        expect(resolveContainerProjectFolderChoice({ ...existing, directoryKind: 'managed' })).toEqual({ selected: false });
        expect(resolveContainerProjectFolderChoice({ ...existing, directoryKind: 'devcontainerWorkspace', selectedPath: '' }))
            .toEqual({ selected: true });
        expect(resolveContainerProjectFolderChoice({ ...existing, devcontainerWorkspaceFolder: undefined })).toBeUndefined();
    });
});

describe('resolveNewSessionFolderChipState', () => {
    it('names the folder that is copied to the chosen Machine, which starts without a folder of its own', () => {
        const input = { directoryKind: 'managed' as const, selectedPath: '', machineHomeDir: '/home/destination',
            copiedFolder: '/home/source/tomato', machineUnavailableReason: null };
        const copied = { kind: 'folder', path: '/home/source/tomato', copied: true };
        expect(resolveNewSessionFolderChipState(input)).toEqual(copied);
        expect(resolveNewSessionFolderChipState({ ...input, machineUnavailableReason: 'Offline' }))
            .toEqual({ kind: 'machine_unavailable', label: copied, reason: 'Offline' });
        expect(resolveNewSessionFolderChipState({ ...input, directoryKind: 'path', selectedPath: '/srv/own' }))
            .toEqual({ kind: 'folder', path: '/srv/own' });
    });

    it('recognizes the reported container folder by its path, with a path-free label before enrollment', () => {
        const input = { directoryKind: 'path' as const, selectedPath: '/workspaces/project',
            devcontainerWorkspaceFolder: '/workspaces/project', machineUnavailableReason: null };
        expect(resolveNewSessionFolderChipState(input)).toEqual({ kind: 'project_folder', path: '/workspaces/project' });
        expect(resolveNewSessionFolderChipState({ ...input, selectedPath: '/workspaces/other' }))
            .toEqual({ kind: 'folder', path: '/workspaces/other' });
        expect(resolveNewSessionFolderChipState({ ...input, directoryKind: 'devcontainerWorkspace', selectedPath: '' }))
            .toEqual({ kind: 'project_folder', path: '/workspaces/project' });
        expect(resolveNewSessionFolderChipState({ ...input, directoryKind: 'devcontainerWorkspace',
            selectedPath: '', devcontainerWorkspaceFolder: undefined, broughtCode: {}, launchPreparable: true }))
            .toEqual({ kind: 'project_folder' });
        expect(resolveNewSessionFolderChipState({ ...input, directoryKind: 'managed' })).toEqual({ kind: 'none' });
        expect(resolveNewSessionFolderChipState({ ...input, selectedPath: '~\\project', machineHomeDir: '/workspaces/' }))
            .toEqual({ kind: 'project_folder', path: '~/project' });
    });

    it('stops loading after a failed directory read without overriding an explicit folder or No folder', () => {
        const input = { directoryKind: 'path' as const, selectedPath: '', machineUnavailableReason: null,
            missingFolderReason: 'Could not check your folders' };
        expect(resolveNewSessionFolderChipState(input)).toEqual({ kind: 'failed', reason: input.missingFolderReason });
        expect(resolveNewSessionFolderChipState({ ...input, selectedPath: '/chosen' }))
            .toEqual({ kind: 'folder', path: '/chosen' });
        expect(resolveNewSessionFolderChipState({ ...input, directoryKind: 'managed' }))
            .toEqual({ kind: 'none' });
    });

    it('keeps the last-known folder while the selected Machine is resolving, then uses its current folder', () => {
        const input = { directoryKind: 'path' as const, selectedPath: '', lastKnownPath: '/Users/alice/repo',
            machineHomeDir: '/Users/alice', machineUnavailableReason: null };
        expect(resolveNewSessionFolderChipState(input)).toEqual({ kind: 'resolving', lastKnownPath: '~/repo' });
        expect(resolveNewSessionFolderChipState({ ...input, machineUnavailableReason: 'Checking machine' }))
            .toEqual({ kind: 'machine_unavailable', label: { kind: 'folder', path: '~/repo' }, reason: 'Checking machine' });
        expect(resolveNewSessionFolderChipState({ ...input, selectedPath: '/Users/alice/new' }))
            .toEqual({ kind: 'folder', path: '~/new' });
        expect(resolveNewSessionFolderChipState({ ...input, directoryKind: 'managed' }))
            .toEqual({ kind: 'none' });
    });
    it('shows ~ for the machine home in the ordinary chip, including an unavailable machine', () => {
        const input = { directoryKind: 'path' as const, selectedPath: '~\\', machineHomeDir: 'C:\\Users\\alice\\',
            machineUnavailableReason: null };
        expect(resolveNewSessionFolderChipState(input)).toEqual({ kind: 'folder', path: '~' });
        expect(resolveNewSessionFolderChipState({ ...input, machineUnavailableReason: 'Offline' }))
            .toEqual({ kind: 'machine_unavailable', label: { kind: 'folder', path: '~' }, reason: 'Offline' });
        expect(resolveNewSessionFolderChipState({ ...input, selectedPath: 'C:\\Users\\alice2' }))
            .toEqual({ kind: 'folder', path: 'C:\\Users\\alice2' });
    });

    it('names the repository or folder a created computer brings, and asks for one while nothing is chosen', () => {
        const input = { directoryKind: 'path' as const, selectedPath: '', machineUnavailableReason: null };
        expect(resolveNewSessionFolderChipState({ ...input, broughtCode: {} })).toEqual({ kind: 'none' });
        expect(resolveNewSessionFolderChipState({ ...input, broughtCode: { repository: 'acme/web' } }))
            .toEqual({ kind: 'code', repository: 'acme/web' });
        expect(resolveNewSessionFolderChipState({ ...input, broughtCode: { folder: '/srv/web' } }))
            .toEqual({ kind: 'folder', path: '/srv/web' });
    });

    it('shows the folder, or no folder, from the directory intent', () => {
        expect(resolveNewSessionFolderChipState({ directoryKind: 'path', selectedPath: '~/code/happier', machineUnavailableReason: null }))
            .toEqual({ kind: 'folder', path: '~/code/happier' });
        expect(resolveNewSessionFolderChipState({ directoryKind: 'managed', selectedPath: '', machineUnavailableReason: null }))
            .toEqual({ kind: 'none' });
    });

    it('shows the exact selected and last-known folder names when a basename ends with a space', () => {
        const input = { directoryKind: 'path' as const, selectedPath: '/Users/alice/project ',
            machineHomeDir: '/Users/alice', machineUnavailableReason: null };
        expect(resolveNewSessionFolderChipState(input)).toEqual({ kind: 'folder', path: '~/project ' });
        expect(resolveNewSessionFolderChipState({ ...input, selectedPath: '', lastKnownPath: input.selectedPath }))
            .toEqual({ kind: 'resolving', lastKnownPath: '~/project ' });
    });

    it('is resolving, never “no folder”, while a folder intent has no path yet', () => {
        expect(resolveNewSessionFolderChipState({ directoryKind: 'path', selectedPath: '  ', machineUnavailableReason: null }))
            .toEqual({ kind: 'resolving', lastKnownPath: null });
    });

    it('asks for a Machine before loading its folder, then shows the resolved folder', () => {
        const unplaced = { directoryKind: 'path' as const, selectedPath: '', machineUnavailableReason: null,
            machineRequired: true };
        expect(resolveNewSessionFolderChipState(unplaced)).toEqual({ kind: 'machine_required' });
        const placed = { ...unplaced, machineRequired: false };
        expect(resolveNewSessionFolderChipState(placed)).toEqual({ kind: 'resolving', lastKnownPath: null });
        expect(resolveNewSessionFolderChipState({ ...placed, selectedPath: '/work/repo' }))
            .toEqual({ kind: 'folder', path: '/work/repo' });
    });

    it('keeps the current value, and the machine’s reason, while the machine is unavailable', () => {
        expect(resolveNewSessionFolderChipState({ directoryKind: 'path', selectedPath: '~/repo', machineUnavailableReason: 'Offline' }))
            .toEqual({ kind: 'machine_unavailable', label: { kind: 'folder', path: '~/repo' }, reason: 'Offline' });
        expect(resolveNewSessionFolderChipState({ directoryKind: 'managed', selectedPath: '', machineUnavailableReason: 'Offline' }))
            .toEqual({ kind: 'machine_unavailable', label: { kind: 'none' }, reason: 'Offline' });
    });
});
