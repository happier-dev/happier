import { publishMachineActivity } from '@/sync/domains/machines/machineActivity';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({ translate: (key: string) => `t:${key}` });
});

import {
  clearMachineRequestReachabilityForTest,
  recordMachineRequestFailed,
  recordMachineRequestSucceeded,
} from '@/sync/domains/machines/reachability/machineReachability';
import { describeMachinePresenceLine, describeMachineRuntimePresence, projectMachineManagedPresence } from './machinePresenceLine';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';

function answered<Machine extends { active: boolean; activeAt: number }>(machine: Machine): Machine {
  publishMachineActivity(machine, { active: machine.active, activeAt: machine.activeAt }, []);
  return machine;
}

afterEach(() => clearMachineRequestReachabilityForTest());

describe('describeMachinePresenceLine', () => {
  it('keeps all 24 cold rows unknown and promotes only the answered row', () => {
    const scope = { serverId: 'cold-home', accountId: 'cold-account' };
    const machines = Array.from({ length: 24 }, (_, index) => ({
      id: `cold-${index}`, active: true, activeAt: 100, presenceProtocolVersion: 1 as const,
    }));
    const statuses = () => machines.map(machine => describeMachinePresenceLine(machine, 100, null, scope).status);
    expect(statuses()).toEqual(Array(24).fill('unknown'));
    publishMachineActivity(machines[0]!, { active: true, activeAt: 101 }, []);
    expect(statuses()).toEqual(['online', ...Array(23).fill('unknown')]);
  });

  it.each(['asleep', 'starting'] as const)('presents native state %s independently of wake eligibility and custody', state => {
    const machine = answered({ id: 'shared-guest', active: false, activeAt: 0,
      managedInputRuntime: { nativeReady: false, wakeState: null, state } });
    const scope = { serverId: 'home', accountId: 'member' };
    expect(describeMachinePresenceLine(machine, undefined, null, scope)).toMatchObject({
      online: false, status: 'offline', label: state === 'asleep' ? 't:managedPower.asleep' : 't:managedWake.starting',
    });
    expect(describeMachinePresenceLine(answered({ ...machine, active: true, activeAt: Date.now(), managedInputRuntime: { nativeReady: true, wakeState: null, state: null } }), undefined, null, scope))
      .toMatchObject({ online: true, status: 'online', label: 't:settingsOverview.machineOnline' });
  });
  it('keeps negotiated live presence online after several beats without a per-beat push', () => {
    const at = Date.now();
    const machine = answered({ id: 'live', active: true, activeAt: at,
      presenceProtocolVersion: 1 as const });
    expect(describeMachinePresenceLine(machine, at + 180_000, null,
      { serverId: 'home', accountId: 'presence-account' }).online).toBe(true);
  });
  const scope = { serverId: 'home', accountId: 'presence-account' };
  it('presents native Running with a stale desired Start as Offline until the guest is reachable', () => {
    const managed = ManagedMachineV1Schema.parse({ id: 'native', homeId: scope.serverId, custodianAccountId: scope.accountId,
      enrolledMachineId: 'guest', launch: { provider: { pluginId: 'custom.native', localId: 'vm' }, schemaVersion: 1,
        name: 'Build box', choices: {} }, allocation: 'bound', creationState: 'active',
      resource: { contributionRef: { pluginId: 'custom.native', localId: 'vm' }, schemaVersion: 1, value: {} },
      desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
      observation: { observedAt: 1, availability: 'present', power: 'running', storage: 'retained' } });
    const machine = answered({ id: 'guest', active: false, activeAt: Date.now(), presenceProtocolVersion: 1 as const });
    const presentation = projectMachineManagedPresence(machine, managed);
    expect(describeMachinePresenceLine(machine, undefined, presentation, scope))
      .toMatchObject({ online: false, status: 'offline', label: 't:settingsOverview.machineOffline' });
    expect(describeMachinePresenceLine(answered({ ...machine, active: true }), undefined, presentation, scope))
      .toMatchObject({ online: true, status: 'online', label: 't:settingsOverview.machineOnline' });
  });
  it.each([
    ['its first start', { homeCreation: { pending: true } }, -200_000, 'starting'],
    ['a start after which Happier has not answered yet', {}, -20_000, 'starting'],
    ['a start it did not answer for as long as any computer may stay silent', {}, -200_000, 'offline'],
    ['a first start that failed', { homeCreation: { errorCode: 'guest_enrollment_timeout' } }, -20_000, 'offline'],
    ['a refused start', { startRefusal: 'provider_unavailable' }, -20_000, null],
    ['a computer that answered since it started', {}, -2_000_000, 'offline'],
    ['a computer the Home does not run', { homePower: undefined }, -20_000, 'offline'],
  ] as const)('says of a computer the Home runs that is on and silent, after %s', (_name, facts, startedAgo, says) => {
    const at = Date.now();
    const managed = ManagedMachineV1Schema.parse({ id: 'native', homeId: scope.serverId, custodianAccountId: scope.accountId,
      enrolledMachineId: 'guest', preset: { id: 'preset', revision: 1, contentEncryptionMode: 'plain' },
      allocation: 'bound', creationState: 'active', homePower: true,
      desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
      observation: { observedAt: at + startedAgo, availability: 'present', power: 'running', storage: 'retained' }, ...facts });
    const machine = answered({ id: 'guest', active: false, activeAt: at - 1_000_000, presenceProtocolVersion: 1 as const });
    const line = describeMachineRuntimePresence(machine, undefined, projectMachineManagedPresence(machine, managed), scope);
    expect(line.online).toBe(false);
    if (says === null) expect(line.nativeState).not.toBe('starting');
    else expect(line).toMatchObject(says === 'starting' ? { label: 't:managedWake.starting', nextAction: null, lastSeenAt: null }
      : { label: 't:settingsOverview.machineOffline', nextAction: 'retry' });
    // Once it answers, it is online like any other.
    const awake = answered({ ...machine, active: true, activeAt: at });
    if (says !== null) expect(describeMachineRuntimePresence(awake, undefined, projectMachineManagedPresence(awake, managed), scope))
      .toMatchObject({ online: true, label: 't:settingsOverview.machineOnline' });
  });
  const now = Date.now();
  const fresh = answered({ id: 'machine', active: true, activeAt: now - 1_000 });
  const stale = answered({
    id: 'machine',
    active: true,
    activeAt: now - 60 * 60 * 1_000,
  });

  it('never reads "Unknown": a live record without its Account scope is quiet, an offline record says Offline', () => {
    // Before the Account scope is known a live record cannot be admitted, so it reads quiet in place.
    expect(describeMachinePresenceLine(fresh, now, null, null)).toMatchObject({ online: false, status: 'unknown', label: '' });
    expect(describeMachinePresenceLine(stale, now, null, null)).toMatchObject({ online: false, status: 'offline', label: 't:settingsOverview.machineOffline' });
    // A socket withdrawal keeps the last-known verdicts.
    expect(describeMachinePresenceLine(fresh, now, null, scope)).toMatchObject({ online: true, status: 'online' });
    expect(describeMachinePresenceLine(stale, now, null, scope)).toMatchObject({ online: false, status: 'offline' });
  });

  it('says a machine with a fresh heartbeat that this Home could not reach is unreachable from here, not offline', () => {
    // The daemon is alive (fresh heartbeat), but this Home's last request to it failed after that.
    recordMachineRequestFailed({
      serverId: 'home',
      accountId: scope.accountId,
      machineId: 'machine',
      observedAtMs: now,
    });
    const line = describeMachinePresenceLine(fresh, now, null, scope);
    expect(line.online).toBe(false);
    expect(line.label).toBe('t:settingsOverview.machineUnreachableFromHome');
  });

  it('keeps "Offline · last seen" for a stale heartbeat, failed request or not', () => {
    expect(describeMachinePresenceLine(stale, now, null, scope).label).toBe(
      't:settingsOverview.machineOffline',
    );
    recordMachineRequestFailed({
      serverId: 'home',
      accountId: scope.accountId,
      machineId: 'machine',
      observedAtMs: now,
    });
    expect(describeMachinePresenceLine(stale, now, null, scope).label).toBe(
      't:settingsOverview.machineOffline',
    );
  });

  it('reads Online for a fresh heartbeat this Home can reach', () => {
    // Round 18: a 20,286 ms-old heartbeat and a scoped reply 2,101 ms ago.
    recordMachineRequestSucceeded({ ...scope, machineId: fresh.id, observedAtMs: now - 2_101 });
    const line = describeMachinePresenceLine({ ...fresh, activeAt: now - 20_286 }, now, null, scope);
    expect(line.online).toBe(true);
    expect(line.label).toBe('t:settingsOverview.machineOnline');
  });
});
