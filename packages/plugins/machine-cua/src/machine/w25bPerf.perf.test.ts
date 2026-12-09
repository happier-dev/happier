import { describe, expect, it } from 'vitest';
import { createCuaPreparation } from './preparation.js';
import type { CuaNativeClient } from './nativeClient.js';

const launch = {
  on: 'local' as const,
  runtimeId: 'qemu' as const,
  imageId: 'ubuntu:24.04',
  size: { cpu: 2, memoryBytes: 2 * 1024 ** 3, diskBytes: 20 * 1024 ** 3 },
};

describe('machine-cua preparation W25-B cost contracts', () => {
  it('overlaps preparedCheckpoint and leaf.inspect in inspect() and build() (peak 1 -> 2)', async () => {
    let inFlight = 0;
    let peakInspect = 0;
    let peakBuild = 0;
    let phase: 'inspect' | 'build' = 'inspect';
    const gates: Array<() => void> = [];
    const waitPair = () => new Promise<void>(resolve => {
      gates.push(resolve);
      if (gates.length >= 2) for (const release of gates.splice(0)) release();
    });

    const track = async <T>(fn: () => T): Promise<T> => {
      inFlight++;
      if (phase === 'inspect') peakInspect = Math.max(peakInspect, inFlight);
      else peakBuild = Math.max(peakBuild, inFlight);
      try {
        await Promise.race([waitPair(), new Promise<void>(resolve => setTimeout(resolve, 40))]);
        return fn();
      } finally {
        inFlight--;
      }
    };

    const native = {
      preparedCheckpoint: async () => track(() => ({ kind: 'absent' as const })),
      json: async () => track(() => ({ kind: 'unknown' as const, reason: 'not_found' as const })),
    } as unknown as CuaNativeClient;

    const prep = createCuaPreparation(native, 'local-sandbox', 1000);
    expect(await prep.inspect({ operationId: 'w25b-cua', launch })).toEqual({ kind: 'absent' });
    expect(peakInspect).toBe(2);

    phase = 'build';
    const nativePresent = {
      preparedCheckpoint: async () => track(() => ({ kind: 'absent' as const })),
      json: async (args: readonly string[]) => track(() => {
        const sandboxId = args[args.length - 1]!;
        const name = sandboxId.replace(/^local:/u, '');
        return {
          kind: 'success' as const,
          value: { id: sandboxId, name, runtime: 'qemu', status: 'running', state: 'running', image: launch.imageId, ephemeral: false },
        };
      }),
    } as unknown as CuaNativeClient;
    const prepBuild = createCuaPreparation(nativePresent, 'local-sandbox', 1000);
    const built = await prepBuild.build('w25b-cua', {
      launch: { provider: { pluginId: 'happier.machine.cua', localId: 'local-sandbox' }, schemaVersion: 1, choices: launch },
      cli: { identity: 'public:1', versionId: '1', binaryPath: '/opt/happier/bin/happier', installScript: 'true', files: [] },
    });
    expect(built).toMatchObject({ kind: 'unknown' });
    expect(peakBuild).toBe(2);
  });
});
