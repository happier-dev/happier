import { describe, expect, it } from 'vitest';
import { WorkflowProjectTargetV1Schema } from '@happier-dev/protocol/workflows';
import { WorkflowRunsOnTargetV1Schema } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';

import {
    readWorkflowAuthoringTarget,
    resolveWorkflowProjectWorkspaceRefId,
    selectWorkflowProjectMachine,
    startsInContainerProjectFolder,
    setWorkflowProjectDirectory,
    setWorkflowProjectFiles,
    setWorkflowProjectFilesSource,
    setWorkflowProjectSessionPlacement,
    workflowPoolProject,
    workflowProjectTargetFromCheckout,
} from './workflowProjectTarget';

function ref(input: Readonly<{ id: string; machineId?: string; rootPath: string; serverId?: string }>): WorkspaceRefV1 {
    return {
        id: input.id,
        serverId: input.serverId ?? 'server-1',
        machineId: input.machineId ?? 'machine-1',
        rootPath: input.rootPath,
        label: null,
        createdAtMs: 0,
        lastOpenedAtMs: null,
    };
}

const context = {
    serverId: 'server-1',
    workspaceRefs: [
        ref({ id: 'ws-repo', rootPath: '/home/dev/repo' }),
        ref({ id: 'ws-other', rootPath: '/home/dev/other' }),
        ref({ id: 'ws-elsewhere', machineId: 'machine-2', rootPath: '/home/dev/repo' }),
    ],
} as const;

describe('workflow project target', () => {
    it('brings to a Pool only the files chosen for it', () => {
        const pool = { homeId: 'home', poolId: '00000000-0000-4000-8000-000000000001' };
        const projectFilesSource = { target: { serverId: 'home', machineId: 'machine-1' }, directory: '/repo' };
        const placed = (files?: Parameters<typeof workflowPoolProject>[1]) => workflowPoolProject(pool, files).sessionPlacement;
        expect(WorkflowRunsOnTargetV1Schema.parse(workflowPoolProject(pool))).toEqual({ directory: '~',
            sessionPlacement: { kind: 'pool', ...pool, projectFiles: { kind: 'none' } } });
        expect(placed({ projectFilesSource })).toEqual({ kind: 'pool', ...pool, projectFiles: { kind: 'copy_once' }, projectFilesSource });
        expect(placed({ projectFiles: { kind: 'none' }, projectFilesSource })).toEqual({ kind: 'pool', ...pool, projectFiles: { kind: 'none' } });
        // A folder to copy that nobody named would be a different one on every computer.
        expect(placed({ projectFiles: { kind: 'copy_once' } })).toEqual({ kind: 'pool', ...pool, projectFiles: { kind: 'none' } });
    });

    it('can use an accepted Machine checkout for repository actions and never substitutes the controller for a managed checkout', () => {
        const machine = ref({ id: 'ws-repo', rootPath: '/repo' });
        const managed = { v: 2, kind: 'managed', id: 'ws-guest', serverId: 'server-1', managedId: 'guest',
            rootPath: '/repo', controller: { machineId: 'machine-1', installationId: 'installation' }, createdAtMs: 0 } as const;
        expect(workflowProjectTargetFromCheckout(machine)).toEqual({
            kind: 'machine', target: { machineId: 'machine-1', directory: '/repo', workspaceRefId: 'ws-repo' },
        });
        expect(workflowProjectTargetFromCheckout(managed)).toEqual({ kind: 'workspace_managed_target_required' });
    });
    it('keeps in-place selection exact and drops it when selecting another folder', () => {
        const workspace = {
            v: 2, kind: 'managed', serverId: 'server-1', workspaceId: 'ws-managed', managedId: 'managed-1',
            rootPath: '/guest/repo', controller: { machineId: 'machine-1', installationId: 'installation' },
        } as const;
        const placement = { kind: 'in_place', workspace } as const;
        const current = { machineId: 'machine-1', workspaceRefId: workspace.workspaceId, directory: workspace.rootPath };
        expect(setWorkflowProjectSessionPlacement(current, placement, workspace.serverId)).toEqual({
            ...current, sessionPlacement: placement,
        });
        expect(setWorkflowProjectDirectory({
            ...context, current: { ...current, sessionPlacement: placement }, directory: '/home/dev/other',
        })).toEqual({ machineId: 'machine-1', directory: '/home/dev/other', workspaceRefId: 'ws-other' });
    });
    it('retains saved Session placement when editing the project folder', () => {
        const sessionPlacement = { kind: 'preset' as const, homeId: 'server-1', presetId: 'preset-1' };
        expect(setWorkflowProjectDirectory({ ...context,
            current: { machineId: 'machine-1', directory: '/home/dev/repo', sessionPlacement },
            directory: '/home/dev/other',
        })).toMatchObject({ directory: '/home/dev/other', workspaceRefId: 'ws-other', sessionPlacement });
    });

    it('does not pick a checkout when the selected Home and root have duplicate refs', () => {
        expect(resolveWorkflowProjectWorkspaceRefId({
            ...context,
            workspaceRefs: [ref({ id: 'first', rootPath: '/repo' }), ref({ id: 'second', rootPath: '/repo/' })],
            machineId: 'machine-1', directory: '/repo',
        })).toBeUndefined();
    });

    it('requires a containing Home before binding a folder', () => {
        expect(resolveWorkflowProjectWorkspaceRefId({
            ...context, serverId: null, machineId: 'machine-1', directory: '/home/dev/repo',
        })).toBeUndefined();
    });
    it('keeps a managed Session intent when changing Machine and binds a project only after choosing a folder', () => {
        const current = { machineId: 'machine-1', directory: { kind: 'managed' as const } };
        const next = selectWorkflowProjectMachine({ ...context, current, machineId: 'machine-2', defaultDirectory: '/home/dev/repo' });
        expect(next).toEqual({ machineId: 'machine-2', directory: { kind: 'managed' } });
        expect(setWorkflowProjectDirectory({ ...context, current: next, directory: '/home/dev/repo' }))
            .toEqual({ machineId: 'machine-2', directory: '/home/dev/repo', workspaceRefId: 'ws-elsewhere' });
    });
    it('reads a definition without a folder as no folder, and a cloud preset chosen from there as that preset', () => {
        const project = { machineId: 'machine-1', directory: '~' };
        const shown = readWorkflowAuthoringTarget(project, { kind: 'fresh', directory: { kind: 'managed' } });
        expect(shown).toEqual({ machineId: 'machine-1', directory: { kind: 'managed' } });
        expect(readWorkflowAuthoringTarget(project, { kind: 'fresh' })).toBe(project);
        const placement = { kind: 'preset' as const, homeId: 'home-1', presetId: 'preset-1' };
        expect(setWorkflowProjectSessionPlacement(shown, placement)).toEqual({ ...project, sessionPlacement: placement });
        expect(setWorkflowProjectSessionPlacement(shown, undefined)).toBe(shown);
    });
    it('reopens a saved Workflow with its container project folder intent', () => {
        const project = { machineId: 'machine-1', directory: '~' };
        expect(readWorkflowAuthoringTarget(project, { kind: 'fresh', directory: { kind: 'devcontainerWorkspace' } }))
            .toEqual({ machineId: 'machine-1', directory: { kind: 'devcontainerWorkspace' } });
        expect(readWorkflowAuthoringTarget(project, { kind: 'fresh', directory: { kind: 'managed' } }))
            .toEqual({ machineId: 'machine-1', directory: { kind: 'managed' } });
    });
    it('keeps the container project folder of a saved cloud computer until another place is chosen', () => {
        const project = { machineId: 'machine-1', directory: '~',
            sessionPlacement: { kind: 'preset' as const, homeId: 'home-1', presetId: 'dev-box', projectFiles: { kind: 'none' as const } } };
        const folder = { kind: 'fresh' as const, directory: { kind: 'devcontainerWorkspace' as const } };
        expect(startsInContainerProjectFolder(project, folder)).toBe(true);
        expect(startsInContainerProjectFolder(project, { kind: 'fresh', directory: { kind: 'managed' } })).toBe(false);
        expect(startsInContainerProjectFolder(project, { kind: 'fresh' })).toBe(false);
        // Another kind of place: the definition's choice says nothing about it.
        expect(startsInContainerProjectFolder({ machineId: 'machine-1', directory: '/home/dev/repo' }, folder)).toBe(false);
        expect(startsInContainerProjectFolder(workflowPoolProject({ homeId: 'home-1', poolId: 'pool-1' }), folder)).toBe(false);
    });
    it('drops a binding the edited directory no longer names', () => {
        const next = setWorkflowProjectDirectory({
            ...context,
            current: { machineId: 'machine-1', directory: '/home/dev/repo', workspaceRefId: 'ws-repo' },
            directory: '/home/dev/unregistered',
        });
        expect(next).toEqual({ machineId: 'machine-1', directory: '/home/dev/unregistered' });
        expect(next).not.toHaveProperty('workspaceRefId');
    });

    it('rebinds to the WorkspaceRef that owns the new directory', () => {
        expect(setWorkflowProjectDirectory({
            ...context,
            current: { machineId: 'machine-1', directory: '/home/dev/repo', workspaceRefId: 'ws-repo' },
            directory: '/home/dev/other',
        })).toEqual({ machineId: 'machine-1', directory: '/home/dev/other', workspaceRefId: 'ws-other' });
    });

    it('keeps the binding when the edit proves the same project path', () => {
        expect(setWorkflowProjectDirectory({
            ...context,
            // Only an unresolvable ref list would otherwise be read as "gone".
            workspaceRefs: [],
            current: { machineId: 'machine-1', directory: '/home/dev/repo', workspaceRefId: 'ws-repo' },
            directory: '/home/dev/repo/',
        })).toEqual({ machineId: 'machine-1', directory: '/home/dev/repo/', workspaceRefId: 'ws-repo' });
    });

    it('never binds another Machine’s workspace to this project', () => {
        expect(resolveWorkflowProjectWorkspaceRefId({
            ...context,
            machineId: 'machine-3',
            directory: '/home/dev/repo',
        })).toBeUndefined();
        expect(resolveWorkflowProjectWorkspaceRefId({
            ...context,
            machineId: 'machine-2',
            directory: '/home/dev/repo',
        })).toBe('ws-elsewhere');
    });

    it('changing Machine replaces the directory and its binding, and re-selecting the same Machine changes nothing', () => {
        const current = { machineId: 'machine-1', directory: '/home/dev/repo', workspaceRefId: 'ws-repo' } as const;
        expect(selectWorkflowProjectMachine({
            ...context,
            current,
            machineId: 'machine-2',
            defaultDirectory: '/home/dev/repo',
        })).toEqual({ machineId: 'machine-2', directory: '/home/dev/repo', workspaceRefId: 'ws-elsewhere' });
        expect(selectWorkflowProjectMachine({
            ...context,
            current,
            machineId: 'machine-1',
            defaultDirectory: '/somewhere/else',
        })).toBe(current);
    });
});

describe('a workflow placed on a cloud preset (J6)', () => {
    const current = { machineId: 'machine-1', directory: '/repo', workspaceRefId: 'ws-1' };
    const preset = { kind: 'preset' as const, homeId: 'home-1', presetId: 'boat-node-22' };

    it('saves the chosen preset with the workflow and keeps its folder', () => {
        expect(setWorkflowProjectSessionPlacement(current, preset)).toEqual({ ...current, sessionPlacement: preset });
    });
    it('takes no folder along to a cloud preset until one is chosen', () => {
        for (const directory of ['~', '/home/dev/last-used']) {
            expect(setWorkflowProjectSessionPlacement({ machineId: 'machine-1', directory }, preset, 'source-home'))
                .toEqual({ machineId: 'machine-1', directory, sessionPlacement: preset });
        }
    });

    it('saves an explicit repository and branch without a source Machine folder', () => {
        const source = {
            provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: 'owner/project', cloneUrl: 'https://github.com/owner/project.git' },
            protocol: 'https',
        } as const;
        const selected = setWorkflowProjectSessionPlacement(current, preset, 'source-home');
        const withRepository = WorkflowProjectTargetV1Schema.parse(setWorkflowProjectFiles(selected,
            { kind: 'git_clone', source, branch: 'feature/cloud' }));
        expect(withRepository.sessionPlacement).toEqual({ ...preset,
            projectFiles: { kind: 'git_clone', source, branch: 'feature/cloud' } });
        // A way to bring a folder needs a folder: none was chosen, so there is still none.
        expect(setWorkflowProjectFiles(withRepository, { kind: 'copy_once' }, 'source-home')).toEqual(selected);
    });

    it('drops the chosen folder when No folder is chosen', () => {
        const selected = setWorkflowProjectFilesSource(setWorkflowProjectSessionPlacement(current, preset, 'source-home'),
            { id: 'selected-project', serverId: 'home-1', machineId: 'project-machine', rootPath: '/projects/selected' });
        expect(WorkflowProjectTargetV1Schema.parse(setWorkflowProjectFiles(selected, { kind: 'none' })).sessionPlacement)
            .toEqual({ ...preset, projectFiles: { kind: 'none' } });
    });
    it('shows and copies the Workflow folder in a sandbox on its own Machine, but never the home folder', () => {
        const target = { serverId: 'source-home', machineId: 'machine-1' };
        const sandbox = { kind: 'machine' as const, target, configuredSandbox: {
            kind: 'sandbox' as const, configuredSandboxId: 'kept-config', presetId: 'kept-preset', lifecycle: 'shared-kept' as const,
            provisioner: { pluginId: 'example.sandboxes', localId: 'sandbox' },
        } };
        expect(setWorkflowProjectSessionPlacement(current, sandbox, 'source-home'))
            .toMatchObject({ sessionPlacement: { projectFilesSource: { target, directory: current.directory } } });
        expect(setWorkflowProjectSessionPlacement({ machineId: 'machine-1', directory: '~' }, sandbox, 'source-home'))
            .toEqual({ machineId: 'machine-1', directory: '~', sessionPlacement: sandbox });
        for (const home of ['/home/me', '/Users/me', 'C:\\Users\\me']) {
            expect(setWorkflowProjectSessionPlacement({ machineId: 'machine-1', directory: home }, sandbox, 'source-home', home))
                .toEqual({ machineId: 'machine-1', directory: home, sessionPlacement: sandbox });
            expect(setWorkflowProjectSessionPlacement({ machineId: 'machine-1', directory: `${home}2` }, sandbox, 'source-home', home))
                .toMatchObject({ sessionPlacement: { projectFilesSource: { target, directory: `${home}2` } } });
        }
    });

    it('saves a selected Project folder as the exact Copy once source', () => {
        const selected = setWorkflowProjectSessionPlacement(current, preset, 'source-home');
        const selectedRef = { id: 'selected-project', serverId: 'home-1', machineId: 'project-machine', rootPath: '/projects/selected' };
        const withSource = WorkflowProjectTargetV1Schema.parse(setWorkflowProjectFilesSource(selected, selectedRef));
        expect(withSource).toEqual({ machineId: selectedRef.machineId, directory: selectedRef.rootPath,
            workspaceRefId: selectedRef.id, sessionPlacement: { ...preset, projectFiles: { kind: 'copy_once' },
                projectFilesSource: { target: { serverId: selectedRef.serverId, machineId: selectedRef.machineId },
                    directory: selectedRef.rootPath } } });
    });

    it.each([
        preset,
        { kind: 'machine', target: { serverId: 'source-home', machineId: current.machineId }, configuredSandbox: {
            kind: 'sandbox', configuredSandboxId: 'kept-config', presetId: 'kept-preset', lifecycle: 'shared-kept',
            provisioner: { pluginId: 'example.sandboxes', localId: 'sandbox' },
        } },
    ] as const)('saves and clears a Project files override for $kind placement', placement => {
        const selected = setWorkflowProjectSessionPlacement(current, { ...placement, projectFilesSource: {
            target: { serverId: 'source-home', machineId: current.machineId }, directory: current.directory } }, 'source-home');
        const projectFiles = { kind: 'sync', mode: 'keep_both_in_sync' } as const;
        const edited = WorkflowProjectTargetV1Schema.parse(setWorkflowProjectFiles(selected, projectFiles));
        expect(edited).toEqual({ ...current, sessionPlacement: { ...placement, projectFiles, projectFilesSource: {
            target: { serverId: 'source-home', machineId: current.machineId }, directory: current.directory,
        } } });
        const moved = setWorkflowProjectDirectory({ ...context, current: edited, directory: '/different' });
        expect(WorkflowProjectTargetV1Schema.parse(setWorkflowProjectFiles(moved, undefined))).toEqual({
            machineId: current.machineId, directory: '/different', sessionPlacement: { ...placement, projectFilesSource: {
                target: { serverId: 'source-home', machineId: current.machineId }, directory: '/different',
            } },
        });
    });

    it('keeps an admitted managed source when the local folder changes', () => {
        const sessionPlacement = WorkflowProjectTargetV1Schema.parse({ ...current, sessionPlacement: { ...preset,
            projectFilesSource: { kind: 'managed', workspace: { v: 2, kind: 'managed', serverId: 'source-home',
                workspaceId: 'workspace-1', managedId: 'managed-1', controller: { machineId: 'machine-1', installationId: 'install-1' },
                rootPath: '/managed' } } } }).sessionPlacement;
        expect(setWorkflowProjectDirectory({ ...context, current: { ...current, sessionPlacement }, directory: '/new-folder' }))
            .toMatchObject({ directory: '/new-folder', sessionPlacement });
    });

    it('goes back to the Machine when one is chosen again, even the same one', () => {
        const placed = setWorkflowProjectSessionPlacement(current, preset);
        expect(setWorkflowProjectSessionPlacement(placed, undefined)).toEqual(current);
        expect(selectWorkflowProjectMachine({ current: placed, machineId: 'machine-1', defaultDirectory: '/x', serverId: 'server-1', workspaceRefs: [] }))
            .toEqual(current);
    });
});
