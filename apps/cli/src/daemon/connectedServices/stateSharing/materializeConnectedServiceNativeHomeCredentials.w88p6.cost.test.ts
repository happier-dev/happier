import { chmod, lstat, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  inFlightWrites: 0,
  maxInFlightWrites: 0,
  writeCount: 0,
  writtenPaths: [] as string[],
  inFlightVerifies: 0,
  maxInFlightVerifies: 0,
  parentDirEnsures: 0,
}));

vi.mock('@/utils/fs/protectedLocalState', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/fs/protectedLocalState')>();
  return {
    ...actual,
    ensureProtectedLocalStateFileParentDirectory: vi.fn(async (...args: Parameters<typeof actual.ensureProtectedLocalStateFileParentDirectory>) => {
      state.parentDirEnsures += 1;
      return await actual.ensureProtectedLocalStateFileParentDirectory(...args);
    }),
    verifyProtectedLocalStatePath: vi.fn(async (...args: Parameters<typeof actual.verifyProtectedLocalStatePath>) => {
      state.inFlightVerifies += 1;
      state.maxInFlightVerifies = Math.max(state.maxInFlightVerifies, state.inFlightVerifies);
      await new Promise(resolve => setTimeout(resolve, 6));
      try {
        return await actual.verifyProtectedLocalStatePath(...args);
      } finally {
        state.inFlightVerifies -= 1;
      }
    }),
    writeProtectedLocalStateFileAtomic: vi.fn(async (...args: Parameters<typeof actual.writeProtectedLocalStateFileAtomic>) => {
      state.inFlightWrites += 1;
      state.writeCount += 1;
      state.writtenPaths.push(args[0]);
      state.maxInFlightWrites = Math.max(state.maxInFlightWrites, state.inFlightWrites);
      await new Promise(resolve => setTimeout(resolve, 6));
      try {
        return await actual.writeProtectedLocalStateFileAtomic(...args);
      } finally {
        state.inFlightWrites -= 1;
      }
    }),
  };
});

import { ensurePrivateConnectedServiceMaterializedRoot } from '../materialize/privateMaterializedRoot';
import { materializeConnectedServiceNativeHomeCredentials } from './materializeConnectedServiceNativeHomeCredentials';

function resetState(): void {
  state.inFlightWrites = 0;
  state.maxInFlightWrites = 0;
  state.writeCount = 0;
  state.writtenPaths = [];
  state.inFlightVerifies = 0;
  state.maxInFlightVerifies = 0;
  state.parentDirEnsures = 0;
}

describe('materializeConnectedServiceNativeHomeCredentials cost contract (W88-P6 W4 / W89-P03)', () => {
  const roots: string[] = [];
  afterEach(async () => {
    resetState();
    await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
  });

  it('writes changed credentials sequentially, verifies unchanged credentials concurrently with deduplicated parent dir ensures, and validates fail-closed before any write', async () => {
    const targetRoot = await mkdtemp(join(tmpdir(), 'happier-w4-cost-'));
    roots.push(targetRoot);
    await ensurePrivateConnectedServiceMaterializedRoot(targetRoot);

    const declaredSecretEntries = Array.from({ length: 8 }, (_, i) => `creds/secret-${i}.json`);
    const initialFiles: Record<string, Uint8Array> = Object.fromEntries(
      declaredSecretEntries.map((entry, i) => [entry, Buffer.from(`{"slot":${i},"rev":1}`)]),
    );

    // Cold write: 8 files written sequentially to avoid ext4 directory/fsync contention
    await materializeConnectedServiceNativeHomeCredentials({
      targetRoot,
      declaredSecretEntries,
      files: initialFiles,
    });
    expect(state.writeCount).toBe(8);
    expect(state.maxInFlightWrites).toBe(1);
    expect(await readFile(join(targetRoot, 'creds/secret-7.json'), 'utf8')).toBe('{"slot":7,"rev":1}');

    // Warm pass: all 8 unchanged in same parent dir -> verify concurrently & dedup parent dir ensure to 1
    resetState();
    await materializeConnectedServiceNativeHomeCredentials({
      targetRoot,
      declaredSecretEntries,
      files: initialFiles,
      existingFiles: initialFiles,
    });
    expect(state.writeCount).toBe(0);
    expect(state.maxInFlightVerifies).toBeGreaterThanOrEqual(4);
    expect(state.parentDirEnsures).toBe(1);

    // Fail-closed pre-validation: undeclared entry rejects before writing ANY valid entry
    resetState();
    const partialFiles = {
      'creds/secret-0.json': Buffer.from('{"slot":0,"rev":2}'),
      'creds/undeclared.json': Buffer.from('nope'),
    };
    await expect(materializeConnectedServiceNativeHomeCredentials({
      targetRoot,
      declaredSecretEntries,
      files: partialFiles,
      existingFiles: initialFiles,
    })).rejects.toThrow('connected_service_native_home_credential_file_undeclared');
    expect(state.writeCount).toBe(0);
    expect(await readFile(join(targetRoot, 'creds/secret-0.json'), 'utf8')).toBe('{"slot":0,"rev":1}');
  });

  it('repairs deleted or mode-drifted unchanged files sequentially in deterministic input order after concurrent verification', async () => {
    const targetRoot = await mkdtemp(join(tmpdir(), 'happier-w4-repair-'));
    roots.push(targetRoot);
    await ensurePrivateConnectedServiceMaterializedRoot(targetRoot);

    const declaredSecretEntries = Array.from({ length: 8 }, (_, i) => `creds/secret-${i}.json`);
    const initialFiles: Record<string, Uint8Array> = Object.fromEntries(
      declaredSecretEntries.map((entry, i) => [entry, Buffer.from(`{"slot":${i},"rev":1}`)]),
    );

    await materializeConnectedServiceNativeHomeCredentials({
      targetRoot,
      declaredSecretEntries,
      files: initialFiles,
    });

    // Introduce drift on disk while caller snapshot still reports unchanged bytes
    await rm(join(targetRoot, 'creds/secret-1.json'));
    await rm(join(targetRoot, 'creds/secret-5.json'));
    const expectModeRepair = process.platform !== 'win32';
    if (expectModeRepair) {
      await chmod(join(targetRoot, 'creds/secret-3.json'), 0o644);
    }

    resetState();
    await materializeConnectedServiceNativeHomeCredentials({
      targetRoot,
      declaredSecretEntries,
      files: initialFiles,
      existingFiles: initialFiles,
    });

    expect(state.parentDirEnsures).toBe(1);
    expect(state.maxInFlightVerifies).toBeGreaterThanOrEqual(4);
    expect(state.maxInFlightWrites).toBe(1);

    const expectedRepairedPaths = expectModeRepair
      ? [
          join(targetRoot, 'creds/secret-1.json'),
          join(targetRoot, 'creds/secret-3.json'),
          join(targetRoot, 'creds/secret-5.json'),
        ]
      : [
          join(targetRoot, 'creds/secret-1.json'),
          join(targetRoot, 'creds/secret-5.json'),
        ];
    expect(state.writtenPaths).toEqual(expectedRepairedPaths);
    expect(await readFile(join(targetRoot, 'creds/secret-1.json'), 'utf8')).toBe('{"slot":1,"rev":1}');
    expect(await readFile(join(targetRoot, 'creds/secret-5.json'), 'utf8')).toBe('{"slot":5,"rev":1}');
    if (expectModeRepair) {
      expect((await lstat(join(targetRoot, 'creds/secret-3.json'))).mode & 0o777).toBe(0o600);
    }
  });
});
