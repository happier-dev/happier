import { readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import axios from 'axios';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { CliUpdateFacts } from '@happier-dev/protocol/machines/cliUpdateFacts';
import type { MachineMaintenancePolicyV1 } from '@happier-dev/protocol/machines/maintenanceWindowV1';

import { projectMachineRebootResultV1 } from '@happier-dev/protocol/actions/specs/machine/reboot';
import { createNativeSoftwareInstallFixture } from '@/testkit/machines/nativeSoftwareInstall';
import { createManagedActivityInventory, type LiveWorkItemV1 } from './managedActivity';
import { createMachineMaintenance } from './machineMaintenance';

const policy = (grants: Partial<MachineMaintenancePolicyV1['grants']> = {}): MachineMaintenancePolicyV1 => ({
  v: 1,
  window: { v: 1, schedule: { kind: 'weekly', daysOfWeek: ['sun'], startTime: '03:00', endTime: '05:00', timeZone: 'Europe/Paris' } },
  grants: { osUpdates: 'automatic', reboot: 'automatic', happierUpdates: 'automatic', ...grants },
});
/** Sunday 27 December 2026, 03:30 in Paris. */
const IN_WINDOW = Date.UTC(2026, 11, 27, 2, 30);

/**
 * The real daemon maintenance, Machine client, live-work inventory and security-update path. Faked: the clock,
 * the package manager and administrator process, the Home's HTTP answer, the restart, the updater and the push.
 */
async function server(initial: MachineMaintenancePolicyV1, answerFields: Record<string, unknown> = {}) {
  const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt' });
  const rebootFlag = join(dirname(fixture.statePath), 'reboot-required');
  await writeFile(join(dirname(fixture.statePath), 'bin', 'test'),
    `#!${process.execPath}\nimport { existsSync } from 'node:fs';\nprocess.exitCode = existsSync(${JSON.stringify(rebootFlag)}) ? 0 : 1;\n`, { mode: 0o755 });
  const post = vi.spyOn(axios, 'post').mockImplementation(async url => {
    if (!String(url).endsWith('/v1/machines/maintenance/get')) throw new Error(`Unexpected Home request ${String(url)}`);
    return { status: 200, data: { ...answerFields, ok: true, machineId: fixture.machine.id, policy: initial } };
  });
  onTestFinished(() => { post.mockRestore(); });
  let now = IN_WINDOW;
  let working: readonly LiveWorkItemV1[] = [];
  let bootedAt = IN_WINDOW - 86_400_000;
  const inventory = createManagedActivityInventory({ producers: [{
    read: () => ({ items: working, coverage: 'complete' }), subscribe: () => () => {} }] });
  onTestFinished(() => { inventory.dispose(); });
  const done: string[] = [];
  const told: Array<Readonly<{ what: string; reason: string }>> = [];
  let facts: CliUpdateFacts = { currentVersion: '0.3.0', latestVersion: '0.3.1', channel: 'stable', installSource: 'managed',
    updateCommand: 'happier self update', canUpdateRemotely: true, lastUpdate: null };
  const target = { serverId: 'home', machineId: fixture.machine.id, installationId: fixture.installation.installationId, custodianAccountId: 'alice' };
  let startedMeanwhile = false;
  const start = () => createMachineMaintenance({
    getMachine: () => fixture.client, target: () => target, homeId: () => 'srv_home', installation: fixture.installation,
    inventory, bootedAt: () => bootedAt, now: () => now, signal: new AbortController().signal,
    reboot: async ({ input, context }) => {
      expect(input).toEqual({ serverId: 'srv_home', machineId: target.machineId, expectedInstallationId: target.installationId });
      expect(context.machineAdmission).toMatchObject({ actorAccountId: 'alice', custodianAccountId: 'alice', role: 'manage' });
      if (startedMeanwhile) return projectMachineRebootResultV1({ kind: 'blocked', reasons: ['session'] });
      done.push('restart');
      return { kind: 'accepted', operation: { operationId: 'restart' }, bootedAt };
    },
    happier: { readFacts: () => facts, refreshFacts: () => { done.push('check Happier'); },
      startUpdate: async () => { done.push('update Happier'); return { kind: 'started' }; } },
    notifyUpdateFailed: async failure => { told.push(failure); },
  });
  return {
    fixture, done, told, start, post,
    at: (value: number) => { now = value; },
    work: (items: readonly LiveWorkItemV1[]) => { working = items; },
    startWorkBeforeRestart: (value: boolean) => { startedMeanwhile = value; },
    booted: (value: number) => { bootedAt = value; },
    happier: (value: Partial<CliUpdateFacts>) => { facts = { ...facts, ...value }; },
    needsRestart: async (needed: boolean) => needed ? writeFile(rebootFlag, '') : rm(rebootFlag, { force: true }),
    installed: async () => (await fixture.readInstalled()).version,
  };
}

describe.runIf(process.platform === 'linux')('automatic maintenance of a Machine inside its window', () => {
  it('installs security updates, restarts when needed and updates Happier, once per window and never while work runs', async () => {
    const machine = await server(policy());
    await machine.needsRestart(true);
    const daemon = machine.start();

    machine.at(IN_WINDOW - 3_600_000);
    await daemon.tick();
    machine.at(IN_WINDOW);
    machine.work([{ category: 'session', state: 'active', ownerRef: 'session-1' }]);
    await daemon.tick();
    expect(await machine.installed()).toBeNull();
    expect(machine.done).toEqual([]);

    machine.work([]);
    await daemon.tick();
    expect(await machine.installed()).toBe('1.0');
    expect(machine.done).toEqual(['restart']);

    // The restarted server's new daemon: this window's restart is behind it even though the system still asks for one.
    machine.booted(IN_WINDOW + 60_000);
    machine.at(IN_WINDOW + 120_000);
    const restarted = machine.start();
    await restarted.tick();
    expect(machine.done).toEqual(['restart', 'update Happier']);
    await restarted.tick();
    expect(machine.done).toEqual(['restart', 'update Happier']);
    expect(machine.told).toEqual([]);
    // One read of the choices serves every tick until the Machine's row changes.
    expect(machine.post).toHaveBeenCalledTimes(1);
  });

  it('uses the maintenance policy from a Home that adds answer and policy fields', async () => {
    const currentPolicy = policy({ osUpdates: 'ask', reboot: 'off' });
    const futurePolicy = { ...currentPolicy, futurePolicyField: true };
    const machine = await server(futurePolicy, { futureAnswerField: true });

    await machine.start().tick();

    expect(machine.done).toEqual(['update Happier']);
  });

  it.each([
    { grants: { ...policy().grants, futureGrant: 'off' }, code: 'unrecognized_keys', path: ['policy', 'grants'] },
    { grants: { ...policy().grants, reboot: 'supervised' }, code: 'invalid_value', path: ['policy', 'grants', 'reboot'] },
  ])('refuses an unreadable maintenance grant before taking action ($code)', async ({ grants, code, path }) => {
    const machine = await server(policy());
    machine.post.mockResolvedValue({
      status: 200,
      data: { ok: true, machineId: machine.fixture.machine.id, policy: { ...policy(), grants }, futureAnswerField: true },
    });

    await expect(machine.start().tick()).rejects.toMatchObject({
      issues: [expect.objectContaining({ code, path })],
    });
    expect(machine.done).toEqual([]);
  });

  it('restarts at a later tick when work starts just before the restart', async () => {
    const machine = await server(policy({ osUpdates: 'ask', happierUpdates: 'ask' }));
    await machine.needsRestart(true);
    const daemon = machine.start();
    machine.startWorkBeforeRestart(true);
    await daemon.tick();
    expect(machine.done).toEqual([]);
    machine.startWorkBeforeRestart(false);
    await daemon.tick();
    expect(machine.done).toEqual(['restart']);
  });

  it('retries an unreadable reboot check without acting on a previous positive hint', async () => {
    const machine = await server(policy({ osUpdates: 'ask', happierUpdates: 'ask' }));
    await machine.needsRestart(true);
    expect(await machine.fixture.client.refreshMachineSetupUpdates()).toMatchObject({ rebootNeeded: true });
    const apt = join(dirname(machine.fixture.statePath), 'bin', 'apt-get');
    const original = await readFile(apt);
    await writeFile(apt, `#!${process.execPath}\nprocess.exitCode = 1;\n`);
    const daemon = machine.start();
    await daemon.tick();
    expect(machine.done).toEqual([]);
    expect(machine.fixture.client.getMachineSetupObservationSnapshot()?.updates)
      .toMatchObject({ status: 'unavailable', rebootNeeded: true });
    await writeFile(apt, original);
    await daemon.tick();
    await daemon.tick();
    expect(machine.done).toEqual(['restart']);
  });

  it('does only what is set to Automatically', async () => {
    const machine = await server(policy({ osUpdates: 'ask', reboot: 'off', happierUpdates: 'ask' }));
    await machine.needsRestart(true);
    await machine.start().tick();
    expect(await machine.installed()).toBeNull();
    expect(machine.done).toEqual([]);
    expect(machine.told).toEqual([]);
  });

  it('tells the person once when an update fails, and leaves the restart for when no update asks for one', async () => {
    const machine = await server(policy());
    await machine.fixture.setInstallerFailure(true);
    const failedAt = IN_WINDOW + 60_000;
    machine.happier({ lastUpdate: { targetVersion: '0.3.1', outcome: 'rolledBack', at: failedAt, message: 'The new version did not start.' } });
    machine.at(IN_WINDOW + 120_000);
    const daemon = machine.start();
    await daemon.tick();
    await daemon.tick();
    expect(await machine.installed()).toBeNull();
    expect(machine.told).toEqual([
      { what: 'security', reason: expect.any(String) },
      { what: 'happier', reason: 'The new version did not start.' },
    ]);
    expect(machine.done).toEqual([]);
  });

  it.each(['failed', 'rolledBack'] as const)('tells the person once when the update it started has %s after the window closed', async (outcome) => {
    const machine = await server(policy({ osUpdates: 'off', reboot: 'off' }));
    const closesAt = Date.UTC(2026, 11, 27, 4);
    const daemon = machine.start();
    machine.at(closesAt - 60_000);
    await daemon.tick();
    expect(machine.done).toEqual(['update Happier']);

    machine.happier({ lastUpdate: { targetVersion: '0.3.1', outcome, at: closesAt + 1, message: null } });
    machine.at(closesAt + 2);
    await daemon.tick();
    await daemon.tick();
    expect(machine.told).toEqual([{ what: 'happier', reason: outcome }]);

    // A person's own update later that day is theirs to see.
    machine.happier({ lastUpdate: { targetVersion: '0.3.1', outcome, at: closesAt + 3_600_000, message: null } });
    machine.at(closesAt + 3_600_001);
    await daemon.tick();
    expect(machine.told).toHaveLength(1);
    expect(machine.done).toEqual(['update Happier']);
  });
});
