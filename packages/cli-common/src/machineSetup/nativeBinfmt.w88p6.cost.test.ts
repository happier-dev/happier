import * as fs from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MachineRecipeCheckV1Schema } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { observeNativeBinfmt } from './nativeBinfmt.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readFile: vi.fn(actual.readFile), readdir: vi.fn(actual.readdir) };
});
const actualFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

const staticElf = () => {
  const elf = Buffer.alloc(64);
  elf.write('\x7fELF', 0, 'binary');
  elf[4] = 2; elf[5] = 1; elf.writeUInt16LE(56, 54);
  return elf;
};

afterEach(() => vi.restoreAllMocks());

describe('observeNativeBinfmt concurrency & dedup cost contract (W88-P6 W2)', () => {
  it('reads /proc/sys/fs/binfmt_misc/* entries concurrently and probes multi-arch + cat-config concurrently', async () => {
    const handlerNames = Array.from({ length: 12 }, (_, i) => `qemu-handler-${i}`);
    let inFlightReads = 0;
    let maxInFlightReads = 0;
    let interpreterReads = 0;

    vi.spyOn(fs, 'readdir').mockImplementation(async (p) => {
      if (String(p) === '/proc/sys/fs/binfmt_misc') return ['register', 'status', ...handlerNames] as never;
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    });
    vi.spyOn(fs, 'readFile').mockImplementation(async (...args: Parameters<typeof fs.readFile>) => {
      const p = String(args[0]);
      if (p === '/proc/sys/fs/binfmt_misc/status') return Buffer.from('enabled\n');
      if (p.startsWith('/proc/sys/fs/binfmt_misc/qemu-handler-')) {
        inFlightReads++;
        maxInFlightReads = Math.max(maxInFlightReads, inFlightReads);
        await new Promise(resolve => setTimeout(resolve, 4));
        inFlightReads--;
        if (p.endsWith('qemu-handler-0')) {
          return Buffer.from('enabled\ninterpreter /usr/bin/qemu-shared-static\nflags: F\noffset 0\nmagic 7f454c460201010000000000000000000200b700\nmask ffffffffffffff00fffffffffffffffffeffffff\n');
        }
        if (p.endsWith('qemu-handler-1')) {
          return Buffer.from('enabled\ninterpreter /usr/bin/qemu-shared-static\nflags: F\noffset 0\nmagic 7f454c460201010000000000000000000200f300\nmask ffffffffffffff00fffffffffffffffffeffffff\n');
        }
        return Buffer.from('disabled\n');
      }
      if (p === '/usr/bin/qemu-shared-static') {
        interpreterReads++;
        return staticElf();
      }
      return actualFs.readFile(...args);
    });

    let inFlightRuns = 0;
    let maxInFlightRuns = 0;
    const run = async (executable: string, args: readonly string[]) => {
      if (executable === 'uname') return { code: 0, stdout: 'x86_64\n', stderr: '' };
      if (executable === 'systemctl') return { code: 0, stdout: 'LoadState=loaded\nUnitFileState=static\n', stderr: '' };
      inFlightRuns++;
      maxInFlightRuns = Math.max(maxInFlightRuns, inFlightRuns);
      await new Promise(resolve => setTimeout(resolve, 6));
      inFlightRuns--;
      if (executable.endsWith('systemd-binfmt') && args.includes('--cat-config')) {
        return {
          code: 0,
          stdout: [
            '# /usr/lib/binfmt.d/qemu.conf',
            ':qemu-aarch64:M::\\x7fELF\\x02\\x01\\x01\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x02\\x00\\xb7\\x00::/usr/bin/qemu-shared-static:F',
            ':qemu-riscv64:M::\\x7fELF\\x02\\x01\\x01\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x02\\x00\\xf3\\x00::/usr/bin/qemu-shared-static:F',
          ].join('\n'),
          stderr: '',
        };
      }
      return { code: 42, stdout: '', stderr: '' };
    };

    const check = MachineRecipeCheckV1Schema.parse({
      id: 'emulation',
      kind: 'kernel',
      capability: 'binfmtPersistent',
      architectures: ['arm64', 'riscv64'],
    });
    if (check.kind !== 'kernel') throw new Error('expected kernel check');
    const observed = await observeNativeBinfmt(check, run);
    expect(observed.status).toBe('satisfied');
    expect(maxInFlightReads).toBeGreaterThanOrEqual(4);
    expect(interpreterReads).toBe(1);
    expect(maxInFlightRuns).toBeGreaterThanOrEqual(3);
  });
});
