import { describe, expect, it } from 'vitest';
import type { LimaCommandResult, LimaExecutor } from '@happier-dev/plugin-sdk/machine-provisioners/lima';
import { createLimaProvider, limaAcquisitionResource, limaPreparationMessage } from './machine/provider.js';

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 10));

const ok = (out: string): LimaCommandResult => ({ exitCode: 0, out, err: '' });

describe('machine-lima Pass 2 perf cost contracts', () => {
  it('overlaps --version + info in check() and overlaps preflights in acquire(preparedBase)', async () => {
    let inFlightCheck = 0;
    let checkPeak = 0;
    const checkRun: LimaExecutor['capture'] = async (_cmd, args) => {
      inFlightCheck++;
      checkPeak = Math.max(checkPeak, inFlightCheck);
      await tick();
      inFlightCheck--;
      if (args.includes('--version')) return ok('limactl version 2.2.1\n');
      return ok(JSON.stringify({
        hostOS: 'darwin', hostArch: 'aarch64', limaHome: '/tmp/lima',
        vmTypes: ['vz', 'qemu'],
      }));
    };
    const checkExecutor: LimaExecutor = { capture: checkRun, run: checkRun };
    const checkProvider = createLimaProvider(checkExecutor, 1000, async () => true);
    expect(await checkProvider.check()).toEqual({ available: true });
    expect(checkPeak).toBe(2);

    const launch = {
      store: '/tmp/lima', arch: 'aarch64' as const, vmType: 'vz' as const,
      cpus: 2, memoryGiB: 4, diskGiB: 20, image: 'https://example.test/ubuntu.img',
      mounts: [], preparedBase: { operationId: 'op-1' },
    };
    const prepResource = limaAcquisitionResource({ ...launch, mounts: [] }, 'prepare:op-1');
    const targetResource = limaAcquisitionResource(launch, 'managed-1');
    let cloned = false;
    let started = false;
    let inFlightAcquire = 0;
    let acquirePeak = 0;

    const instanceJson = (name: string, status: string, message?: string) => JSON.stringify({
      name, dir: `${launch.store}/${name}`, status, arch: 'aarch64', vmType: 'vz', cpus: 2,
      memory: 4 * 1024 ** 3, disk: 20 * 1024 ** 3,
      config: {
        images: [{ location: launch.image, arch: 'aarch64' }],
        mounts: [],
        ssh: { forwardAgent: false },
        containerd: { user: false, system: false },
        ...(message ? { message } : {}),
      },
    });

    const acquireHandler: LimaExecutor['capture'] = async (_cmd, args) => {
      const isPreflight = args[0] === 'info' || (args[0] === 'list' && !cloned);
      if (isPreflight) {
        inFlightAcquire++;
        acquirePeak = Math.max(acquirePeak, inFlightAcquire);
        await tick();
        inFlightAcquire--;
      }
      if (args[0] === 'info') {
        return ok(JSON.stringify({ hostOS: 'darwin', hostArch: 'aarch64', limaHome: '/tmp/lima', vmTypes: ['vz', 'qemu'] }));
      }
      if (args[0] === 'list') {
        const target = args[args.length - 1];
        if (target === prepResource.instance) {
          return ok(instanceJson(prepResource.instance, 'Stopped', limaPreparationMessage('op-1')) + '\n');
        }
        if (target === targetResource.instance) {
          if (!cloned) return ok('');
          return ok(instanceJson(targetResource.instance, started ? 'Running' : 'Stopped') + '\n');
        }
      }
      if (args[0] === 'clone') { cloned = true; return ok(''); }
      if (args[0] === 'start') { started = true; return ok(''); }
      return ok('');
    };
    const acquireExecutor: LimaExecutor = { capture: acquireHandler, run: acquireHandler };
    const acquireProvider = createLimaProvider(acquireExecutor, 1000, async () => true);
    const result = await acquireProvider.acquire({ managedId: 'managed-1', launch });
    expect(result.kind).toBe('bound');
    expect(acquirePeak).toBe(3);
  });
});
