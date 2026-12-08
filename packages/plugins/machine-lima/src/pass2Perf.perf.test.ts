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

  it('overlaps template resolution, native info, and QEMU availability in options() and fresh acquire() (W43-B)', async () => {
    const makeHarness = () => {
      let inFlight = 0;
      let peak = 0;
      const track = async <T>(fn: () => T): Promise<T> => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await tick();
        inFlight--;
        return fn();
      };
      const capture: LimaExecutor['capture'] = async (_cmd, args) => track(() => {
        if (args[0] === 'info') {
          return ok(JSON.stringify({
            hostOS: 'linux', hostArch: 'x86_64', limaHome: '/tmp/lima',
            vmTypes: ['qemu'], defaultTemplate: { cpus: 4, disk: '40GiB', images: [] },
          }));
        }
        if (args[0] === 'template') {
          return ok(JSON.stringify([{ arch: 'x86_64', location: 'https://example.test/ubuntu.img' }]));
        }
        return ok('');
      });
      const qemuAvailable = async () => track(() => true);
      return { executor: { capture, run: capture }, qemuAvailable, getPeak: () => peak, resetPeak: () => { peak = 0; } };
    };

    // 1. options({ image: template:ubuntu, arch: x86_64 }) overlaps template yq + info (+ qemu)
    const h1 = makeHarness();
    const p1 = createLimaProvider(h1.executor, 1000, h1.qemuAvailable);
    const opt1 = await p1.options({ image: 'template:ubuntu', arch: 'x86_64' });
    expect(opt1.base?.available).toBe(true);
    expect(h1.getPeak()).toBeGreaterThanOrEqual(3);

    // 2. options({}) on Linux QEMU overlaps template:default resolution with qemuAvailable
    const h2 = makeHarness();
    const p2 = createLimaProvider(h2.executor, 1000, h2.qemuAvailable);
    const opt2 = await p2.options({});
    expect(opt2.base?.available).toBe(true);
    expect(h2.getPeak()).toBeGreaterThanOrEqual(3);

    // 3. explicit QEMU options overlaps nativeInfo + qemuAvailable inside launchAvailability
    const h3 = makeHarness();
    const p3 = createLimaProvider(h3.executor, 1000, h3.qemuAvailable);
    const opt3 = await p3.options({
      store: '/tmp/lima', arch: 'x86_64', vmType: 'qemu',
      cpus: 4, memoryGiB: 4, diskGiB: 40, image: 'https://example.test/ubuntu.img', mounts: [],
    });
    expect(opt3.base?.available).toBe(true);
    expect(h3.getPeak()).toBeGreaterThanOrEqual(3);
  });
});
