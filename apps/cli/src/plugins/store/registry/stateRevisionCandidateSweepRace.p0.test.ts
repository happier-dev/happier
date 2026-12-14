import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PluginManifestV2Schema } from '@happier-dev/protocol';
import { describe, expect, it } from 'vitest';

import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import {
  createLocalPathPluginDistributionIdentity,
  createPluginTrustRecord,
} from '../install/trustIdentity';
import { resolvePluginStorePaths } from '../paths';
import { PluginStateFileV1Schema } from '../state';
import { createEmptyPluginRegistryCommitRecord, readPluginRegistryCommitRecord } from './commitRecord';
import {
  createPluginRegistryStateStore,
  type PluginRegistryRuntimeLifecycle,
} from './currentState';
import * as generationStore from './generationStore';
import {
  cleanupUnreferencedPluginGenerations,
  persistInstallationStateRevision,
  prepareOwnedImmutablePluginGeneration,
  type PluginInstallationStateRevision,
} from './generationStore';

async function createInstallFixture(happyHomeDir: string, pluginId: string, version: string) {
  const pluginRoot = join(happyHomeDir, `author-${pluginId}-${version}`);
  const manifestPath = join(pluginRoot, '.happier-plugin', 'plugin.json');
  await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
  await writeFile(join(pluginRoot, 'daemon.mjs'), `export const version = ${JSON.stringify(version)};\n`, 'utf8');
  await writeFile(manifestPath, JSON.stringify({ id: pluginId, version }), 'utf8');
  const distribution = await createLocalPathPluginDistributionIdentity(pluginRoot);
  const trust = createPluginTrustRecord({ pluginId, distribution, approvedAtMs: 1 });
  const catalogRecord = PluginStateFileV1Schema.parse({
    t: 'happier_plugin_state_v1',
    schemaVersion: 1,
    plugins: {
      [pluginId]: {
        source: {
          kind: 'path',
          locator: pluginRoot,
          trustPolicy: 'local_trusted',
          installPolicy: 'link',
          resolvedPath: pluginRoot,
          manifestPath,
        },
        compatibility: { status: 'compatible', diagnostics: [] },
        install: { mode: 'link', manifestVersion: version, trust, updatePolicy: 'allowed' },
        state: { enabled: true },
      },
    },
  }).plugins[pluginId]!;
  return { pluginRoot, distribution, trust, catalogRecord };
}

function makeEmptyStateRevision(revisionId: string, createdAtMs: number): PluginInstallationStateRevision {
  return {
    t: 'happier_plugin_installations_v1',
    schemaVersion: 1,
    revisionId,
    createdAtMs,
    plugins: {},
    rollbackRetention: [],
    runtimeCatalog: {
      t: 'happier_plugin_state_v1',
      schemaVersion: 1,
      plugins: {},
    },
    retainedRuntimeCatalog: {},
  };
}

describe('plugin state-revision sweeper candidate lifecycle protection (P0)', () => {
  it('does not sweep a prepared candidate state revision before commit during store.install, and prunes the superseded revision after commit', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-p0-staterev-install-race-'));
    try {
      const pluginId = 'acme.deepsec.plugin';
      const fixture = await createInstallFixture(happyHomeDir, pluginId, '1.0.0');

      let observedCandidateRevisionId: string | null = null;
      let sweepTriggeredDuringPrepare = false;
      const runtimeLifecycle: PluginRegistryRuntimeLifecycle = Object.freeze({
        prepare: async (candidate) => {
          observedCandidateRevisionId = candidate.installationState.revisionId;
          // Drive the real concurrent reader/reconciler sweep right between
          // persistInstallationStateRevision and coordinator.commit (the exact
          // window triggered by registryRuntimeLifecycle / concurrent reads).
          if (!sweepTriggeredDuringPrepare) {
            sweepTriggeredDuringPrepare = true;
            await createPluginRegistryStateStore({ happyHomeDir }).initialize();
          }
          return Object.freeze({
            abort: async () => undefined,
            adopt: async () => undefined,
          });
        },
      });

      const store = createPluginRegistryStateStore({ happyHomeDir, runtimeLifecycle });
      await store.initialize();
      const initialCommit = await readPluginRegistryCommitRecord(store.paths);
      expect(initialCommit).not.toBeNull();
      const initialRevisionId = initialCommit!.installationState.revisionId;

      const preparedGeneration = await prepareOwnedImmutablePluginGeneration({
        paths: store.paths,
        pluginId,
        sourceRootPath: fixture.pluginRoot,
        manifestRelativePath: '.happier-plugin/plugin.json',
        distribution: fixture.distribution,
        updatePolicy: 'allowed',
        createdAtMs: 10,
      });

      let installResult;
      try {
        installResult = await store.install({
          pluginId,
          catalogRecord: fixture.catalogRecord,
          trust: fixture.trust,
          updatePolicy: 'allowed',
          optionalAccess: [],
          approvedAuthorityManifest: PluginManifestV2Schema.parse(
            createPluginManifestV2Fixture({ id: pluginId, version: '1.0.0' }),
          ),
          preparedGeneration,
        });
      } finally {
        await preparedGeneration.cleanup();
      }

      expect(sweepTriggeredDuringPrepare).toBe(true);
      expect(observedCandidateRevisionId).toBeTruthy();
      expect(installResult).toMatchObject({
        status: 'committed',
        record: {
          installationState: { revisionId: observedCandidateRevisionId },
        },
      });

      // After commit, the candidate revision is persisted and committed, while
      // the superseded bootstrap revision is pruned on reconciliation/sweep.
      await createPluginRegistryStateStore({ happyHomeDir }).initialize();
      const remainingRevisions = (await readdir(store.paths.stateRevisionsDir)).sort();
      expect(remainingRevisions).toEqual([observedCandidateRevisionId]);
      expect(remainingRevisions).not.toContain(initialRevisionId);
      await expect(
        access(join(store.paths.stateRevisionsDir, observedCandidateRevisionId!, 'plugin-installations.v1.json')),
      ).resolves.toBeUndefined();
    } finally {
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it('protects a prepared candidate state revision across store.update and prunes the prior revision once committed', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-p0-staterev-update-race-'));
    try {
      let observedCandidateRevisionId: string | null = null;
      let sweepTriggeredDuringUpdate = false;
      const runtimeLifecycle: PluginRegistryRuntimeLifecycle = Object.freeze({
        prepare: async (candidate) => {
          observedCandidateRevisionId = candidate.installationState.revisionId;
          if (!sweepTriggeredDuringUpdate) {
            sweepTriggeredDuringUpdate = true;
            await createPluginRegistryStateStore({ happyHomeDir }).initialize();
          }
          return Object.freeze({
            abort: async () => undefined,
            adopt: async () => undefined,
          });
        },
      });

      const store = createPluginRegistryStateStore({ happyHomeDir, runtimeLifecycle });
      await store.initialize();
      const initialCommit = await readPluginRegistryCommitRecord(store.paths);
      expect(initialCommit).not.toBeNull();
      const initialRevisionId = initialCommit!.installationState.revisionId;

      const updatedCatalog = await store.update((catalog) => catalog);
      expect(updatedCatalog.plugins).toEqual({});
      expect(sweepTriggeredDuringUpdate).toBe(true);
      expect(observedCandidateRevisionId).toBeTruthy();
      expect(observedCandidateRevisionId).not.toBe(initialRevisionId);

      const committedAfter = await readPluginRegistryCommitRecord(store.paths);
      expect(committedAfter?.installationState.revisionId).toBe(observedCandidateRevisionId);

      await createPluginRegistryStateStore({ happyHomeDir }).initialize();
      const remainingRevisions = (await readdir(store.paths.stateRevisionsDir)).sort();
      expect(remainingRevisions).toEqual([observedCandidateRevisionId]);
    } finally {
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it('releases candidate custody on abandonment so the next sweep prunes the abandoned state revision with zero leak', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-p0-staterev-abandon-'));
    try {
      const pluginId = 'acme.deepsec.abandon';
      const fixture = await createInstallFixture(happyHomeDir, pluginId, '1.0.0');

      let abandonedCandidateRevisionId: string | null = null;
      let candidatePresentDuringInFlightSweep = false;
      const runtimeLifecycle: PluginRegistryRuntimeLifecycle = Object.freeze({
        prepare: async (candidate) => {
          abandonedCandidateRevisionId = candidate.installationState.revisionId;
          // While live in-flight, a concurrent sweep MUST NOT delete the candidate.
          await createPluginRegistryStateStore({ happyHomeDir }).initialize();
          await access(
            join(
              resolvePluginStorePaths({ happyHomeDir }).stateRevisionsDir,
              abandonedCandidateRevisionId,
              'plugin-installations.v1.json',
            ),
          );
          candidatePresentDuringInFlightSweep = true;
          throw new Error('simulated pre-commit activation failure');
        },
      });

      const store = createPluginRegistryStateStore({ happyHomeDir, runtimeLifecycle });
      await store.initialize();
      const initialCommit = await readPluginRegistryCommitRecord(store.paths);
      expect(initialCommit).not.toBeNull();
      const initialRevisionId = initialCommit!.installationState.revisionId;

      const preparedGeneration = await prepareOwnedImmutablePluginGeneration({
        paths: store.paths,
        pluginId,
        sourceRootPath: fixture.pluginRoot,
        manifestRelativePath: '.happier-plugin/plugin.json',
        distribution: fixture.distribution,
        updatePolicy: 'allowed',
        createdAtMs: 20,
      });

      try {
        await expect(store.install({
          pluginId,
          catalogRecord: fixture.catalogRecord,
          trust: fixture.trust,
          updatePolicy: 'allowed',
          optionalAccess: [],
          approvedAuthorityManifest: PluginManifestV2Schema.parse(
            createPluginManifestV2Fixture({ id: pluginId, version: '1.0.0' }),
          ),
          preparedGeneration,
        })).rejects.toThrow('simulated pre-commit activation failure');
      } finally {
        await preparedGeneration.cleanup();
      }

      expect(candidatePresentDuringInFlightSweep).toBe(true);
      expect(abandonedCandidateRevisionId).toBeTruthy();

      // After abandonment releases custody in finally, the next sweep MUST prune
      // the abandoned candidate directory so no state-revision leak occurs.
      await createPluginRegistryStateStore({ happyHomeDir }).initialize();
      const remainingRevisions = (await readdir(store.paths.stateRevisionsDir)).sort();
      expect(remainingRevisions).toEqual([initialRevisionId]);
      expect(remainingRevisions).not.toContain(abandonedCandidateRevisionId);
    } finally {
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it('re-checks candidate custody inside withCommitFence even if the candidate is retained after stateRevisionsDir enumeration', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-p0-staterev-infence-'));
    try {
      const paths = resolvePluginStorePaths({ happyHomeDir });
      await mkdir(paths.stateRevisionsDir, { recursive: true });
      await mkdir(paths.generationsDir, { recursive: true });

      const currentState = makeEmptyStateRevision('state-current', 1_000);
      await persistInstallationStateRevision({ paths, state: currentState });
      await persistInstallationStateRevision({
        paths,
        state: makeEmptyStateRevision('state-obsolete', 1_001),
      });
      await persistInstallationStateRevision({
        paths,
        state: makeEmptyStateRevision('state-candidate', 1_002),
      });

      const baseCommit = createEmptyPluginRegistryCommitRecord({
        transactionId: 'tx-current',
        createdAtMs: 1_000,
        creatorPid: process.pid,
        creatorInstanceId: 'inst-infence',
      });
      const commit = { ...baseCommit, installationState: { revisionId: 'state-current' } };

      const retainFn = (generationStore as Readonly<{
        retainProcessLocalPreparedInstallationStateRevision?: (
          paths: ReturnType<typeof resolvePluginStorePaths>,
          revisionId: string,
        ) => Readonly<{ release(): void }>;
      }>).retainProcessLocalPreparedInstallationStateRevision;
      expect(typeof retainFn).toBe('function');

      const inFenceCustody: { current: Readonly<{ release(): void }> | null } = { current: null };
      try {
        await cleanupUnreferencedPluginGenerations({
          paths,
          commit,
          state: currentState,
          isCommitCurrent: async () => true,
          withCommitFence: async (operation) => {
            // Retain AFTER readdir(stateRevisionsDir) has already enumerated
            // 'state-candidate' into obsoleteRevisionIds, right as the sweep
            // enters the commit fence.
            inFenceCustody.current = retainFn!(paths, 'state-candidate');
            return await operation();
          },
        });

        const dirsWhileRetained = (await readdir(paths.stateRevisionsDir)).sort();
        expect(dirsWhileRetained).toEqual(['state-candidate', 'state-current']);
        await expect(
          access(join(paths.stateRevisionsDir, 'state-candidate', 'plugin-installations.v1.json')),
        ).resolves.toBeUndefined();
      } finally {
        inFenceCustody.current?.release();
      }

      // Once released, the next sweep prunes the now-unreferenced revision.
      await cleanupUnreferencedPluginGenerations({
        paths,
        commit,
        state: currentState,
        isCommitCurrent: async () => true,
      });
      const dirsAfterRelease = (await readdir(paths.stateRevisionsDir)).sort();
      expect(dirsAfterRelease).toEqual(['state-current']);
    } finally {
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });
});
