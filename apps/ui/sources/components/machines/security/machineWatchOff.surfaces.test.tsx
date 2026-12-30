import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { resolveManagedMachineEnrollmentRolesV1 } from '@happier-dev/protocol/machines/roles/machineRolesV1';
import { FOLDER_FILE_ARRIVED_EVENT_REF_V1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import {
  createProviderSettingsAccountHarness,
  createProviderSettingsHarness,
  installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { EVENT_WATCHERS_SPECIMEN_MODEL } from '@/components/dev/automations/EventWatchersSpecimen';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);

// The real sync owner and role editor under the canonical Account and machine boundaries.
const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
const { ServiceCheckDetail } = await import('@/components/projects/deployments/ServiceCheckDetail');
const { SetupOriginRow } = await import('@/components/automations/editor/presentPluginEventAutomationSetupSurface');
const { PluginEventAutomationComposerContent } = await import('@/components/automations/editor/PluginEventAutomationComposerContent');
const { TriggerPluginEventRows } = await import('@/components/workflows/triggers/TriggerPluginEventRows');
const { readTriggerWhen } = await import('@/components/workflows/triggers/sessionTriggerForm');
const { getPluginExecutionOriginCandidateOrigin } = await import('@/sync/domains/machines/administration/pluginExecutionOrigin');

afterEach(async () => { standardCleanup(); await account.reset(); rpc.reset(); });

const SANDBOX = resolveManagedMachineEnrollmentRolesV1({ kind: 'guestProcess' } as never)!;
const DEPLOY_TARGET = resolveManagedMachineEnrollmentRolesV1({ kind: 'dedicatedDaemonUser', role: 'deployTarget' } as never)!;
const MACHINE = 'studio-mac';
const CHECKS = 'sandbox doesn’t run checks while its Deployments role is off.';
const EVENTS = 'sandbox doesn’t watch for this while its Deployments role is off.';

async function restore(rolesV1: Readonly<{ active: readonly string[] }> | undefined, options: Readonly<{ manages?: boolean }> = {}) {
  const base = createMachineFixture({ id: MACHINE, active: true, activeAt: Date.now(), presenceProtocolVersion: 1, storageMode: 'plain',
    ...(options.manages === false ? { access: { custodian: { accountId: 'owner', displayName: 'Ada' }, role: 'use', resourceMode: 'plain', accessState: 'ready' } } : {}) } as never);
  const machine = { ...base, metadata: { ...base.metadata!, displayName: 'sandbox', ...(rolesV1 ? { rolesV1 } : {}) } } as typeof base;
  return await account.restore({ currentAccount: true, serverIdentityId: 'srv_watch_off', machines: [machine] });
}
const check = (scope: object) => ({ kind: 'configuredCheck', key: 'check', scope, automationId: 'automation-1', triggerId: 'trigger-1',
  native: { name: 'Availability', templateVersion: 1, enabled: true, triggers: [] },
  definitionFacts: { kind: 'available', observerMachineId: MACHINE, checks: [{ checkId: 'c1', name: 'HTTP', targetLabel: 'app', periodMs: 60_000, domainId: null }] },
  lastResults: { kind: 'neverObserved' } }) as never;

it('says on the Check page that its machine doesn’t run checks and turns the role on there', async () => {
  const scope = await restore(SANDBOX);
  const requests: unknown[] = [];
  rpc.intercept(RPC_METHODS.MACHINES_ROLES_SET, async payload => { requests.push(payload); return { status: 'unavailable' }; });
  const screen = await renderScreen(<ServiceCheckDetail row={check(scope)} />);
  expect(screen.getTextContent()).toContain(CHECKS);
  await screen.pressByTestIdAsync('services.check.roleOff.turnOn');
  await vi.waitFor(() => expect(requests).toEqual([expect.objectContaining({ machineId: MACHINE, payload: expect.objectContaining({ policy: { active: ['sessions', 'deployments'] } }) })]));
  await act(async () => {});
});

it('tells a person who may not change roles who can, without a button', async () => {
  const screen = await renderScreen(<ServiceCheckDetail row={check(await restore(SANDBOX, { manages: false }))} />);
  expect(screen.getTextContent()).toContain(CHECKS);
  expect(screen.getTextContent()).toContain('Only the owner or an administrator can change roles.');
  expect(screen.findByTestId('services.check.roleOff.turnOn')).toBeNull();
});

it.each([['a deploy target', DEPLOY_TARGET], ['a machine without saved roles', undefined]] as const)('says nothing on the Check page for %s', async (_name, roles) => {
  const screen = await renderScreen(<ServiceCheckDetail row={check(await restore(roles))} />);
  expect(screen.findByTestId('services.check.roleOff')).toBeNull();
});

it('says it where a check chooses its machine', async () => {
  const { serverId } = await restore(SANDBOX);
  const screen = await renderScreen(<SetupOriginRow label="Check from" machineId={MACHINE} serverId={serverId} chooseWatcher={() => false} />);
  expect(screen.getTextContent()).toContain(CHECKS);
});

const event = (localId: string) => ({ pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId });
const savedTrigger = (eventRef: Readonly<{ pluginId: string; localId: string }>, kind = 'checkpointedPull') => ({ id: 'trigger-1', kind: 'pluginEvent', revision: 1,
  enabled: true, eventRef, sourceStatus: null, observation: kind === 'durablePush' ? { kind } : { kind, watcher: { machineId: MACHINE } } }) as never;

it.each([
  ['a file arriving in a folder', savedTrigger(FOLDER_FILE_ARRIVED_EVENT_REF_V1), true],
  ['a failed check', savedTrigger(HEALTH_CHECK_EVENT_REFS_V1.failed), true],
  ['a machine going offline, which its connection tells', savedTrigger(event('machine-offline')), false],
  ['a webhook delivery', savedTrigger(HEALTH_CHECK_EVENT_REFS_V1.failed, 'durablePush'), false],
  ['another plugin’s event', savedTrigger({ pluginId: 'happier.github', localId: 'pull-request' }), false],
] as const)('says it on a saved trigger only when that machine has to watch: %s', async (_name, trigger, said) => {
  const { serverId } = await restore(SANDBOX);
  const when = readTriggerWhen(trigger) as Extract<ReturnType<typeof readTriggerWhen>, { kind: 'pluginEvent' }>;
  const screen = await renderScreen(<TriggerPluginEventRows testID="trigger" when={when} onChange={() => {}} machineId={null} serverId={serverId}
    eventEdit={{ automationId: 'automation-1', triggerId: 'trigger-1' }} />);
  expect(screen.getTextContent().includes(EVENTS)).toBe(said);
});

it('says it in the trigger editor for the machine chosen to watch', async () => {
  const { serverId } = await restore(SANDBOX);
  const { selectedEvent } = EVENT_WATCHERS_SPECIMEN_MODEL;
  const watcher = getPluginExecutionOriginCandidateOrigin(EVENT_WATCHERS_SPECIMEN_MODEL.watcherCandidates[0]!);
  const editor = (identity: Readonly<{ pluginId: string; localId: string }>) => (
    <PluginEventAutomationComposerContent model={{ ...EVENT_WATCHERS_SPECIMEN_MODEL, catalogServerId: serverId, catalogMachineId: MACHINE,
      selectedWatcherOrigin: watcher, selectedEvent: { ...selectedEvent!, event: { ...selectedEvent!.event, identity } } }} />
  );
  const screen = await renderScreen(editor(FOLDER_FILE_ARRIVED_EVENT_REF_V1));
  expect(screen.getTextContent()).toContain(EVENTS);
  await screen.update(editor({ pluginId: 'happier.github', localId: 'pull-request' }));
  expect(screen.getTextContent()).not.toContain(EVENTS);
});
