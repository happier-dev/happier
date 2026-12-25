import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { describeManagedCreation } from '@/components/settings/machines/managed/managedCreationPresentation';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createAnsweredMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';

import { WorkflowTriggerSection } from './WorkflowTriggerSection';
import { createWorkflowTriggerIncompleteSeed } from './workflowTriggerStarts';

const push = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push } }).module);

const homeId = 'srv_trigger_preset';
const provider = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
let homes: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;
afterEach(async () => {
    await standardCleanup();
    await homes?.dispose();
    homes = undefined;
    retireActiveServerAccountScopeLifetime();
    resetRuntimeFetch();
    invalidateAccountEncryptionModeCache();
});

const computer = (id: string, state: Readonly<Record<string, unknown>> = {}) => ManagedMachineV1Schema.parse({
    id: `managed-${id}`, homeId, custodianAccountId: 'owner', enrolledMachineId: id,
    launch: { provider, schemaVersion: 1, name: id, choices: {} }, homePower: true,
    preset: { id: 'preset-one', revision: 1, contentEncryptionMode: 'plain' },
    resource: { contributionRef: provider, schemaVersion: 1, value: { id } },
    allocation: 'bound', creationState: 'active', desired: 'suspend', desiredWhen: 'now', intentRevision: 2,
    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
    observation: { availability: 'present', power: 'suspended', storage: 'retained', observedAt: 1 }, ...state });

/** A Workflow that runs on a saved cloud computer alone, with a repository event already picked. */
async function openOnPreset(machines: readonly ReturnType<typeof computer>[], awake: readonly string[] = []) {
    const preset = createPlainManagedMachinePresetFixture({ id: 'preset-one', homeId, revision: 1, name: 'B cloud',
        owner: { kind: 'account', accountId: 'owner' }, launch: { provider, schemaVersion: 1, name: 'B cloud', choices: {} } });
    homes = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl: 'https://trigger-preset.test', serverIdentityId: homeId, accountId: 'owner' }],
        route: request => {
            if (request.path === '/v1/machines/presets/get') return Response.json({ kind: 'found', preset });
            if (request.path === '/v1/machines/managed/actions/list') return Response.json({ machines });
            if (request.path === '/v1/machines/managed/actions/get') return Response.json({ items: machines.map(read => ({ managedId: read.id, read })) });
            return undefined;
        },
    });
    const serverId = homes.homes.a!.id;
    const rows = machines.flatMap(({ enrolledMachineId: id }) => id ? [createAnsweredMachineFixture({ id,
        active: awake.includes(id), activeAt: awake.includes(id) ? Date.now() : 1, metadata: { host: id, displayName: id } as never })] : []);
    getStorage().setState({ machines: Object.fromEntries(rows.map(row => [row.id, row])),
        machineListByServerId: { [serverId]: rows }, machineListStatusByServerId: { [serverId]: 'idle' } });
    const incomplete = createWorkflowTriggerIncompleteSeed({ eventSeed: {
        eventRef: { pluginId: 'happier.scm.forge.github', localId: 'automation/repository-pushed-v1' }, setupInput: {} } })!;
    const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="p" presentation="sentence" set={null}
        accountLifetime={captureActiveServerAccountScopeLifetime()} draft={{ adds: [], updates: {}, removes: [] }} onChangeDraft={vi.fn()}
        status="ready" onRetry={vi.fn()} stepsUnsaved whereSummary={null} inputs={[]}
        whereTarget={{ directory: '~', sessionPlacement: { kind: 'preset', homeId, presetId: 'preset-one' } }}
        incomplete={{ state: incomplete, onChange: vi.fn() }} />);
    const foot = async () => {
        const menu = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'p-sentence-add-trigger-menu')!;
        await act(async () => { menu.props.onOpenChange(true); });
        return () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'p-sentence-add-trigger-menu')!.props.footer as React.ReactElement<{ children?: React.ReactNode }>;
    };
    return { screen, serverId, foot };
}

it('starts the preset\'s sleeping computer from the trigger that waits for it', async () => {
    const { screen, foot } = await openOnPreset([computer('guest')]);
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('p-triggers-pending-reason-text')?.props.children)
            .toBe(t('workflows.triggers.card.pluginTriggersUnavailable', { machine: 'guest' }));
        expect(screen.findByTestId('p-triggers-pending-reason-action')?.props.accessibilityLabel).toBe(t('managedMachines.actions.start'));
    });
    const footer = await foot();
    const menuFoot = await renderScreen(footer());
    expect(menuFoot.getTextContent()).toContain(t('workflows.triggers.card.pluginTriggersUnavailable', { machine: 'guest' }));
    expect(menuFoot.findByTestId('p-triggers-add-source-action')).not.toBeNull();
    await menuFoot.unmount();
    // This Home refuses the start: the same line says so and offers it again.
    await screen.pressByTestIdAsync('p-triggers-pending-reason-action');
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('p-triggers-pending-reason-text')?.props.children).toContain(t('common.requestFailed'));
        expect(screen.findByTestId('p-triggers-pending-reason-action')?.props.accessibilityLabel).toBe(t('common.retry'));
    });
});

it('reads the plugin triggers of the preset\'s awake computer rather than of a sleeping one', async () => {
    const { screen, foot } = await openOnPreset([computer('asleep'), computer('awake', { desired: 'start',
        observation: { availability: 'present', power: 'running', storage: 'retained', observedAt: 1 } })], ['awake']);
    const footer = await foot();
    await waitForHomeGovernance(() => expect(footer()?.props.children).toBe(t('workflows.triggers.card.pluginTriggersUnavailable', { machine: 'awake' })));
    expect(screen.findByTestId('p-triggers-pending-reason-action')).toBeNull();
});

it('says that a preset without a computer has no plugin triggers yet, and makes one from the preset', async () => {
    const { screen, serverId, foot } = await openOnPreset([]);
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('p-triggers-pending-reason-text')?.props.children).toBe(t('workflows.triggers.card.pluginTriggersNeedComputer'));
        expect(screen.findByTestId('p-triggers-pending-reason-action')?.props.accessibilityLabel).toBe(t('managedMachines.creation.create'));
    });
    expect((await foot())()).toBeTruthy();
    await screen.pressByTestIdAsync('p-triggers-pending-reason-action');
    expect(push).toHaveBeenCalledWith(`/settings/machines/add/${encodeURIComponent('happier.machine.e2b/e2b')}?serverId=${encodeURIComponent(serverId)}&presetId=preset-one`);
});

it('says that the preset\'s computer is still being made instead of offering another', async () => {
    const making = computer('new', { enrolledMachineId: undefined, desired: 'start', resource: undefined, allocation: 'may-exist',
        homePower: undefined, observation: undefined });
    const { screen } = await openOnPreset([making]);
    await waitForHomeGovernance(() => expect(screen.findByTestId('p-triggers-pending-reason-text')?.props.children).toBe(describeManagedCreation(making).line));
    expect(screen.findByTestId('p-triggers-pending-reason-action')).toBeNull();
});
