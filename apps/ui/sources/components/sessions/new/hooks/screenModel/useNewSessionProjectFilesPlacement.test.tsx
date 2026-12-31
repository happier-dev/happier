import { act } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { useNewSessionProjectFilesPlacement } from './useNewSessionProjectFilesPlacement';
import { ManagedCreationSelectionV1Schema } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { loadLocalSettings } from '@/sync/domains/state/settingsPersistence';

describe('Project files authoring in the current placement', () => {
    it('submits the same preset with explicit no files in Cloud and restores the local choice', async () => {
        const source = { target: { serverId: 'home', machineId: 'laptop' }, directory: '/old/repo' };
        const selection = ManagedCreationSelectionV1Schema.parse({
            kind: 'preset', homeId: 'home', id: 'sandbox', revision: 1,
        });
        const hook = await renderHook((cloud: boolean) => useNewSessionProjectFilesPlacement({
            draftKey: 'project', executionTarget: null,
            managedMachineSelection: { selection },
            projectFilesSource: source, agentEnvironmentSelected: cloud,
        }), { initialProps: false });
        try {
            await act(async () => hook.getCurrent().selectCloudFolder(source));
            await hook.rerender(true);
            expect(hook.getCurrent().sessionPlacement).toEqual({ kind: 'preset', homeId: 'home', presetId: 'sandbox',
                projectFiles: { kind: 'none' } });
            await hook.rerender(false);
            expect(hook.getCurrent().sessionPlacement).toEqual({ kind: 'preset', homeId: 'home', presetId: 'sandbox',
                projectFiles: { kind: 'copy_once' }, projectFilesSource: source });
        } finally { await hook.unmount(); }
    });

    it('keeps the exact source Machine and folder when changing transfer and reopening a cloud preset draft', async () => {
        const source = { target: { serverId: 'home', machineId: 'laptop' }, directory: '/notes' };
        const input = {
            draftKey: 'cloud-folder', executionTarget: null, managedMachineSelection: { selection: ManagedCreationSelectionV1Schema.parse({
                kind: 'preset', homeId: 'home', id: 'cloud', revision: 1,
            }) },
        };
        const hook = await renderHook(() => useNewSessionProjectFilesPlacement(input));
        await act(async () => hook.getCurrent().selectCloudFolder(source));
        expect(hook.getCurrent().sessionPlacement).toEqual({ kind: 'preset', homeId: 'home', presetId: 'cloud',
            projectFiles: { kind: 'copy_once' }, projectFilesSource: source });
        const transfer = { kind: 'sync', mode: 'keep_synced' } as const;
        await act(async () => hook.getCurrent().onProjectFilesChange(transfer));
        const hydratedPlacement = hook.getCurrent().sessionPlacement;
        expect(hydratedPlacement).toEqual({ kind: 'preset', homeId: 'home', presetId: 'cloud',
            projectFiles: transfer, projectFilesSource: source });
        await hook.unmount();
        const reopened = await renderHook(() => useNewSessionProjectFilesPlacement({ ...input, hydratedPlacement }));
        expect(reopened.getCurrent().projectFilesOutcome).toMatchObject({ choice: transfer, source });
        await act(async () => reopened.getCurrent().selectCloudNoFolder());
        expect(reopened.getCurrent().sessionPlacement).toEqual({ kind: 'preset', homeId: 'home', presetId: 'cloud',
            projectFiles: { kind: 'none' } });
        await reopened.unmount();
    });
    it('sends an explicit cloud repository and branch without a source Machine folder', async () => {
        const source = { provider: { id: 'happier.scm.forge.github/github', kind: 'github' as const,
            displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: 'acme/web', defaultBranch: 'main' }, protocol: 'https' as const };
        const gitAccount = { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId: 'maya' };
        const hook = await renderHook(() => useNewSessionProjectFilesPlacement({
            draftKey: 'cloud-repo', executionTarget: null,
            projectFilesSource: { target: { serverId: 'home', machineId: 'laptop' }, directory: '/old/repo' },
            managedMachineSelection: { selection: ManagedCreationSelectionV1Schema.parse({
                kind: 'preset', homeId: 'home', id: 'cloud', revision: 1,
            }) },
        }));
        await act(async () => hook.getCurrent().selectCloudRepository({ source, branch: 'main', gitAccount }));
        expect(hook.getCurrent().sessionPlacement).toEqual({ kind: 'preset', homeId: 'home', presetId: 'cloud',
            projectFiles: { kind: 'git_clone', source, branch: 'main', gitAccount } });
        expect(hook.getCurrent().projectFilesOutcome).toMatchObject({ origin: 'override', placementKind: 'preset' });
        await act(async () => hook.getCurrent().selectCloudBranch('release'));
        expect(hook.getCurrent().sessionPlacement).toMatchObject({ projectFiles: { source, branch: 'release' } });
        await hook.unmount();
    });
    it('keeps the Code repository when a Pool rebinds its selected Machine', async () => {
        const source = { provider: { id: 'happier.scm.forge.github/github', kind: 'github' as const,
            displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: 'acme/web', defaultBranch: 'main' }, protocol: 'https' as const };
        const poolId = '3a948f0c-bc30-491c-b764-37f0e6744d1f';
        const hook = await renderHook((machineId: string) => useNewSessionProjectFilesPlacement({
            draftKey: 'pool-repo', managedMachineSelection: null,
            executionTarget: { kind: 'machine', target: { serverId: 'home', machineId },
                selectionOrigin: { kind: 'machine_pool', poolId } },
        }), { initialProps: 'first-machine' });
        await act(async () => hook.getCurrent().selectCloudRepository({ source, branch: 'main' }));
        await hook.rerender('second-machine');
        expect(hook.getCurrent().sessionPlacement).toEqual({ kind: 'machine',
            target: { serverId: 'home', machineId: 'second-machine' },
            projectFiles: { kind: 'git_clone', source, branch: 'main' } });
        await hook.unmount();
    });
    it('retains the selected Home or Team App repository ID for cloud clone', async () => {
        const source = { provider: { id: 'happier.scm.forge.github/github', kind: 'github' as const,
            displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: 'acme/private', defaultBranch: 'trunk' }, protocol: 'https' as const };
        const gitHubApp = { installationId: 'installation-7', repositoryId: 42 };
        const hook = await renderHook(() => useNewSessionProjectFilesPlacement({ draftKey: 'app-repo',
            executionTarget: null, managedMachineSelection: { selection: ManagedCreationSelectionV1Schema.parse({
                kind: 'preset', homeId: 'home', id: 'cloud', revision: 1,
            }) },
        }));
        await act(async () => hook.getCurrent().selectCloudRepository({ source, branch: 'trunk', gitHubApp }));
        expect(hook.getCurrent().sessionPlacement).toMatchObject({ projectFiles: {
            kind: 'git_clone', source, branch: 'trunk', gitHubApp,
        } });
        await hook.unmount();
    });
    it('keeps a hydrated guest checkout only while its Machine and folder are selected', async () => {
        const workspace = { v: 2 as const, kind: 'managed' as const, serverId: 'home', workspaceId: 'guest-ref',
            managedId: 'guest', rootPath: '/repo', controller: { machineId: 'controller', installationId: 'install' } };
        const hydratedPlacement = { kind: 'in_place' as const, workspace };
        let selectedPath = '/repo';
        let machineId = 'controller';
        const hook = await renderHook(() => useNewSessionProjectFilesPlacement({
            draftKey: 'project', selectedPath,
            executionTarget: { kind: 'machine', target: { serverId: 'home', machineId } },
            managedMachineSelection: null, hydratedPlacement,
        }));
        expect(hook.getCurrent().sessionPlacement).toEqual({ ...hydratedPlacement, agent: 'workspace' });
        expect(hook.getCurrent().projectFilesOutcome).toEqual({ origin: 'default', placementKind: 'in_place' });
        selectedPath = '/other';
        await hook.rerender();
        expect(hook.getCurrent().sessionPlacement).toBeUndefined();
        selectedPath = '/repo';
        machineId = 'other';
        await hook.rerender();
        expect(hook.getCurrent().sessionPlacement).toBeUndefined();
        await hook.unmount();
    });

    it('reopens a Copy once draft on the chosen Machine with the original managed Project as its source', async () => {
        const target = { serverId: 'home', machineId: 'shared-use-machine' };
        const workspace = { v: 2 as const, kind: 'managed' as const, serverId: 'home', workspaceId: 'ssh-ref',
            managedId: 'ssh-host', rootPath: '/repo', controller: { machineId: 'controller', installationId: 'install' } };
        const projectFilesSource = { kind: 'managed' as const, workspace };
        const hydratedPlacement = { kind: 'machine' as const, target, projectFilesSource,
            projectFiles: { kind: 'copy_once' as const } };
        const hook = await renderHook(() => useNewSessionProjectFilesPlacement({
            draftKey: 'project', executionTarget: { kind: 'machine', target }, managedMachineSelection: null, hydratedPlacement,
        }));
        try {
            expect(hook.getCurrent().sessionPlacement).toEqual(hydratedPlacement);
            expect(hook.getCurrent().managedProjectPlacement?.workspace).toEqual(workspace);
        } finally { await hook.unmount(); }
    });

    it('sends where the Agent runs for an in-place checkout and remembers it for that Project', async () => {
        const target = { serverId: 'home', machineId: 'controller' };
        const workspace = { v: 2 as const, kind: 'managed' as const, serverId: 'home', workspaceId: 'agent-pick-ref',
            managedId: 'coder-resource', rootPath: '/home/coder/api',
            controller: { machineId: target.machineId, installationId: 'install' } };
        type Input = Parameters<typeof useNewSessionProjectFilesPlacement>[0];
        const render = (draftKey: string, hydratedPlacement: Input['hydratedPlacement'],
            controllerAgent: Input['controllerAgent'] = 'available', selectedTarget = target) =>
            renderHook(() => useNewSessionProjectFilesPlacement({
                draftKey, selectedPath: workspace.rootPath, executionTarget: { kind: 'machine', target: selectedTarget },
                managedMachineSelection: null, hydratedPlacement, controllerAgent,
            }));
        // A Project seed has made no choice yet: the Agent runs in the workspace, and the draft says so explicitly.
        const first = await render('first', { kind: 'in_place', workspace });
        expect(first.getCurrent().managedProjectPlacement?.agent).toBe('workspace');
        const savedFirst = first.getCurrent().sessionPlacement;
        expect(savedFirst).toEqual({ kind: 'in_place', workspace, agent: 'workspace' });
        await first.unmount();

        const awaitingProjection = await render('awaiting-projection', { kind: 'in_place', workspace }, 'unknown');
        await act(async () => awaitingProjection.getCurrent().managedProjectPlacement?.selectAgent('controller'));
        expect(awaitingProjection.getCurrent().sessionPlacement).toEqual({ kind: 'in_place', workspace, agent: 'workspace' });
        await awaitingProjection.unmount();

        const second = await render('second', { kind: 'in_place', workspace });
        await act(async () => second.getCurrent().managedProjectPlacement?.selectAgent('controller'));
        expect(second.getCurrent().sessionPlacement).toEqual({ kind: 'in_place', workspace, agent: 'controller' });
        expect(loadLocalSettings()).not.toHaveProperty('remoteWorkspaceAgentV1');
        // A round trip through a copy keeps the choice.
        await act(async () => second.getCurrent().managedProjectPlacement?.select('copy'));
        await act(async () => second.getCurrent().managedProjectPlacement?.select('in_place'));
        expect(second.getCurrent().sessionPlacement).toEqual({ kind: 'in_place', workspace, agent: 'controller' });
        await second.unmount();

        // The first draft reopens as it was saved, not as the Project's latest choice.
        const reopened = await render('first', savedFirst);
        expect(reopened.getCurrent().managedProjectPlacement?.agent).toBe('workspace');
        expect(reopened.getCurrent().sessionPlacement).toEqual(savedFirst);
        await reopened.unmount();
        // A new draft for the Project starts from the remembered choice; another Project does not.
        const next = await render('third', { kind: 'in_place', workspace });
        expect(next.getCurrent().sessionPlacement).toEqual({ kind: 'in_place', workspace, agent: 'controller' });
        await next.unmount();
        const other = await render('fourth', { kind: 'in_place', workspace: { ...workspace, workspaceId: 'other-project' } });
        expect(other.getCurrent().managedProjectPlacement?.agent).toBe('workspace');
        await other.unmount();
        const otherTarget = { ...target, serverId: 'another-home' };
        const otherHome = await render('other-home', {
            kind: 'in_place', workspace: { ...workspace, serverId: otherTarget.serverId },
        }, 'available', otherTarget);
        expect(otherHome.getCurrent().managedProjectPlacement?.agent).toBe('workspace');
        await otherHome.unmount();
        // An Agent that cannot run from the controller is never sent there, even when the Project remembers it.
        const unsupported = await render('fifth', { kind: 'in_place', workspace }, 'unavailable');
        expect(unsupported.getCurrent().managedProjectPlacement).toMatchObject({ agent: 'workspace', controllerAgent: 'unavailable' });
        expect(unsupported.getCurrent().sessionPlacement).toEqual({ kind: 'in_place', workspace, agent: 'workspace' });
        await unsupported.unmount();
        // While support is still being read, the remembered choice stands rather than flipping.
        const reading = await render('sixth', { kind: 'in_place', workspace }, 'unknown');
        expect(reading.getCurrent().managedProjectPlacement?.agent).toBe('controller');
        await reading.unmount();

    });

    it.each(['ssh', 'coder'])('offers the controller copy for a %s root through its managed address', async provider => {
        const target = { serverId: 'home', machineId: 'controller' };
        const workspace = { v: 2 as const, kind: 'managed' as const, serverId: target.serverId,
            workspaceId: `${provider}-checkout`, managedId: `${provider}-resource`, rootPath: '/repo',
            controller: { machineId: target.machineId, installationId: 'install' } };
        let machineId = target.machineId;
        let hydratedPlacement: Parameters<typeof useNewSessionProjectFilesPlacement>[0]['hydratedPlacement'] = { kind: 'in_place', workspace };
        const hook = await renderHook(() => useNewSessionProjectFilesPlacement({
            draftKey: 'project', selectedPath: workspace.rootPath,
            executionTarget: { kind: 'machine', target: { ...target, machineId } },
            managedMachineSelection: null, hydratedPlacement,
            projectFilesSource: { target, directory: workspace.rootPath },
        }));

        expect(hook.getCurrent().managedProjectPlacement).toMatchObject({ workspace, selected: 'in_place' });
        await act(async () => hook.getCurrent().managedProjectPlacement?.select('copy'));
        const copyPlacement = {
            kind: 'machine' as const, target, projectFilesSource: { kind: 'managed' as const, workspace },
            projectFiles: { kind: 'copy_once' as const },
        };
        expect(hook.getCurrent().sessionPlacement).toEqual(copyPlacement);
        expect(hook.getCurrent().managedProjectPlacement?.selected).toBe('copy');
        await hook.unmount();

        hydratedPlacement = copyPlacement;
        const reopened = await renderHook(() => useNewSessionProjectFilesPlacement({
            draftKey: 'project', selectedPath: workspace.rootPath,
            executionTarget: { kind: 'machine', target: { ...target, machineId } },
            managedMachineSelection: null, hydratedPlacement,
            projectFilesSource: { target, directory: workspace.rootPath },
        }));
        expect(reopened.getCurrent().sessionPlacement).toEqual(copyPlacement);
        await act(async () => reopened.getCurrent().managedProjectPlacement?.select('in_place'));
        expect(reopened.getCurrent().sessionPlacement).toEqual({ kind: 'in_place', workspace, agent: 'workspace' });
        machineId = 'other-controller';
        await reopened.rerender();
        expect(reopened.getCurrent().managedProjectPlacement).toBeUndefined();
        await reopened.unmount();
    });

    it('selects all four canonical Project files modes for a remote workspace copy and returns to in-place cleanly', async () => {
        const target = { serverId: 'home', machineId: 'controller' };
        const workspace = { v: 2 as const, kind: 'managed' as const, serverId: target.serverId,
            workspaceId: 'coder-checkout', managedId: 'coder-resource', rootPath: '/home/coder/api',
            controller: { machineId: target.machineId, installationId: 'install' } };
        const hook = await renderHook(() => useNewSessionProjectFilesPlacement({
            draftKey: 'project', selectedPath: workspace.rootPath,
            executionTarget: { kind: 'machine', target },
            managedMachineSelection: null, hydratedPlacement: { kind: 'in_place', workspace },
        }));

        expect(hook.getCurrent().managedProjectPlacement).toMatchObject({
            workspace, selected: 'in_place', copyOptionId: null,
        });

        await act(async () => hook.getCurrent().managedProjectPlacement?.selectCopyOption('copy_once'));
        expect(hook.getCurrent().managedProjectPlacement?.selected).toBe('copy');
        expect(hook.getCurrent().managedProjectPlacement?.copyOptionId).toBe('copy_once');
        expect(hook.getCurrent().sessionPlacement).toEqual({
            kind: 'machine', target, projectFilesSource: { kind: 'managed', workspace },
            projectFiles: { kind: 'copy_once' },
        });

        await act(async () => hook.getCurrent().managedProjectPlacement?.selectCopyOption('git_clone'));
        expect(hook.getCurrent().managedProjectPlacement?.copyOptionId).toBe('git_clone');
        expect(hook.getCurrent().sessionPlacement).toEqual({
            kind: 'machine', target, projectFilesSource: { kind: 'managed', workspace },
            projectFiles: { kind: 'git_clone' },
        });

        await act(async () => hook.getCurrent().managedProjectPlacement?.selectCopyOption('keep_synced'));
        expect(hook.getCurrent().managedProjectPlacement?.copyOptionId).toBe('keep_synced');
        expect(hook.getCurrent().sessionPlacement).toEqual({
            kind: 'machine', target, projectFilesSource: { kind: 'managed', workspace },
            projectFiles: { kind: 'sync', mode: 'keep_synced' },
        });

        await act(async () => hook.getCurrent().managedProjectPlacement?.selectCopyOption('keep_both_in_sync'));
        expect(hook.getCurrent().managedProjectPlacement?.copyOptionId).toBe('keep_both_in_sync');
        expect(hook.getCurrent().sessionPlacement).toEqual({
            kind: 'machine', target, projectFilesSource: { kind: 'managed', workspace },
            projectFiles: { kind: 'sync', mode: 'keep_both_in_sync' },
        });

        await act(async () => hook.getCurrent().managedProjectPlacement?.select('in_place'));
        expect(hook.getCurrent().managedProjectPlacement?.selected).toBe('in_place');
        expect(hook.getCurrent().managedProjectPlacement?.copyOptionId).toBeNull();
        expect(hook.getCurrent().sessionPlacement).toEqual({ kind: 'in_place', workspace, agent: 'workspace' });
        await hook.unmount();
    });

    it('reopens a cloud draft without a folder when nothing says the person chose one', async () => {
        const hook = await renderHook(() => useNewSessionProjectFilesPlacement({ draftKey: 'draft', executionTarget: null,
            managedMachineSelection: { selection: ManagedCreationSelectionV1Schema.parse({ kind: 'preset', homeId: 'home', id: 'preset', revision: 1 }) },
            hydratedPlacement: { kind: 'preset', homeId: 'home', presetId: 'preset',
                projectFilesSource: { target: { serverId: 'home', machineId: 'source' }, directory: '/last-used' } } }));
        expect(hook.getCurrent().sessionPlacement).toEqual({ kind: 'preset', homeId: 'home', presetId: 'preset' });
        await hook.unmount();
    });
    it('keeps the chosen method and its Included policy when restoring a draft', async () => {
        const policy = { v: 1 as const, selection: 'all_files' as const,
            extraIgnorePatterns: ['private/**'], extraIncludePatterns: ['build/result.txt'] };
        const contentPolicy = { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) };
        const projectFilesSource = { target: { serverId: 'home', machineId: 'source' }, directory: '/source' };
        const hook = await renderHook(() => useNewSessionProjectFilesPlacement({ draftKey: 'draft', executionTarget: null,
            managedMachineSelection: { selection: ManagedCreationSelectionV1Schema.parse({ kind: 'preset', homeId: 'home', id: 'preset', revision: 1 }) },
            hydratedPlacement: { kind: 'preset', homeId: 'home', presetId: 'preset', projectFilesSource,
                projectFiles: { kind: 'sync', mode: 'keep_both_in_sync', contentPolicy } } }));
        expect(hook.getCurrent().sessionPlacement).toMatchObject({ projectFilesSource,
            projectFiles: { kind: 'sync', mode: 'keep_both_in_sync', contentPolicy } });
        await act(async () => hook.getCurrent().onProjectFilesChange({ kind: 'copy_once', contentPolicy }));
        expect(hook.getCurrent().sessionPlacement).toMatchObject({ projectFiles: { kind: 'copy_once', contentPolicy } });
        await act(async () => hook.getCurrent().onProjectFilesChange({ kind: 'sync', mode: 'keep_synced', contentPolicy }));
        expect(hook.getCurrent().sessionPlacement).toMatchObject({ projectFiles: { kind: 'sync', mode: 'keep_synced', contentPolicy } });
        const gitAccount = { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId: 'work' };
        await act(async () => hook.getCurrent().onProjectFilesChange({ kind: 'git_clone', branch: 'feature/work', gitAccount,
            source: { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                repository: { nameWithOwner: 'owner/project' }, protocol: 'https' } }));
        expect(hook.getCurrent().sessionPlacement).toMatchObject({ projectFiles: { gitAccount } });
        await act(async () => hook.getCurrent().onProjectFilesChange(undefined));
        expect(hook.getCurrent().projectFilesOutcome).toMatchObject({ origin: 'default', source: projectFilesSource });
        await hook.unmount();
    });
    it.each([
        { selection: { kind: 'preset', homeId: 'home', id: 'preset', revision: 1 }, expected: { kind: 'preset', homeId: 'home', presetId: 'preset' } },
        { selection: { kind: 'one-off', homeId: 'home', launch: {
            provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {},
        }, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false }, expected: { kind: 'managed' } },
    ])('keeps default-copy source through $selection.kind creation without a second target', async ({ selection, expected }) => {
        const projectFilesSource = { target: { serverId: 'source-home', machineId: 'source-machine' }, directory: '/source/with-edits' };
        const hook = await renderHook(() => useNewSessionProjectFilesPlacement({ draftKey: 'draft', executionTarget: null,
            managedMachineSelection: { selection: ManagedCreationSelectionV1Schema.parse(selection) }, projectFilesSource }));
        expect(hook.getCurrent().projectFilesOverride).toBeUndefined();
        expect(hook.getCurrent().sessionPlacement).toEqual({ ...expected, projectFilesSource });
        expect(hook.getCurrent().projectFilesOutcome).toEqual({ origin: 'default', placementKind: expected.kind,
            source: projectFilesSource });
        await act(async () => hook.getCurrent().onProjectFilesChange({ kind: 'sync', mode: 'keep_both_in_sync' }));
        expect(hook.getCurrent().sessionPlacement).toEqual({ ...expected, projectFilesSource,
            projectFiles: { kind: 'sync', mode: 'keep_both_in_sync' } });
        expect(hook.getCurrent().projectFilesOutcome).toEqual({ origin: 'override', placementKind: expected.kind,
            source: projectFilesSource, choice: { kind: 'sync', mode: 'keep_both_in_sync' } });
        await hook.unmount();
    });
    it('clears the restored Machine project source when the draft removes its folder', async () => {
        const target = { serverId: 'home', machineId: 'host' };
        const originalSource = { target, directory: '/original' };
        const hydratedPlacement = { kind: 'machine' as const, target, projectFilesSource: originalSource };
        let projectFilesSource: typeof originalSource | undefined = originalSource;
        const hook = await renderHook(() => useNewSessionProjectFilesPlacement({
            draftKey: 'draft', executionTarget: { kind: 'machine', target },
            managedMachineSelection: null, hydratedPlacement, projectFilesSource,
        }));
        expect(hook.getCurrent().sessionPlacement).toEqual(hydratedPlacement);

        projectFilesSource = undefined;
        await hook.rerender();
        expect(hook.getCurrent().sessionPlacement).toEqual({ kind: 'machine', target });
        expect(hook.getCurrent().projectFilesOutcome).toEqual({ origin: 'default', placementKind: 'machine' });

        projectFilesSource = { target, directory: '/replacement' };
        await hook.rerender();
        expect(hook.getCurrent().sessionPlacement).toEqual({ ...hydratedPlacement, projectFilesSource });
        await hook.unmount();
    });

    it('lets a cloud draft choose No folder without retaining a source Machine', async () => {
        const source = { target: { serverId: 'home', machineId: 'laptop' }, directory: '/edited' };
        const hook = await renderHook(() => useNewSessionProjectFilesPlacement({ draftKey: 'draft', executionTarget: null,
            managedMachineSelection: { selection: ManagedCreationSelectionV1Schema.parse({ kind: 'preset', homeId: 'home',
                id: 'guest', revision: 1 }) }, projectFilesSource: source }));
        expect(hook.getCurrent().sessionPlacement).toMatchObject({ projectFilesSource: source });
        await act(async () => hook.getCurrent().selectCloudNoFolder());
        expect(hook.getCurrent().sessionPlacement).toEqual({ kind: 'preset', homeId: 'home', presetId: 'guest',
            projectFiles: { kind: 'none' } });
        await hook.unmount();
    });

    it('retains a matching reopened choice, supports restoring the default, and leaves another Machine independent', async () => {
        let machineId = 'host';
        const hydratedPlacement = { kind: 'machine' as const, target: { serverId: 'home', machineId: 'host' },
            projectFiles: { kind: 'sync' as const, mode: 'keep_synced' as const } };
        const hook = await renderHook(() => useNewSessionProjectFilesPlacement({ draftKey: 'draft',
            executionTarget: { kind: 'machine', target: { serverId: 'home', machineId } },
            managedMachineSelection: null, hydratedPlacement }));
        expect(hook.getCurrent().sessionPlacement).toEqual(hydratedPlacement);
        await act(async () => hook.getCurrent().onProjectFilesChange({ kind: 'copy_once' }));
        expect(hook.getCurrent().sessionPlacement).toMatchObject({ projectFiles: { kind: 'copy_once' } });
        machineId = 'other-host';
        await hook.rerender();
        expect(hook.getCurrent().sessionPlacement).toBeUndefined();
        expect(hook.getCurrent().projectFilesOverride).toBeUndefined();
        machineId = 'host';
        await hook.rerender();
        await act(async () => hook.getCurrent().onProjectFilesChange(undefined));
        expect(hook.getCurrent().sessionPlacement).toEqual({ kind: 'machine', target: hydratedPlacement.target });
        await hook.unmount();
    });
});
