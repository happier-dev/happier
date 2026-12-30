import { expect, it } from 'vitest';

import { recordRequesterMachineAccountNames, wasToldOfRequesterMachineUse } from './requesterMachineNotice.js';

it('keeps the existing sign-in notice and tells each additional account name once', async () => {
  let row: { value: unknown; version: number } = { value: true, version: 3 };
  const save: Parameters<typeof recordRequesterMachineAccountNames>[0] = async (value, version) => {
    if (version !== row.version) return { success: false, ...row };
    row = { value, version: version + 1 };
    return { success: true };
  };
  await expect(recordRequesterMachineAccountNames(save, row, ['Guest Claude'])).resolves.toEqual(['Guest Claude']);
  await expect(recordRequesterMachineAccountNames(save, row, ['Guest Claude'])).resolves.toEqual([]);
  await expect(recordRequesterMachineAccountNames(save, row, ['Guest Claude', 'Guest Codex'])).resolves.toEqual(['Guest Codex']);
  expect(wasToldOfRequesterMachineUse(row.value, true)).toBe(true);
  await expect(recordRequesterMachineAccountNames(save, row, ['Guest Codex', 'Guest Claude'])).resolves.toEqual([]);
});

it.each([true, 'without_sign_in'] as const)('still claims the first helper account when the ordinary notice records %s', async notice => {
  const initial = { value: null, version: -1 };
  let row: { value: unknown; version: number } = initial;
  const save: Parameters<typeof recordRequesterMachineAccountNames>[0] = async (value, version) => {
    if (row === initial) row = { value: notice, version: 1 };
    if (version !== row.version) return { success: false, ...row };
    row = { value, version: version + 1 };
    return { success: true };
  };
  await expect(recordRequesterMachineAccountNames(save, initial, ['Guest Claude'])).resolves.toEqual(['Guest Claude']);
  expect(row.value).toEqual({ sendsSignIn: notice === true, accountNames: ['Guest Claude'] });
});

it('withholds the helper account after a second notice write conflict', async () => {
  const versions: number[] = [];
  const names = await recordRequesterMachineAccountNames(async (_value, version) => {
    versions.push(version);
    return { success: false, value: true, version: version + 1 };
  }, { value: null, version: -1 }, ['Guest Claude']);
  expect(names).toBeNull();
  expect(versions).toEqual([-1, 0]);
});
