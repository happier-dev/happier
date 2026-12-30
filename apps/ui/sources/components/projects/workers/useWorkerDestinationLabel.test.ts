import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderHook } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { storage } from '@/sync/domains/state/storage';
import { upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { createDefaultWorkspaceWorkerPreferenceV1, type WorkerDestinationV1 } from '@happier-dev/protocol/workspaces/projectWorkerPreferencesV1';

vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key, options) => options ? `${key} ${JSON.stringify(options)}` : key,
  }),
);

const {
  formatWorkerDefaultDestinationSummary,
  formatWorkersScriptsRowSummary,
  useWorkerDestinationLabel,
} = await import('./useWorkerDestinationLabel');

const autoPool: WorkerDestinationV1 = { kind: 'pool', poolId: 'pool-1', selection: 'automatic' };
const askPool: WorkerDestinationV1 = { kind: 'pool', poolId: 'pool-1', selection: 'ask' };
const machineDest: WorkerDestinationV1 = { kind: 'machine', machineId: 'worker-1' };

describe('worker destination summary formatting', () => {
  it('distinguishes a cold Home inventory from a settled missing worker', async () => {
    const home = await upsertServerProfile({ serverUrl: 'https://worker-label.example.test' });
    const hook = await renderHook(() => {
      const label = useWorkerDestinationLabel(home.id, { kind: 'workers', destination: machineDest }, null);
      return formatWorkerDefaultDestinationSummary(machineDest, label);
    });
    const address = { sourceServerId: home.id };
    try {
      expect(hook.getCurrent()).toBe('projectWorkers.loading');
      await act(async () => {
        storage.getState().applyMachines([createMachineFixture({ id: 'worker-1' })], true, address);
        storage.getState().markMachineListSettled(home.id);
      });
      expect(hook.getCurrent()).not.toBe('projectWorkers.destinationMissing');
      expect(hook.getCurrent()).not.toBe('projectWorkers.loading');
      await act(async () => storage.getState().applyMachines([], true, address));
      expect(hook.getCurrent()).toBe('projectWorkers.destinationMissing');
    } finally { await hook.unmount(); }
  });

  it('never interpolates empty strings when destination is missing or still loading in WorkspaceWorkerSettings', () => {
    expect(formatWorkerDefaultDestinationSummary(undefined, { name: null, missing: false })).toBe('projectWorkers.primary');
    expect(formatWorkerDefaultDestinationSummary(autoPool, { name: null, missing: true })).toBe('projectWorkers.destinationMissing');
    expect(formatWorkerDefaultDestinationSummary(askPool, { name: null, missing: true })).toBe('projectWorkers.destinationMissing');
    expect(formatWorkerDefaultDestinationSummary(machineDest, { name: null, missing: true })).toBe('projectWorkers.destinationMissing');
    expect(formatWorkerDefaultDestinationSummary(autoPool, { name: null, missing: false })).toBe('projectWorkers.loading');
    expect(formatWorkerDefaultDestinationSummary(machineDest, { name: null, missing: false })).toBe('projectWorkers.loading');
    expect(formatWorkerDefaultDestinationSummary(autoPool, { name: '   ', missing: false })).toBe('projectWorkers.loading');

    expect(formatWorkerDefaultDestinationSummary(autoPool, { name: 'Build Pool', missing: false }))
      .toBe('projectWorkers.poolAutomatic {"pool":"Build Pool"}');
    expect(formatWorkerDefaultDestinationSummary(askPool, { name: 'Build Pool', missing: false }))
      .toBe('projectWorkers.poolAsk {"pool":"Build Pool"}');
    expect(formatWorkerDefaultDestinationSummary(machineDest, { name: 'Worker Box', missing: false }))
      .toBe('Worker Box');
  });

  it('never interpolates empty strings when destination is missing or still loading in ProjectScriptsBody WorkersSummarySection', () => {
    expect(formatWorkersScriptsRowSummary(null, { name: null, missing: false })).toBe('projectWorkers.loading');

    const disabledPref = createDefaultWorkspaceWorkerPreferenceV1();
    expect(formatWorkersScriptsRowSummary(disabledPref, { name: null, missing: false })).toBe('projectWorkers.scriptsRowOff');

    const autoPoolPref = { ...disabledPref, enabled: true as const, destination: autoPool };
    const askPoolPref = { ...disabledPref, enabled: true as const, destination: askPool };
    const machinePref = { ...disabledPref, enabled: true as const, destination: machineDest };

    expect(formatWorkersScriptsRowSummary(autoPoolPref, { name: null, missing: true })).toBe('projectWorkers.destinationMissing');
    expect(formatWorkersScriptsRowSummary(askPoolPref, { name: null, missing: true })).toBe('projectWorkers.destinationMissing');
    expect(formatWorkersScriptsRowSummary(machinePref, { name: null, missing: true })).toBe('projectWorkers.destinationMissing');
    expect(formatWorkersScriptsRowSummary(autoPoolPref, { name: null, missing: false })).toBe('projectWorkers.loading');
    expect(formatWorkersScriptsRowSummary(machinePref, { name: null, missing: false })).toBe('projectWorkers.loading');
    expect(formatWorkersScriptsRowSummary(machinePref, { name: '', missing: false })).toBe('projectWorkers.loading');

    expect(formatWorkersScriptsRowSummary(autoPoolPref, { name: 'Build Pool', missing: false }))
      .toBe('projectWorkers.scriptsRowOn {"destination":"projectWorkers.scriptsRowAutomatic {\\"pool\\":\\"Build Pool\\"}"}');
    expect(formatWorkersScriptsRowSummary(askPoolPref, { name: 'Build Pool', missing: false }))
      .toBe('projectWorkers.scriptsRowOn {"destination":"projectWorkers.scriptsRowAsk {\\"pool\\":\\"Build Pool\\"}"}');
    expect(formatWorkersScriptsRowSummary(machinePref, { name: 'Worker Box', missing: false }))
      .toBe('projectWorkers.scriptsRowOn {"destination":"Worker Box"}');
  });
});
