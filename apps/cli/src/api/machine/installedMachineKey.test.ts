import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { Machine } from '@/api/types';
import { createInstalledMachineKeyAdmission, recordInstalledMachineKey } from './installedMachineKey';

const machineWith = (byte: number, metadataVersion = 1): Machine => ({ id: 'machine', encryptionMode: 'e2ee', encryptionVariant: 'dataKey',
  encryptionKey: new Uint8Array(32).fill(byte), metadata: { host: 'host', platform: 'linux', happyCliVersion: '0.3', homeDir: '/home/owner',
    happyHomeDir: '/home/owner/.happier' }, metadataVersion, daemonState: null, daemonStateVersion: 1 } as Machine);

async function computer() {
  const activeServerDir = await mkdtemp(join(tmpdir(), 'installed-machine-key-'));
  onTestFinished(() => rm(activeServerDir, { recursive: true, force: true }));
  const replaceKey = vi.fn(async (propose?: (key: Uint8Array) => Promise<void>) => {
    await propose?.(new Uint8Array(32).fill(9));
    return machineWith(9, 5);
  });
  /** Each call is one daemon start on this computer. */
  const start = (accountId = 'owner') => {
    const options = { activeServerDir, accountId, machineId: 'machine', replaceKey,
      isOwnAccountKey: (row: Exclude<Machine, { encryptionMode: 'plain' }>) => accountId === 'owner' && row.encryptionKey.every(byte => byte === 1) };
    return createInstalledMachineKeyAdmission(options);
  };
  return { activeServerDir, replaceKey, start };
}

it('records the key in use once and keeps it across a restart', async () => {
  const c = await computer();
  await c.start().admit(machineWith(1));
  await c.start().admit(machineWith(1, 7));
  expect(c.replaceKey).not.toHaveBeenCalled();
  expect(await c.start().admit(machineWith(2))).toEqual(machineWith(9, 5));
});

it('replaces the key once when a restored folder records an older one, then keeps the new one', async () => {
  const c = await computer();
  await recordInstalledMachineKey({ activeServerDir: c.activeServerDir, accountId: 'owner', machineId: 'machine', key: new Uint8Array(32).fill(1) });
  expect(await c.start().admit(machineWith(2))).toEqual(machineWith(9, 5));
  expect(await c.start().admit(machineWith(9, 6))).toEqual(machineWith(9, 6));
  expect(c.replaceKey).toHaveBeenCalledTimes(1);
});

it('answers a row read before the replacement with the replaced Machine', async () => {
  const c = await computer();
  await c.start().admit(machineWith(1));
  const running = c.start();
  const [first, second] = await Promise.all([running.admit(machineWith(2)), running.admit(machineWith(2))]);
  expect([first, second]).toEqual([machineWith(9, 5), machineWith(9, 5)]);
  await expect(running.admit(machineWith(3, 6))).rejects.toMatchObject({ code: 'machine_key_unconfirmed' });
  expect(c.replaceKey).toHaveBeenCalledTimes(1);
});

it('tries again after an unreachable Home, and keeps each Account\'s key apart', async () => {
  const c = await computer();
  const running = c.start();
  await running.admit(machineWith(1));
  c.replaceKey.mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'ECONNREFUSED' }));
  await expect(running.admit(machineWith(2))).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  expect(await running.admit(machineWith(2))).toEqual(machineWith(9, 5));
  expect(await c.start('another-account').admit(machineWith(4))).toEqual(machineWith(9, 5));
});

it('reconstructs an unreadable record from the locally held 0.2 Account key', async () => {
  const c = await computer();
  await writeFile(join(c.activeServerDir, 'installed-machine-keys.json'), '{');
  expect(await c.start().admit(machineWith(1))).toEqual(machineWith(1));
  expect(c.replaceKey).not.toHaveBeenCalled();
});

it.each(['missing', 'unreadable'] as const)('uses only its own replacement when the local key record is %s', async state => {
  const c = await computer();
  if (state === 'unreadable') await writeFile(join(c.activeServerDir, 'installed-machine-keys.json'), '{');
  expect(await c.start().admit(machineWith(2))).toEqual(machineWith(9, 5));
  expect(await c.start().admit(machineWith(9, 6))).toEqual(machineWith(9, 6));
  expect(c.replaceKey).toHaveBeenCalledTimes(1);
});

it('does not make a second key when a restart observes a locally proposed key whose response was lost', async () => {
  const c = await computer();
  await c.start().admit(machineWith(1));
  c.replaceKey.mockImplementationOnce(async propose => {
    await propose?.(new Uint8Array(32).fill(9));
    throw new Error('transition outcome unknown');
  });
  await expect(c.start().admit(machineWith(2))).rejects.toMatchObject({ code: 'machine_key_unconfirmed' });
  expect(await c.start().admit(machineWith(9, 7))).toEqual(machineWith(9, 7));
  expect(await c.start().admit(machineWith(9, 8))).toEqual(machineWith(9, 8));
  expect(c.replaceKey).toHaveBeenCalledTimes(1);
});
