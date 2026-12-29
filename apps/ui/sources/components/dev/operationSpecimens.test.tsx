import * as React from 'react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import 'fake-indexeddb/auto';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { ModalProvider } from '@/modal';
import { t } from '@/text';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { storage } from '@/sync/domains/state/storage';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const requests = installSessionActionRpcBoundary(() => ({}));
const { IsolationRecoverySpecimen } = await import('./inbox/IsolationRecoverySpecimen');
const { MachineSetupRunSpecimen } = await import('./machines/MachineSetupRunSpecimen');
const { ProjectsSetupProgressSpecimen } = await import('./projects/ProjectsSetupProgressSpecimen');

beforeEach(async () => {
    await homes.reset();
    const serverId = await homes.addHome({
        name: 'Development Home',
        serverUrl: 'https://development-home.test',
        accountId: 'member',
        currentAccount: true,
    });
    const machine = createMachineFixture({ id: 'devbox', active: false });
    storage.setState({
        profileScope: { serverId, accountId: 'member' },
        machines: { [machine.id]: machine },
        machineListByServerId: { [serverId]: [machine] },
    });
    requests.length = 0;
});

afterEach(async () => {
    standardCleanup();
    actionOperationStore.reset();
    const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
    await serverScopedRpcSocketPool.stopAll();
});

it('approves the isolation example locally and switches from a held review to recovery', async () => {
    const activity = actionOperationStore.getSnapshot();
    const screen = await renderScreen(<ModalProvider><IsolationRecoverySpecimen state="held" /></ModalProvider>);
    expect(actionOperationStore.getSnapshot()).toBe(activity);
    await screen.pressByTestIdAsync('action-operation-isolation-approve');
    expect(screen.findByTestId('action-operation-isolation-approve')).toBeNull();
    expect(screen.findByTestId('action-operation-isolation-notice')).toBeTruthy();

    await screen.update(<ModalProvider><IsolationRecoverySpecimen state="needs" /></ModalProvider>);
    expect(screen.findByTestId('action-operation-isolation-retry')).toBeTruthy();
    await screen.pressByTestIdAsync('action-operation-isolation-retry');
    expect(screen.findByTestId('action-operation-isolation-retry')).toBeNull();
    expect(actionOperationStore.getSnapshot()).toBe(activity);
    expect(requests).toEqual([]);
    await screen.update(<ModalProvider />);
    expect(screen.findByTestId('action-operation-isolation-retry')).toBeNull();
    expect(actionOperationStore.getSnapshot()).toBe(activity);
    await screen.unmount();
});

it('keeps stopped Setup receipts local and replaces a finished example with a running one', async () => {
    const activity = actionOperationStore.getSnapshot();
    const screen = await renderScreen(<MachineSetupRunSpecimen state="stopped" />);
    expect(actionOperationStore.getSnapshot()).toBe(activity);
    expect(screen.findByTestId('machine-setup-stopped')).toBeTruthy();
    await screen.update(<MachineSetupRunSpecimen state="done" />);
    expect(screen.getTextContent()).toContain('Acme dev box');
    await screen.update(<MachineSetupRunSpecimen state="running" />);
    expect(screen.findByTestId('machine-setup-progress')).toBeTruthy();
    expect(screen.getTextContent()).toContain(t('machinePresets.setup.tab.stepOf', { current: 2, total: 3, machine: 'devbox' }));
    expect(actionOperationStore.getSnapshot()).toBe(activity);
});

it('shows project setup progress without publishing a Project Open receipt', async () => {
    const activity = actionOperationStore.getSnapshot();
    const screen = await renderScreen(<ProjectsSetupProgressSpecimen />);
    expect(actionOperationStore.getSnapshot()).toBe(activity);
    expect(screen.findByTestId('projects-setup-progress-specimen-acme-web-setup')).toBeTruthy();
    await screen.unmount();
    expect(actionOperationStore.getSnapshot()).toBe(activity);
});
