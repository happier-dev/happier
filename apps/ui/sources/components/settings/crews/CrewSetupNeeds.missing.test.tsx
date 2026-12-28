import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { SetupNeedsV1Schema } from '@happier-dev/protocol/sessions/creation/setupNeedsV1';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';

import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';

import { CrewSetupNeeds } from './CrewSetupNeeds';

afterEach(standardCleanup);

const needs = SetupNeedsV1Schema.parse({
    connectedAccounts: [],
    software: [{ key: 'gh', name: 'GitHub CLI', requirement: 'optional', purpose: 'Open pull requests', skipConsequence: '',
        recipe: { pluginId: 'happier.machine.recipes', recipeId: 'gh', revision: '1' } }],
    mcpServers: ['search', 'tickets'].map(key => ({ key, name: key, requirement: 'optional', purpose: 'Find things', skipConsequence: '',
        definition: { name: key, transport: 'stdio', stdio: { command: { kind: 'literal', value: `${key}-mcp` }, args: [] }, env: {}, inputs: [] } })),
});

it('lists only what a saved Crew still misses, each with its own Set up, and none while its software installs', async () => {
    const onSetUp = vi.fn();
    const missing = {
        readiness: { connectedAccounts: {}, software: { gh: 'missing' }, mcpServers: { search: 'missing', tickets: 'ready' } } as const,
        installing: new Map(), retryAccounts: () => {}, onSetUp,
    };
    const page = await renderScreen(<CrewSetupNeeds needs={needs} scope={null} title="Needs" missing={missing} testID="crew.needs" />);

    expect(page.findByTestId('crew.needs.mcpServers.tickets')).toBeNull();
    await page.pressByTestIdAsync('crew.needs.mcpServers.search.setUp');
    expect(onSetUp).toHaveBeenCalledWith('mcpServers', 'search');
    expect(page.findByTestId('crew.needs.software.gh.setUp')).toBeTruthy();

    await page.update(<CrewSetupNeeds needs={needs} scope={null} title="Needs" missing={{ ...missing, installing: new Map([['gh', { address: { serverId: 'crew-home', operationId: 'ongoing' }, machineId: 'computer', lifetime: null }]]) }}
        testID="crew.needs" />);
    expect(page.findByTestId('crew.needs.software.gh')).toBeTruthy();
    expect(page.findByTestId('crew.needs.software.gh.setUp')).toBeNull();
});

it.each(['failed', 'cancelled', 'succeeded'] as const)('settles an accepted software install that %s', async state => {
    const serverId = 'crew-home';
    const operationId = `crew-install-${state}`;
    const snapshot = { version: 1, operationId, actionId: 'machines.setup.apply',
        scope: { accountId: 'account', machineId: 'computer' }, title: 'Install GitHub CLI',
        createdAt: 1, startedAt: 2, cancellation: 'unsupported' };
    const publish = (revision: number, phase: typeof state | 'running') => actionOperationStore.mergeSnapshots({
        serverId, snapshots: [ActionOperationSnapshotV1Schema.parse({ ...snapshot, revision, state: phase,
            ...(phase === 'running' ? {} : { settledAt: 3 }),
            ...(phase === 'failed' ? { error: { errorCode: 'install_failed', error: 'Installation failed' } } : {}) })],
    });
    const onSetUp = vi.fn();
    const scope = { serverId, accountId: 'account' };
    const missing = { readiness: { connectedAccounts: {}, software: { gh: 'missing' }, mcpServers: {} } as const,
        installing: new Map([['gh', { address: { serverId, operationId }, machineId: 'computer', lifetime: null }]]),
        retryAccounts: () => {}, onSetUp };
    const page = await renderScreen(<CrewSetupNeeds needs={needs} scope={scope} title="Needs" missing={missing} testID="crew.needs" />);
    const retry = 'crew.needs.software.gh.setUp';
    expect(page.findByTestId(retry)).toBeNull();
    await act(async () => { publish(1, 'running'); });
    expect(page.findByTestId(retry)).toBeNull();
    await act(async () => { publish(2, state); });
    if (state === 'succeeded') {
        await page.update(<CrewSetupNeeds needs={needs} scope={scope} title="Needs" testID="crew.needs"
            missing={{ ...missing, readiness: { ...missing.readiness, software: { gh: 'ready' } } }} />);
        expect(page.findByTestId('crew.needs.software.gh')).toBeNull();
    } else {
        expect(page.findByTestId(retry)).toBeTruthy();
        await page.pressByTestIdAsync(retry);
        expect(onSetUp).toHaveBeenCalledWith('software', 'gh');
    }
});

it('offers software the computer has not reported on, since only Set up can check it', async () => {
    const page = await renderScreen(<CrewSetupNeeds needs={needs} scope={null} title="Needs" testID="crew.needs" missing={{
        readiness: { connectedAccounts: {}, software: { gh: 'unknown' }, mcpServers: { search: 'unknown', tickets: 'unknown' } },
        installing: new Map(), retryAccounts: () => {}, onSetUp: () => {},
    }} />);

    expect(page.findByTestId('crew.needs.software.gh.setUp')).toBeTruthy();
    expect(page.findByTestId('crew.needs.mcpServers.search')).toBeNull();
});
