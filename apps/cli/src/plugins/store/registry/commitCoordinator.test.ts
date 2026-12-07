import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../configuration', () => ({ configuration: { happyHomeDir: join(tmpdir(), 'unused-registry-home') } }));

import { resolvePluginStorePaths } from '../paths';
import { withJsonOwnerFileLock } from '@/utils/fs/jsonOwnerFileLock';
import { createPluginRegistryCommitCoordinator } from './commitCoordinator';
import {
  createEmptyPluginRegistryCommitRecord,
  readPluginRegistryCommitRecord,
  type PluginRegistryCommitRecord,
} from './commitRecord';
import {
  persistInstallationStateRevision,
  prepareImmutablePluginGeneration,
  type PluginInstallationStateRevision,
} from './generationStore';

const nextStateRevision: PluginInstallationStateRevision = {
  t: 'happier_plugin_installations_v1',
  schemaVersion: 1,
  revisionId: 'state-1',
  createdAtMs: 1,
  plugins: {},
  rollbackRetention: [],
};
const nextStateReference = {
  revisionId: nextStateRevision.revisionId,
};

function createNext(current: PluginRegistryCommitRecord, transactionId: string): PluginRegistryCommitRecord {
  return {
    ...current,
    revision: current.revision + 1,
    baseRevision: current.revision,
    transactionId,
    installationState: nextStateReference,
    createdAtMs: current.createdAtMs + 1,
  };
}


async function bootstrap(happyHomeDir: string): Promise<ReturnType<typeof resolvePluginStorePaths>> {
  const paths = resolvePluginStorePaths({ happyHomeDir });
  const coordinator = createPluginRegistryCommitCoordinator({ paths });
  const result = await coordinator.commit({
    transactionId: 'bootstrap', baseRevision: null,
    expectedCurrent: null,
    buildNext: () => createEmptyPluginRegistryCommitRecord({
      transactionId: 'bootstrap', createdAtMs: 1, creatorInstanceId: 'daemon-bootstrap', creatorPid: 100,
    }),
  });
  expect(result.status).toBe('committed');
  await persistInstallationStateRevision({ paths, state: nextStateRevision });
  return paths;
}

describe('PluginRegistryCommitCoordinator', () => {
  it('cancels before publication when retirement arrives during asynchronous prepublication work', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-publication-cancel-'));
    const paths = await bootstrap(happyHomeDir);
    const expectedCurrent = await readPluginRegistryCommitRecord(paths);
    const abort = new AbortController();
    const coordinator = createPluginRegistryCommitCoordinator({ paths,
      beforeReplace: async () => { abort.abort(); } });
    await expect(coordinator.commit({ transactionId: 'cancelled-publication', baseRevision: 0, expectedCurrent, signal: abort.signal,
      buildNext: current => createNext(current!, 'cancelled-publication') })).resolves.toEqual({ status: 'aborted', reason: 'signal' });
    await expect(readPluginRegistryCommitRecord(paths)).resolves.toEqual(expectedCurrent);
    await expect(readFile(paths.registryCommitLockFilePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('treats transaction ids as persisted commit identity rather than in-flight execution dedupe', async () => {
    const happyHomeDir = await import('node:fs/promises').then(({ mkdtemp }) => mkdtemp(join(tmpdir(), 'happier-registry-coordinate-')));
    const paths = await bootstrap(happyHomeDir);
    const coordinator = createPluginRegistryCommitCoordinator({
      paths,
    });
    const expectedCurrent = await readPluginRegistryCommitRecord(paths);

    const firstPromise = coordinator.commit({ transactionId: 'tx-a', baseRevision: 0, expectedCurrent, buildNext: (current) => createNext(current!, 'tx-a') });
    const samePromise = coordinator.commit({ transactionId: 'tx-a', baseRevision: 0, expectedCurrent, buildNext: (current) => createNext(current!, 'tx-a') });

    expect(samePromise).not.toBe(firstPromise);
    const [firstResult, sameIdResult] = await Promise.all([firstPromise, samePromise]);
    expect([firstResult.status, sameIdResult.status].sort()).toEqual(['committed', 'conflict']);
    const committed = firstResult.status === 'committed' ? firstResult : sameIdResult;
    const conflict = firstResult.status === 'conflict' ? firstResult : sameIdResult;
    expect(committed).toMatchObject({ status: 'committed', record: { revision: 1 } });
    expect(conflict).toEqual({ status: 'conflict', expectedRevision: 0, actualRevision: 1 });
    const completedRetryBuilder = vi.fn(() => { throw new Error('stale builders must not run'); });
    await expect(coordinator.commit({ transactionId: 'tx-a', baseRevision: 0, expectedCurrent: await readPluginRegistryCommitRecord(paths), buildNext: completedRetryBuilder })).resolves
      .toEqual({ status: 'conflict', expectedRevision: 0, actualRevision: 1 });
    expect(completedRetryBuilder).not.toHaveBeenCalled();
  });


  it('aborts before the linearization point without changing current', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-fence-'));
    const paths = await bootstrap(happyHomeDir);
    const abort = new AbortController();
    abort.abort();
    const coordinator = createPluginRegistryCommitCoordinator({ paths });
    const expectedCurrent = await readPluginRegistryCommitRecord(paths);
    await expect(coordinator.commit({ transactionId: 'tx-abort', baseRevision: 0, expectedCurrent, signal: abort.signal, buildNext: (current) => createNext(current!, 'tx-abort') }))
      .resolves.toEqual({ status: 'aborted', reason: 'signal' });
    await expect(readPluginRegistryCommitRecord(paths)).resolves.toMatchObject({ revision: 0, transactionId: 'bootstrap' });
  });

  it('holds the canonical exact-owner file lock: a commit waits for any holder and commits after it releases', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-canonical-lock-'));
    const paths = await bootstrap(happyHomeDir);
    const coordinator = createPluginRegistryCommitCoordinator({ paths });
    const expectedCurrent = await readPluginRegistryCommitRecord(paths);
    let releaseHolder!: () => void;
    let holderEntered!: () => void;
    const entered = new Promise<void>((resolve) => { holderEntered = resolve; });
    const holder = withJsonOwnerFileLock({ lockPath: paths.registryCommitLockFilePath, timeoutMs: Number.POSITIVE_INFINITY,
      errorCode: 'test holder' }, async () => {
      holderEntered();
      await new Promise<void>((resolve) => { releaseHolder = resolve; });
    });
    await entered;
    const buildNext = vi.fn((current: PluginRegistryCommitRecord | null) => createNext(current!, 'tx-after-holder'));
    const waiting = coordinator.commit({ transactionId: 'tx-after-holder', baseRevision: 0, expectedCurrent, buildNext });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(buildNext).not.toHaveBeenCalled();
    releaseHolder();
    await holder;
    await expect(waiting).resolves.toMatchObject({ status: 'committed', record: { revision: 1 } });
    await expect(readFile(paths.registryCommitLockFilePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('cancels queued commit admission without stealing the live holder or building a candidate', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-queued-cancel-'));
    const paths = await bootstrap(happyHomeDir);
    const coordinator = createPluginRegistryCommitCoordinator({ paths });
    const expectedCurrent = await readPluginRegistryCommitRecord(paths);
    let releaseHolder!: () => void;
    let holderEntered!: () => void;
    const entered = new Promise<void>((resolve) => { holderEntered = resolve; });
    const holder = withJsonOwnerFileLock({ lockPath: paths.registryCommitLockFilePath, timeoutMs: Number.POSITIVE_INFINITY,
      errorCode: 'test holder' }, async () => {
      holderEntered();
      await new Promise<void>((resolve) => { releaseHolder = resolve; });
    });
    await entered;
    const held = await readFile(paths.registryCommitLockFilePath, 'utf8');
    const abort = new AbortController();
    const buildNext = vi.fn(() => { throw new Error('a cancelled waiter must not build'); });
    const waiting = coordinator.commit({ transactionId: 'tx-cancelled', baseRevision: 0, expectedCurrent, signal: abort.signal, buildNext });
    await new Promise((resolve) => setTimeout(resolve, 30));
    abort.abort();
    await expect(waiting).resolves.toEqual({ status: 'aborted', reason: 'signal' });
    expect(buildNext).not.toHaveBeenCalled();
    await expect(readFile(paths.registryCommitLockFilePath, 'utf8')).resolves.toBe(held);
    releaseHolder();
    await holder;
  });

  it('classifies a durability-report failure after atomic replacement as visible but durability-pending, never pre-commit', async () => {
    const happyHomeDir = await import('node:fs/promises').then(({ mkdtemp }) => mkdtemp(join(tmpdir(), 'happier-registry-post-replace-')));
    const paths = await bootstrap(happyHomeDir);
    const flushCommit = vi.fn(async () => { throw new Error('injected directory fsync failure'); });
    const coordinator = createPluginRegistryCommitCoordinator({
      paths,
      flushCommit,
    });

    await expect(coordinator.commit({ transactionId: 'tx-post-replace', baseRevision: 0, expectedCurrent: await readPluginRegistryCommitRecord(paths), buildNext: (current) => createNext(current!, 'tx-post-replace') }))
      .resolves.toMatchObject({
        status: 'committed_durability_pending',
        record: { revision: 1, transactionId: 'tx-post-replace' },
        message: 'injected directory fsync failure',
      });
    expect(flushCommit).toHaveBeenCalledOnce();
    await expect(readPluginRegistryCommitRecord(paths)).resolves.toMatchObject({ revision: 1, transactionId: 'tx-post-replace' });
  });

  it('compares a post-replacement durability failure against the canonical record rather than object insertion order', async () => {
    const happyHomeDir = await import('node:fs/promises').then(({ mkdtemp }) => mkdtemp(join(tmpdir(), 'happier-registry-canonical-')));
    const paths = await bootstrap(happyHomeDir);
    const coordinator = createPluginRegistryCommitCoordinator({
      paths,
      flushCommit: async () => { throw new Error('injected directory fsync failure'); },
    });

    await expect(coordinator.commit({
      transactionId: 'tx-canonical',
      baseRevision: 0,
      expectedCurrent: await readPluginRegistryCommitRecord(paths),
      buildNext: (current) => {
        const next = createNext(current!, 'tx-canonical');
        return {
          creator: next.creator,
          createdAtMs: next.createdAtMs,
          pluginOccurrenceIds: next.pluginOccurrenceIds,
          installationState: next.installationState,
          baseRevision: next.baseRevision,
          transactionId: next.transactionId,
          revision: next.revision,
          schemaVersion: next.schemaVersion,
          t: next.t,
        };
      },
    })).resolves.toMatchObject({
      status: 'committed_durability_pending',
      record: { revision: 1, transactionId: 'tx-canonical' },
    });
    await expect(readPluginRegistryCommitRecord(paths)).resolves.toMatchObject({ revision: 1, transactionId: 'tx-canonical' });
  });

  it('rejects a commit record whose transaction identity differs from the operation identity', async () => {
    const happyHomeDir = await import('node:fs/promises').then(({ mkdtemp }) => mkdtemp(join(tmpdir(), 'happier-registry-transaction-id-')));
    const paths = await bootstrap(happyHomeDir);
    const coordinator = createPluginRegistryCommitCoordinator({ paths });

    await expect(coordinator.commit({
      transactionId: 'tx-operation',
      baseRevision: 0,
      expectedCurrent: await readPluginRegistryCommitRecord(paths),
      buildNext: (current) => createNext(current!, 'tx-record'),
    })).rejects.toThrow(/transaction id/i);
    await expect(readPluginRegistryCommitRecord(paths)).resolves.toMatchObject({ revision: 0, transactionId: 'bootstrap' });
  });

  it('rejects publication when a referenced immutable generation disappeared before the commit fence', async () => {
    const happyHomeDir = await import('node:fs/promises').then(({ mkdtemp }) => mkdtemp(join(tmpdir(), 'happier-registry-missing-generation-')));
    const paths = await bootstrap(happyHomeDir);
    const coordinator = createPluginRegistryCommitCoordinator({ paths });

    await expect(coordinator.commit({
      transactionId: 'tx-missing-generation',
      baseRevision: 0,
      expectedCurrent: await readPluginRegistryCommitRecord(paths),
      buildNext: (current) => ({
        ...createNext(current!, 'tx-missing-generation'),
        pluginOccurrenceIds: {
          'acme.plugin': {
            immutableGenerationId: 'generation-retired',
          },
        },
      }),
    })).rejects.toThrow(/generation/i);
    await expect(readPluginRegistryCommitRecord(paths)).resolves.toMatchObject({ revision: 0 });
  });

  it('re-validates referenced immutable generation structure immediately before publication', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-registry-prepublication-bytes-'));
    const sourceRootPath = await mkdtemp(join(tmpdir(), 'happier-registry-prepublication-source-'));
    const paths = await bootstrap(happyHomeDir);
    const bytes = 'export default 1';
    await writeFile(join(sourceRootPath, 'daemon.mjs'), bytes, 'utf8');
    const prepared = await prepareImmutablePluginGeneration({
      paths,
      sourceRootPath,
      record: { sourceProvenance: 'registryCustodied',
        t: 'happier_plugin_generation_v1',
        schemaVersion: 1,
        pluginId: 'acme.plugin',
        immutableGenerationId: 'generation-current',
        createdAtMs: 1,
        files: [{ relativePath: 'daemon.mjs', byteLength: Buffer.byteLength(bytes) }],
        manifestRelativePath: 'daemon.mjs',
      },
    });
    const state: PluginInstallationStateRevision = {
      t: 'happier_plugin_installations_v1',
      schemaVersion: 1,
      revisionId: 'state-current',
      createdAtMs: 1,
      plugins: {
        'acme.plugin': {
          enabled: true,
          trust: {
            pluginId: 'acme.plugin',
            distribution: { kind: 'localPath', canonicalPath: '/tmp/acme-plugin' },
            state: 'trusted',
            approvedAtMs: 1,
          },
          source: {
            distribution: { kind: 'localPath', canonicalPath: '/tmp/acme-plugin' },
          },
          updatePolicy: 'allowed',
          optionalAccess: [],
        },
      },
      rollbackRetention: [],
    };
    const installationState = await persistInstallationStateRevision({ paths, state });
    const coordinator = createPluginRegistryCommitCoordinator({
      paths,
      beforeReplace: async () => {
        await rm(join(paths.generationsDir, 'generation-current', 'daemon.mjs'));
      },
    });

    await expect(coordinator.commit({
      transactionId: 'tx-prepublication-bytes',
      baseRevision: 0,
      expectedCurrent: await readPluginRegistryCommitRecord(paths),
      buildNext: (current) => ({
        ...createNext(current!, 'tx-prepublication-bytes'),
        installationState,
        pluginOccurrenceIds: { 'acme.plugin': prepared.reference },
      }),
    })).rejects.toThrow(/manifest|required|missing/i);
    await expect(readPluginRegistryCommitRecord(paths)).resolves.toMatchObject({ revision: 0, transactionId: 'bootstrap' });
  });
});
