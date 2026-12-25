import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { EVENT_WATCHERS_SPECIMEN_MODEL } from '@/components/dev/automations/EventWatchersSpecimen';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getPluginExecutionOriginCandidateOrigin } from '@/sync/domains/machines/administration/pluginExecutionOrigin';
import { t } from '@/text';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';

import { PluginEventAutomationComposerContent } from './PluginEventAutomationComposerContent';
import type { PluginEventAutomationComposerModel } from './usePluginEventAutomationComposer';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const homeId = 'srv_sleeping_watcher';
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

const watcher = getPluginExecutionOriginCandidateOrigin(EVENT_WATCHERS_SPECIMEN_MODEL.watcherCandidates[0]!);

async function openEditor(model: Partial<PluginEventAutomationComposerModel>, options: Readonly<{ cloud: boolean; wakes?: boolean }>) {
    const machines = options.cloud ? [ManagedMachineV1Schema.parse({
        id: 'managed-cloud', homeId, custodianAccountId: 'owner', enrolledMachineId: 'studio-mac',
        launch: { provider, schemaVersion: 1, name: 'Cloud', choices: {} }, homePower: true,
        resource: { contributionRef: provider, schemaVersion: 1, value: { id: 'cloud' } },
        allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 2,
        retention: { kind: 'unused', afterMs: 60_000, effect: 'stop' }, wakeOnAcceptedMessage: options.wakes ?? true,
        observation: { availability: 'present', power: 'running', storage: 'retained', observedAt: 1 } })] : [];
    let listed = 0;
    homes = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl: 'https://sleeping-watcher.test', serverIdentityId: homeId, accountId: 'owner' }],
        route: request => {
            if (request.path !== '/v1/machines/managed/actions/list') return undefined;
            listed += 1;
            return Response.json({ machines });
        },
    });
    const screen = await renderScreen(<PluginEventAutomationComposerContent model={{ ...EVENT_WATCHERS_SPECIMEN_MODEL,
        catalogServerId: homes.homes.a!.id, catalogMachineId: 'studio-mac', selectedWatcherOrigin: watcher, ...model }} />);
    return { screen, listed: () => listed };
}
const NOTE = 'automation-event-only-while-on';

it('says where checking is chosen that a cloud computer checks only while it is on, and that a webhook wakes it', async () => {
    const { screen } = await openEditor({ availableObservationTransports: ['checkpointedPull', 'durablePush'] }, { cloud: true });
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId(NOTE)?.props.children).toBe(t('settingsPlugins.eventAutomationComposer.onlyWhileOnWebhookWakes'));
    });
});

it.each([
    ['the event has no webhook', { availableObservationTransports: ['checkpointedPull'] }, true],
    ['nothing may wake this computer', { availableObservationTransports: ['checkpointedPull', 'durablePush'] }, false],
] as const)('promises no waking when %s', async (_when, model, wakes) => {
    const { screen } = await openEditor(model, { cloud: true, wakes });
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId(NOTE)?.props.children).toBe(t('settingsPlugins.eventAutomationComposer.onlyWhileOn'));
    });
});

it('is quiet for a webhook and for a person\'s own computer', async () => {
    const webhook = await openEditor({ availableObservationTransports: ['checkpointedPull', 'durablePush'], observationTransport: 'durablePush' }, { cloud: true });
    expect(webhook.screen.findByTestId(NOTE)).toBeNull();
    await standardCleanup();
    await homes?.dispose();
    const own = await openEditor({}, { cloud: false });
    await waitForHomeGovernance(() => { expect(own.listed()).toBeGreaterThan(0); });
    expect(own.screen.findByTestId(NOTE)).toBeNull();
});
