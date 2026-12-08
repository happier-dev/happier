import { describe, expect, it, vi } from 'vitest';

const spawnBoundary = vi.hoisted(() => ({ inputs: [] as unknown[] }));

// Process boundary only: record the supervised spawn request and refuse to launch a real child.
vi.mock('@/plugins/runtime/exec/processSupervisor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/plugins/runtime/exec/processSupervisor')>()),
  spawnSupervisedPluginProcess: (input: unknown) => {
    spawnBoundary.inputs.push(input);
    throw new Error('spawn refused by test boundary');
  },
}));

import { createAcpBackend } from './createAcpBackend';

describe('createAcpBackend', () => {
  it('delivers the placed Session holder provider environment keys to the supervised spawn', async () => {
    const backend = createAcpBackend({
      agentName: 'fixture',
      cwd: process.cwd(),
      command: 'fixture-agent',
      args: [],
      sessionHolderRole: 'primary',
      sessionHolderProviderEnvironmentKeys: ['TEAM_BROKER_BINDING'],
    });

    await expect(backend.startSession()).rejects.toThrow();
    await backend.dispose();

    expect(spawnBoundary.inputs.length).toBeGreaterThan(0);
    // Compare only the admitted key list; the request also carries the child environment.
    const [spawnRequest] = spawnBoundary.inputs as Array<{ providerEnvironmentKeys?: readonly string[] }>;
    expect(spawnRequest.providerEnvironmentKeys).toEqual(['TEAM_BROKER_BINDING']);
  });
});
