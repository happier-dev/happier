import { expect, it } from 'vitest';

import { MachineProcessesScopedWatchInputV1Schema, MachineProcessesScopedWatchResultV1Schema } from './machineProcessesV1.js';

it('accepts a selected ref and rejects broad scope and duplicate Session IDs', () => {
  const detail = { machineId: 'machine', kind: 'detail', sessionId: 'session', process: { ref: 'ref', historySince: 12 } };
  expect(MachineProcessesScopedWatchInputV1Schema.parse(detail)).toEqual(detail);
  expect(MachineProcessesScopedWatchInputV1Schema.safeParse({ ...detail, scope: 'all' }).success).toBe(false);
  expect(MachineProcessesScopedWatchInputV1Schema.safeParse({ machineId: 'machine', kind: 'summary', sessionIds: ['a', 'a'] }).success).toBe(false);
});

it('preserves partial zero and typed refusal while excluding broad and undisplayed facts', () => {
  const row = { rowId: 'ref', ref: 'ref', pid: 10, name: 'node', startedAtMs: 1, level: 'proven', memoryKind: 'rss',
    cpuPercent: { state: 'warming' }, memoryBytes: { state: 'known', value: 0 } };
  const detail = { kind: 'detail', sessionId: 'session', platform: 'linux', evidenceModel: 'fenced', state: 'live',
    observedAtMs: 120, total: { state: 'measured', processCount: 2, cpuPercent: { state: 'known', value: 0, warmingCount: 1, missingCount: 0 },
      memoryBytes: { state: 'known', value: 0, missingCount: 1 } }, associatedOwners: [],
    sessionOwner: { rowId: 'session:session', owner: { kind: 'session', sessionId: 'session' }, state: 'running', members: [row] } };
  const reply = (answer: unknown) => ({ changed: true, cursor: 'position', answer });
  expect(MachineProcessesScopedWatchResultV1Schema.parse(reply(detail))).toEqual(reply(detail));
  expect(MachineProcessesScopedWatchResultV1Schema.safeParse(reply({ ...detail, othersWork: { count: 1 } })).success).toBe(false);
  expect(MachineProcessesScopedWatchResultV1Schema.safeParse(reply({ ...detail, sessionOwner: { ...detail.sessionOwner, members: [{ ...row, cwd: '/private' }] } })).success).toBe(false);
  expect(MachineProcessesScopedWatchResultV1Schema.safeParse(reply({ ...detail, total: { ...detail.total, memoryBytes: { ...detail.total.memoryBytes, warmingCount: 0 } } })).success).toBe(false);
  const unavailable = { kind: 'detail', sessionId: 'session', platform: 'linux', evidenceModel: 'fenced', state: 'unavailable', reason: 'helper_failing' };
  expect(MachineProcessesScopedWatchResultV1Schema.parse(reply(unavailable))).toEqual(reply(unavailable));
  expect(MachineProcessesScopedWatchResultV1Schema.safeParse(reply({ ...unavailable, reason: 'all_processes_disabled' })).success).toBe(false);
});
