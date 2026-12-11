import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  inFlightWrites: 0,
  maxInFlightWrites: 0,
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

describe('materializeConnectedServiceNativeHomeCredentials concurrency cost contract (W88-P6 W4)', () => {
  const roots: string[] = [];
  afterEach(async () => {
    state.inFlightWrites = 0;
    state.maxInFlightWrites = 0;
    state.inFlightVerifies = 0;
    state.maxInFlightVerifies = 0;
    state.parentDirEnsures = 0;
    await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
  });

  it('writes changed credentials and verifies unchanged credentials concurrently, deduplicates parent dir ensures, and validates fail-closed before any write', async () => {
    const targetRoot = await mkdtemp(join(tmpdir(), 'happier-w4-cost-'));
    roots.push(targetRoot);
    await ensurePrivateConnectedServiceMaterializedRoot(targetRoot);

    const declaredSecretEntries = Array.from({ length: 8 }, (_, i) => `creds/secret-${i}.json`);
    const initialFiles: Record<string, Uint8Array> = Object.fromEntries(
      declaredSecretEntries.map((entry, i) => [entry, Buffer.from(`{"slot":${i},"rev":1}`)]),
    );

    // Cold write: 8 files concurrently
    await materializeConnectedServiceNativeHomeCredentials({
      targetRoot,
      declaredSecretEntries,
      files: initialFiles,
    });
    expect(state.maxInFlightWrites).toBeGreaterThanOrEqual(4);
    expect(await readFile(join(targetRoot, 'creds/secret-7.json'), 'utf8')).toBe('{"slot":7,"rev":1}');

    // Warm pass: all 8 unchanged in same parent dir -> verify concurrently & dedup parent dir ensure to 1
    state.maxInFlightVerifies = 0;
    state.parentDirEnsures = 0;
    await materializeConnectedServiceNativeHomeCredentials({
      targetRoot,
      declaredSecretEntries,
      files: initialFiles,
      existingFiles: initialFiles,
    });
    expect(state.maxInFlightVerifies).toBeGreaterThanOrEqual(4);
    expect(state.parentDirEnsures).toBe(1);

    // Fail-closed pre-validation: undeclared entry rejects before writing ANY valid entry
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
    expect(await readFile(join(targetRoot, 'creds/secret-0.json'), 'utf8')).toBe('{"slot":0,"rev":1}');
  });
});
