import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { act } from 'react-test-renderer';
import { ManagedMachinePublicFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createManagedControllerMachineFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { ManagedMachinePresetContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { answerHomeProvidedComputer } from '@/dev/testkit/fixtures/homeProvidedComputerFixture';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { RepositoryTreeRootErrorState } = await import('./RepositoryTreeRootErrorState');
const { ManagedWorkspaceFilesBoundary } = await import('@/components/workspaces/reachability/ManagedWorkspaceStoppedState');
const { Text } = await import('@/components/ui/text/Text');
const { t } = await import('@/text');
const { formatCloudComputerHoursReset } = await import('@/components/settings/machines/managed/cloudComputerPresentation');
const { resetScopedHomeActionExecutorsForTests } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
await import('@/sync/ops/actions/defaultActionExecutor');

beforeEach(async () => {
    await home.reset();
    resetScopedHomeActionExecutorsForTests();
    await home.addHome({ name: 'Folder errors', serverUrl: 'https://folder-errors.example.test',
        serverIdentityId: 'folder-errors', accountId: 'account-a' });
});

afterEach(async () => {
    standardCleanup();
    await home.reset();
});

describe('RepositoryTreeRootErrorState recovery', () => {
    it('waits for controller presence before a first read, then preserves a confirmed offline state', async () => {
        const serverId = await home.addHome({ name: 'Cold controller', serverUrl: 'https://cold-controller.test',
            serverIdentityId: 'cold-controller', accountId: 'owner', currentAccount: true });
        const scope = { serverId, machineId: 'cold-controller' };
        const screen = await renderScreen(<RepositoryTreeRootErrorState kind="unavailable" machineScope={scope} />);
        expect(screen.findAllByTestId('repository-tree-root-loading').length).toBeGreaterThan(0);
        expect(screen.findAllByTestId('repository-tree-root-error')).toHaveLength(0);

        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
            createMachineFixture({ id: scope.machineId, active: false, activeAt: 1 }),
        ]);
        await waitForHomeGovernance(() => expect(screen.findAllByTestId('repository-tree-unreachable').length).toBeGreaterThan(0));
        expect(screen.findAllByTestId('repository-tree-root-loading')).toHaveLength(0);
    });

    it('shows the isolation reason without a retry that cannot fix it', async () => {
        const screen = await renderScreen(<RepositoryTreeRootErrorState error="agent_isolation_unavailable" onRetry={vi.fn()} />);
        expect(screen.getTextContent()).toContain(t('errors.agentIsolationUnavailable'));
        expect(screen.findAllByTestId('repository-tree-root-error-action')).toHaveLength(0);
    });

    it('says the folder is gone and where, and never says so for a computer that is out of reach', async () => {
        const missing = await renderScreen(<RepositoryTreeRootErrorState error="root_not_found" machineName="devbox" onRetry={vi.fn()} />);
        expect(missing.getTextContent()).toContain(t('files.pane.rootMissingTitle', { machine: 'devbox' }));
        expect(missing.getTextContent()).not.toContain(t('files.pane.rootErrorTitle', { machine: 'devbox' }));
        const unreachable = await renderScreen(<RepositoryTreeRootErrorState error="MACHINE_RPC_UNREACHABLE" machineName="devbox" onRetry={vi.fn()} />);
        expect(unreachable.getTextContent()).toContain(t('errors.networkError'));
        expect(unreachable.getTextContent()).not.toContain(t('files.pane.rootMissingTitle', { machine: 'devbox' }));
    });

    it('keeps retry available for a transient timeout', async () => {
        const retry = vi.fn();
        const screen = await renderScreen(<RepositoryTreeRootErrorState error="MACHINE_RPC_TIMEOUT" onRetry={retry} />);
        expect(screen.getTextContent()).toContain(t('errors.connectionTimeout'));
        await screen.pressByTestIdAsync('repository-tree-root-error-action');
        expect(retry).toHaveBeenCalledOnce();
    });

    it.each([
        ['ssh_password_authentication_failed', 'settings.accessEndpoints.limitation.authentication-failed'],
        ['native_ssh_key_authentication_failed', 'settings.accessEndpoints.limitation.authentication-failed'],
        ['ssh_host_key_changed', 'settings.accessEndpoints.limitation.host-key-mismatch'],
        ['native_ssh_host_key_unavailable', 'pluginSurfaces.state.unreachable.title'],
    ] as const)('shows the refused SSH sign-in (%s) and offers retry', async (error, reason) => {
        const retry = vi.fn();
        const screen = await renderScreen(<RepositoryTreeRootErrorState error={error} machineName="devbox" onRetry={retry} />);
        expect(screen.getTextContent()).toContain(t(reason));
        await screen.pressByTestIdAsync('repository-tree-root-error-action');
        expect(retry).toHaveBeenCalledOnce();
    });
});

describe('RepositoryTreeRootErrorState for a stopped attached workspace (remote workspaces lab project-stoppedCold)', () => {
    it('says the workspace is stopped instead of a listing failure, with no retry that cannot start it', async () => {
        const screen = await renderScreen(<RepositoryTreeRootErrorState error="managed_power_required" machineName="api-dev" onRetry={vi.fn()} />);
        expect(screen.getTextContent()).toContain(t('files.pane.managedStoppedTitle', { workspace: 'api-dev' }));
        expect(screen.getTextContent()).toContain(t('files.pane.managedStoppedReason'));
        expect(screen.findAllByTestId('repository-tree-root-error-action')).toHaveLength(0);
    });

    it('starts the workspace through its managed owner, says Starting, then reads the folder again', async () => {
        const homeId = 'srv_stopped_files';
        const serverId = await home.addHome({ name: 'Compute', serverUrl: 'https://stopped-files.test',
            serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
        const controller = { machineId: 'host', installationId: 'installation' };
        const workspace = { v: 2, kind: 'managed', serverId: homeId, workspaceId: 'project-checkout',
            managedId: 'attached', controller, rootPath: '/home/coder/api' } as const;
        const provider = { pluginId: 'happier.machine.coder', localId: 'coder' };
        const machine = ManagedMachinePublicFullV1Schema.parse({
            id: workspace.managedId, homeId, custodianAccountId: 'owner', controller, allocation: 'bound',
            creationState: 'active', desired: 'stop', desiredWhen: 'now', intentRevision: 3,
            launch: { provider, schemaVersion: 1, name: 'api-dev', choices: { existingWorkspaceId: 'native-id' } },
            resource: { contributionRef: provider, schemaVersion: 1, value: { workspaceId: 'native-id' } },
            workspaceAttachment: { os: 'linux', arch: 'x64', home: '/home/coder' },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { availability: 'present', observedAt: 1, power: 'stopped' },
        });
        let running = false;
        home.answer(serverId, '/v1/machines/managed/actions/get', { select: () => ({ body: running
            ? { ...machine, desired: 'start', intentRevision: 4, observation: { availability: 'present', observedAt: 2, power: 'running' } }
            : machine }) });
        const held = createDeferred<void>();
        const accepted = await answerExternalActionAccountForHome(home, serverId, { ...controller,
            actionId: 'machines.managed.power.set', tokenEpoch: 0, requesterInvocation: 'optional', execute: async () => {
                await held.promise;
                return { kind: 'accepted', managedId: machine.id, intentRevision: 4 };
            } });
        home.answer(serverId, '/v1/machines', { body: [accepted.machine] });
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' },
            [createManagedControllerMachineFixture({ id: controller.machineId, installationId: controller.installationId })]);
        const retry = vi.fn();
        const screen = await renderScreen(<RepositoryTreeRootErrorState error="managed_power_required" machineName="api-dev"
            onRetry={retry} workspaceScope={{ serverId, machineId: controller.machineId, rootPath: workspace.rootPath, workspace }} />);
        try {
            await waitForHomeGovernance(() => expect(screen.findAllByTestId('repository-tree-root-error-action')).not.toHaveLength(0));
            await screen.pressByTestIdAsync('repository-tree-root-error-action');
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('files.pane.managedStartingTitle', { workspace: 'api-dev' })));
            expect(home.requestsFor('/v1/actions/machines.managed.power.set')).toHaveLength(1);
            expect(retry).not.toHaveBeenCalled();
            await act(async () => { held.resolve(); });
            expect(retry).not.toHaveBeenCalled();
            await act(async () => {
                running = true;
                publishHomeAccountChange(serverId, [machine.id], {
                    feedPageConsumed: true, changeKinds: ['account'], managedMachineChangedIds: [machine.id],
                });
            });
            await waitForHomeGovernance(() => expect(retry).toHaveBeenCalledOnce());
        } finally {
            held.resolve();
        }
    });

    it('shows when Team hours return on Files and withholds Start', async () => {
        const homeId = 'srv_funded_stopped_files';
        const serverId = await home.addHome({ name: 'Compute', serverUrl: 'https://funded-stopped-files.test',
            serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
        const read = answerHomeProvidedComputer({ homeId, desired: 'stop',
            observation: { availability: 'present', observedAt: 1, power: 'stopped' } });
        if (read.presetContent.content.t !== 'plain') throw new Error('Expected a plain preset fixture');
        const preset = ManagedMachinePresetContentV1Schema.parse(read.presetContent.content.v);
        const team = { id: 'team-a', name: 'Atelier' };
        home.answer(serverId, '/v1/machines/managed/actions/get', { body: { ...read, presetContent: {
            ...read.presetContent, content: { t: 'plain', v: {
                ...preset, funding: { kind: 'home', size: 'small', teamId: team.id },
            } },
        } } });
        home.answer(serverId, '/v1/machines/managed/cloud-computers', { body: {
            sizes: ['small'], sources: [{ team, includedMillicredits: 30_000, availableMillicredits: 0 }],
            existingTeamFunding: 'usedUp',
        } });
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [{ ...createMachineFixture({ id: 'guest' }),
            managedMachineRef: { homeId, managedId: read.machine.id } }]);
        const screen = await renderScreen(<ManagedWorkspaceFilesBoundary scope={{ serverId, machineId: 'guest', rootPath: '/home/user' }}
            workspaceName="Cloud computer"><Text>its files</Text></ManagedWorkspaceFilesBoundary>);
        await waitForHomeGovernance(() => {
            expect(screen.getTextContent()).toContain(t('files.pane.managedStoppedTitle', { workspace: 'Cloud computer' }));
            expect(screen.getTextContent()).toContain(t('cloudComputers.noneUntil', { date: formatCloudComputerHoursReset(Date.now()) }));
        });
        expect(screen.findAllByTestId('repository-tree-root-error-action')).toHaveLength(0);
        expect(home.requests.filter(request => request.path.startsWith('/v1/machines/managed/cloud-computers?'))).toHaveLength(1);
    });

    it('says Starting while a computer the Home turned on has not answered yet, then shows its files', async () => {
        const homeId = 'srv_starting_files';
        const serverId = await home.addHome({ name: 'Compute', serverUrl: 'https://starting-files.test',
            serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
        const startedAt = Date.now() - 20_000;
        home.answer(serverId, '/v1/machines/managed/actions/get', { body: answerHomeProvidedComputer({ homeId,
            observation: { availability: 'present', observedAt: startedAt, power: 'running' } }) });
        const guest = (facts: { active: boolean; activeAt: number }) => ({ ...createMachineFixture({ id: 'guest', ...facts }),
            managedMachineRef: { homeId, managedId: 'cloud' } });
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [guest({ active: false, activeAt: startedAt - 600_000 })]);
        const screen = await renderScreen(<ManagedWorkspaceFilesBoundary scope={{ serverId, machineId: 'guest', rootPath: '/home/user' }} workspaceName="Cloud computer">
            <Text>its files</Text>
        </ManagedWorkspaceFilesBoundary>);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('files.pane.managedStartingTitle', { workspace: 'Cloud computer' })));
        expect(screen.getTextContent()).not.toContain('its files');
        expect(screen.findAllByTestId('repository-tree-root-error-action')).toHaveLength(0);
        await act(async () => publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [guest({ active: true, activeAt: Date.now() })]));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('its files'));
        expect(home.requests.filter(request => request.path.startsWith('/v1/machines/managed/cloud-computers?'))).toHaveLength(0);
    });
});
