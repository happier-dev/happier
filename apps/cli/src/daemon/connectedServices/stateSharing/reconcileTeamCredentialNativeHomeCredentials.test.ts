import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { normalizeMaterializationKeyForPath } from '../materialize/normalizeMaterializationKeyForPath';
import { readConnectedServiceStateSharingManifest, writeConnectedServiceStateSharingManifest } from './connectedServiceStateSharingManifest';
import { createTeamCredentialNativeHomeCredentialReconciler } from './reconcileTeamCredentialNativeHomeCredentials';

const agentId = 'happier.agent.muse/muse';
const deliveredAuth = '{"access_token":"dummy-access","api_key":"dummy-member-key"}';
const delivery = { teamId: 'team-1', resourceId: 'share-1', credentialPaths: ['muse/auth.json'],
};

async function createHome(baseDir: string, key: string, storedAgentId = agentId) {
  const home = join(baseDir, normalizeMaterializationKeyForPath(key), storedAgentId);
  await mkdir(join(home, 'muse'), { recursive: true });
  await writeFile(join(home, 'muse', 'auth.json'), deliveredAuth);
  await writeFile(join(home, 'muse', 'settings.json'), 'member settings');
  await writeFile(join(home, 'request-auth.json'), 'neighbor capability');
  await writeFile(join(home, 'rollout.jsonl'), 'native Session state');
  await writeConnectedServiceStateSharingManifest(home, {
    v: 1, requestedStateMode: 'isolated', effectiveStateMode: 'isolated', lastSyncAtMs: 0,
    configEntries: ['muse/settings.json'], stateEntries: [], sessionFileMappings: [], diagnostics: [],
    teamCredentialDeliveries: [delivery],
  });
  return home;
}

function catalog(state: 'current' | 'stale' | 'source_unavailable') {
  return TeamCredentialResourceCatalogEntryV1Schema.parse({ id: delivery.resourceId, teamId: delivery.teamId,
    sourceOwnerDisplayName: null, displayName: null, resourceRevision: 1,
    readiness: { kind: state === 'source_unavailable' ? state : 'available' },
    recoveryAction: state === 'source_unavailable' ? 'source_owner_action' : null,
    mayBroker: false, mayReceiveDirect: state !== 'source_unavailable',
    directMaterialState: state === 'source_unavailable' ? 'revoked' : state,
    sessionUsePolicy: null, providerModels: [], connectedServiceSelections: [], sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.muse', localId: 'muse-account' } },
  });
}

describe('reconcileTeamCredentialNativeHomeCredentials', () => {
  it('coalesces overlapping withdrawal wakes into one fresh pass', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-native-withdraw-burst-'));
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    try {
      const home = await createHome(baseDir, 'csm_session');
      let reads = 0;
      let withdrawn = false;
      const reconcile = createTeamCredentialNativeHomeCredentialReconciler({
        baseDir,
        homeDomainAction: async () => {
          reads++;
          if (reads === 1) {
            started.resolve();
            await release.promise;
          }
          return { resources: withdrawn ? [] : [catalog('current')], nextCursor: null };
        },
      });
      const first = reconcile();
      await started.promise;
      const wakes = Array.from({ length: 32 }, reconcile);
      release.resolve();
      await Promise.all([first, ...wakes]);
      expect(reads).toBe(2);
      withdrawn = true;
      await reconcile();
      await expect(stat(join(home, 'muse/auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      release.resolve();
      await rm(baseDir, { recursive: true, force: true });
    }
  });

  it('on the next natural reconcile removes only exact delivered credential files from Session and Run homes', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-native-withdraw-'));
    try {
      const session = await createHome(baseDir, 'csm_session');
      const run = await createHome(baseDir, 'run-1');
      const foreign = await createHome(join(baseDir, 'requester-accounts', 'foreign-account'), 'csm_foreign');
      let withdrawn = false;
      let reads = 0;
      const reconcile = createTeamCredentialNativeHomeCredentialReconciler({ baseDir,
        homeDomainAction: async request => {
          expect(request.actionId).toBe('teams.credentials.entitled.list');
          reads++;
          return { resources: withdrawn ? [] : [catalog('current')], nextCursor: null };
        },
      });
      await reconcile();
      expect(reads).toBe(1); // One resource read shared by both real homes.
      await expect(readFile(join(session, 'muse/auth.json'), 'utf8')).resolves.toContain('dummy-member-key');
      withdrawn = true;
      await reconcile();
      expect(reads).toBe(2);
      for (const home of [session, run]) {
        await expect(stat(join(home, 'muse/auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await readFile(join(home, 'muse/settings.json'), 'utf8')).toBe('member settings');
        expect(await readFile(join(home, 'request-auth.json'), 'utf8')).toBe('neighbor capability');
        expect(await readFile(join(home, 'rollout.jsonl'), 'utf8')).toBe('native Session state');
        expect((await readConnectedServiceStateSharingManifest(home)).teamCredentialDeliveries).toEqual([]);
      }
      await expect(stat(join(foreign, 'muse/auth.json'))).resolves.toBeTruthy();
      await reconcile();
      expect(reads).toBe(2); // Withdrawn entries are gone; no recurring resource reads.
    } finally { await rm(baseDir, { recursive: true, force: true }); }
  });

  it('cleans a recorded delivery after its Agent plugin is uninstalled', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-native-uninstalled-'));
    try {
      const home = await createHome(baseDir, 'csm_uninstalled');
      const routingHome = await createHome(baseDir, 'run-uninstalled', 'muse');
      const nestedState = await createHome(join(home, 'muse/native-state'), 'nested', 'muse');
      await createTeamCredentialNativeHomeCredentialReconciler({ baseDir, homeDomainAction: async () => ({ resources: [], nextCursor: null }) })();
      for (const storedHome of [home, routingHome]) {
        await expect(stat(join(storedHome, 'muse/auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await readFile(join(storedHome, 'muse/settings.json'), 'utf8')).toBe('member settings');
      }
      await expect(stat(join(nestedState, 'muse/auth.json'))).resolves.toBeTruthy();
    } finally { await rm(baseDir, { recursive: true, force: true }); }
  });

  it('removes delivered credentials when Home positively withdraws direct entitlement', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-native-unentitled-'));
    try {
      const home = await createHome(baseDir, 'csm_session');
      await createTeamCredentialNativeHomeCredentialReconciler({ baseDir, homeDomainAction: async () => ({
        resources: [{ ...catalog('current'), mayReceiveDirect: false, directMaterialState: 'revoked' }], nextCursor: null,
      }) })();
      await expect(stat(join(home, 'muse/auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(join(home, 'muse/settings.json'), 'utf8')).toBe('member settings');
    } finally { await rm(baseDir, { recursive: true, force: true }); }
  });

  it('removes a former member\'s delivered file and still checks the other Teams of the same home', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-native-former-member-'));
    try {
      const home = await createHome(baseDir, 'csm_session');
      const current = { teamId: 'team-2', resourceId: 'share-2', credentialPaths: ['muse/other.json'] };
      await writeFile(join(home, 'muse', 'other.json'), deliveredAuth);
      const manifest = await readConnectedServiceStateSharingManifest(home);
      await writeConnectedServiceStateSharingManifest(home, { ...manifest, teamCredentialDeliveries: [delivery, current] });
      await createTeamCredentialNativeHomeCredentialReconciler({ baseDir, homeDomainAction: async request =>
        (request.input as { teamId: string }).teamId === delivery.teamId
          // The Home's answer once the person is no longer in the Team.
          ? { ok: false, errorCode: 'not_found_or_not_visible', error: 'not_found_or_not_visible' }
          : { resources: [{ ...catalog('current'), id: current.resourceId, teamId: current.teamId }], nextCursor: null },
      })();
      await expect(stat(join(home, 'muse/auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(stat(join(home, 'muse/other.json'))).resolves.toBeTruthy();
      expect((await readConnectedServiceStateSharingManifest(home)).teamCredentialDeliveries).toEqual([current]);
    } finally { await rm(baseDir, { recursive: true, force: true }); }
  });

  it.each(['transport', 'not_found', 'source_unavailable', 'stale'] as const)('retains delivered credentials on %s rather than interpreting uncertainty as withdrawal', async state => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-native-unavailable-'));
    try {
      const home = await createHome(baseDir, 'csm_session');
      const reconcile = createTeamCredentialNativeHomeCredentialReconciler({ baseDir,
        homeDomainAction: async () => {
          if (state === 'transport' || state === 'not_found') throw Object.assign(new Error('Home transport unavailable'), { status: state === 'not_found' ? 404 : 503 });
          return { resources: [catalog(state)], nextCursor: null };
        },
      });
      const operation = reconcile();
      if (state === 'transport' || state === 'not_found') await expect(operation).rejects.toThrow();
      else await operation;
      await expect(stat(join(home, 'muse/auth.json'))).resolves.toBeTruthy();
      expect((await readConnectedServiceStateSharingManifest(home)).teamCredentialDeliveries).toEqual([delivery]);
    } finally { await rm(baseDir, { recursive: true, force: true }); }
  });

  it('overlaps independent top-level and nested homes under reverse-order completion with deduplicated RPC counts and boundary containment', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-native-withdraw-overlap-'));
    try {
      const createCustomHome = async (params: Readonly<{
        rootDir?: string;
        key: string;
        storedAgentId: string;
        deliveries: readonly Readonly<{
          teamId: string;
          resourceId: string;
          credentialPaths: readonly string[];
        }>[];
      }>) => {
        const home = join(params.rootDir ?? baseDir, normalizeMaterializationKeyForPath(params.key), params.storedAgentId);
        await mkdir(join(home, 'muse'), { recursive: true });
        for (const item of params.deliveries) {
          for (const relPath of item.credentialPaths) {
            await writeFile(join(home, relPath), deliveredAuth);
          }
        }
        await writeFile(join(home, 'muse', 'settings.json'), 'member settings');
        await writeConnectedServiceStateSharingManifest(home, {
          v: 1,
          requestedStateMode: 'isolated',
          effectiveStateMode: 'isolated',
          lastSyncAtMs: 0,
          configEntries: ['muse/settings.json'],
          stateEntries: [],
          sessionFileMappings: [],
          diagnostics: [],
          teamCredentialDeliveries: params.deliveries.map(item => ({
            teamId: item.teamId,
            resourceId: item.resourceId,
            credentialPaths: [...item.credentialPaths],
          })),
        });
        return home;
      };

      const sortedTopKeys = ['run-top-0', 'run-top-1', 'run-top-2', 'run-top-3']
        .sort((left, right) => normalizeMaterializationKeyForPath(left).localeCompare(normalizeMaterializationKeyForPath(right)));
      const sortedNestedKeys = ['csm_nested_0', 'csm_nested_1', 'csm_nested_2', 'csm_nested_3']
        .sort((left, right) => normalizeMaterializationKeyForPath(left).localeCompare(normalizeMaterializationKeyForPath(right)));

      const topResourceIds = sortedTopKeys.map((_, index) => `share-top-${index}`);
      const nestedResourceIds = sortedNestedKeys.map((_, index) => `share-nested-${index}`);
      const sharedResourceId = 'share-shared-retained';

      const withdrawnHomes: string[] = [];
      const retainedHomes: string[] = [];

      for (let index = 0; index < sortedTopKeys.length; index += 1) {
        withdrawnHomes.push(await createCustomHome({
          key: sortedTopKeys[index]!,
          storedAgentId: 'muse',
          deliveries: [{ teamId: 'team-1', resourceId: topResourceIds[index]!, credentialPaths: ['muse/auth.json'] }],
        }));
      }
      for (let index = 0; index < sortedNestedKeys.length; index += 1) {
        withdrawnHomes.push(await createCustomHome({
          key: sortedNestedKeys[index]!,
          storedAgentId: agentId,
          deliveries: [{ teamId: 'team-1', resourceId: nestedResourceIds[index]!, credentialPaths: ['muse/auth.json'] }],
        }));
      }
      for (const sharedKey of ['csm_shared_a', 'csm_shared_b']) {
        retainedHomes.push(await createCustomHome({
          key: sharedKey,
          storedAgentId: agentId,
          deliveries: [{ teamId: 'team-1', resourceId: sharedResourceId, credentialPaths: ['muse/auth.json'] }],
        }));
      }

      const nestedState = await createCustomHome({
        rootDir: join(withdrawnHomes[0]!, 'muse/native-state'),
        key: 'nested',
        storedAgentId: 'muse',
        deliveries: [{ teamId: 'team-1', resourceId: topResourceIds[0]!, credentialPaths: ['muse/auth.json'] }],
      });
      const foreignHome = await createCustomHome({
        rootDir: join(baseDir, 'requester-accounts', 'foreign-account'),
        key: 'csm_foreign',
        storedAgentId: agentId,
        deliveries: [{ teamId: 'team-1', resourceId: topResourceIds[0]!, credentialPaths: ['muse/auth.json'] }],
      });

      const topGates = new Map(topResourceIds.map(id => [id, Promise.withResolvers<void>()]));
      const nestedOrder = [...nestedResourceIds, sharedResourceId];
      const nestedGates = new Map(nestedOrder.map(id => [id, Promise.withResolvers<void>()]));
      const topFallbackTimers: ReturnType<typeof setTimeout>[] = [];
      const nestedFallbackTimers: ReturnType<typeof setTimeout>[] = [];
      const topCompletionOrder: string[] = [];
      const seenResources = new Set<string>();
      let totalCalls = 0;
      let topActive = 0;
      let topPeak = 0;
      let topArrived = 0;
      let topReleased = false;
      let nestedActive = 0;
      let nestedPeak = 0;
      let nestedArrived = 0;
      let nestedReleased = false;

      const reconcile = createTeamCredentialNativeHomeCredentialReconciler({
        baseDir,
        homeDomainAction: async request => {
          const resourceId = String((request.input as { resourceId?: string } | undefined)?.resourceId ?? '');
          totalCalls += 1;
          seenResources.add(resourceId);

          if (topGates.has(resourceId)) {
            topActive += 1;
            topPeak = Math.max(topPeak, topActive);
            topArrived += 1;
            const gate = topGates.get(resourceId)!;
            const timer = setTimeout(() => { gate.resolve(); }, 25);
            topFallbackTimers.push(timer);
            if (topArrived === topResourceIds.length && !topReleased) {
              topReleased = true;
              for (const t of topFallbackTimers) clearTimeout(t);
              void (async () => {
                for (let idx = topResourceIds.length - 1; idx >= 0; idx -= 1) {
                  topGates.get(topResourceIds[idx]!)!.resolve();
                  await Promise.resolve();
                  await Promise.resolve();
                }
              })();
            }
            try {
              await gate.promise;
              topCompletionOrder.push(resourceId);
              return { resources: [], nextCursor: null };
            } finally {
              clearTimeout(timer);
              topActive -= 1;
            }
          }

          nestedActive += 1;
          nestedPeak = Math.max(nestedPeak, nestedActive);
          nestedArrived += 1;
          const gate = nestedGates.get(resourceId)!;
          const timer = setTimeout(() => { gate.resolve(); }, 25);
          nestedFallbackTimers.push(timer);
          if (nestedArrived === nestedOrder.length && !nestedReleased) {
            nestedReleased = true;
            for (const t of nestedFallbackTimers) clearTimeout(t);
            void (async () => {
              for (let idx = nestedOrder.length - 1; idx >= 0; idx -= 1) {
                nestedGates.get(nestedOrder[idx]!)!.resolve();
                await Promise.resolve();
                await Promise.resolve();
              }
            })();
          }
          try {
            await gate.promise;
            if (resourceId === sharedResourceId) {
              return {
                resources: [{ ...catalog('current'), id: sharedResourceId }],
                nextCursor: null,
              };
            }
            return { resources: [], nextCursor: null };
          } finally {
            clearTimeout(timer);
            nestedActive -= 1;
          }
        },
      });

      await reconcile();

      expect(totalCalls).toBe(9);
      expect(seenResources.size).toBe(9);
      expect(topActive).toBe(0);
      expect(nestedActive).toBe(0);
      expect(topPeak).toBe(4);
      expect(nestedPeak).toBe(5);
      expect(topCompletionOrder).toEqual(['share-top-3', 'share-top-2', 'share-top-1', 'share-top-0']);

      for (const home of withdrawnHomes) {
        await expect(stat(join(home, 'muse/auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await readFile(join(home, 'muse/settings.json'), 'utf8')).toBe('member settings');
        expect((await readConnectedServiceStateSharingManifest(home)).teamCredentialDeliveries).toEqual([]);
      }
      for (const home of retainedHomes) {
        await expect(readFile(join(home, 'muse/auth.json'), 'utf8')).resolves.toContain('dummy-member-key');
      }
      await expect(stat(join(nestedState, 'muse/auth.json'))).resolves.toBeTruthy();
      await expect(stat(join(foreignHome, 'muse/auth.json'))).resolves.toBeTruthy();
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  });

  it('overlaps multiple deliveries within one home under reverse-order completion while preserving exact retained manifest order', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-native-withdraw-multi-order-'));
    try {
      const deliveries = Array.from({ length: 6 }, (_, index) => ({
        teamId: 'team-1',
        resourceId: `share-multi-${index}`,
        credentialPaths: [`muse/auth-${index}.json`],
      }));
      const home = join(baseDir, normalizeMaterializationKeyForPath('csm_multi_order'), 'muse');
      await mkdir(join(home, 'muse'), { recursive: true });
      for (const item of deliveries) {
        await writeFile(join(home, item.credentialPaths[0]!), deliveredAuth);
      }
      await writeFile(join(home, 'muse', 'settings.json'), 'member settings');
      await writeConnectedServiceStateSharingManifest(home, {
        v: 1,
        requestedStateMode: 'isolated',
        effectiveStateMode: 'isolated',
        lastSyncAtMs: 0,
        configEntries: ['muse/settings.json'],
        stateEntries: [],
        sessionFileMappings: [],
        diagnostics: [],
        teamCredentialDeliveries: deliveries,
      });

      const gates = Array.from({ length: deliveries.length }, () => Promise.withResolvers<void>());
      const fallbackTimers: ReturnType<typeof setTimeout>[] = [];
      const completionOrder: number[] = [];
      let calls = 0;
      let active = 0;
      let peak = 0;
      let arrived = 0;
      let released = false;

      const reconcile = createTeamCredentialNativeHomeCredentialReconciler({
        baseDir,
        homeDomainAction: async request => {
          const resourceId = String((request.input as { resourceId?: string } | undefined)?.resourceId ?? '');
          const index = Number(resourceId.replace('share-multi-', ''));
          calls += 1;
          active += 1;
          peak = Math.max(peak, active);
          arrived += 1;
          const gate = gates[index]!;
          const timer = setTimeout(() => { gate.resolve(); }, 25);
          fallbackTimers.push(timer);
          if (arrived === deliveries.length && !released) {
            released = true;
            for (const t of fallbackTimers) clearTimeout(t);
            void (async () => {
              for (let idx = deliveries.length - 1; idx >= 0; idx -= 1) {
                gates[idx]!.resolve();
                await Promise.resolve();
                await Promise.resolve();
              }
            })();
          }
          try {
            await gate.promise;
            completionOrder.push(index);
            if (index % 2 === 0) {
              return { resources: [{ ...catalog('current'), id: resourceId }], nextCursor: null };
            }
            return { resources: [], nextCursor: null };
          } finally {
            clearTimeout(timer);
            active -= 1;
          }
        },
      });

      await reconcile();

      expect(calls).toBe(6);
      expect(active).toBe(0);
      expect(peak).toBe(6);
      expect(completionOrder).toEqual([5, 4, 3, 2, 1, 0]);
      for (let index = 0; index < deliveries.length; index += 1) {
        const filePath = join(home, deliveries[index]!.credentialPaths[0]!);
        if (index % 2 === 0) {
          await expect(stat(filePath)).resolves.toBeTruthy();
        } else {
          await expect(stat(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
        }
      }
      expect(
        (await readConnectedServiceStateSharingManifest(home)).teamCredentialDeliveries?.map(item => item.resourceId),
      ).toEqual(['share-multi-0', 'share-multi-2', 'share-multi-4']);
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  });

  it('settles all overlapping delivery checks and fails deterministically in declaration order without deleting any file on partial failure', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-native-withdraw-partial-delivery-'));
    try {
      const deliveries = Array.from({ length: 6 }, (_, index) => ({
        teamId: 'team-1',
        resourceId: `share-fail-${index}`,
        credentialPaths: [`muse/auth-${index}.json`],
      }));
      const home = join(baseDir, normalizeMaterializationKeyForPath('csm_partial_delivery'), 'muse');
      await mkdir(join(home, 'muse'), { recursive: true });
      for (const item of deliveries) {
        await writeFile(join(home, item.credentialPaths[0]!), deliveredAuth);
      }
      await writeFile(join(home, 'muse', 'settings.json'), 'member settings');
      await writeConnectedServiceStateSharingManifest(home, {
        v: 1,
        requestedStateMode: 'isolated',
        effectiveStateMode: 'isolated',
        lastSyncAtMs: 0,
        configEntries: ['muse/settings.json'],
        stateEntries: [],
        sessionFileMappings: [],
        diagnostics: [],
        teamCredentialDeliveries: deliveries,
      });

      const gates = Array.from({ length: deliveries.length }, () => Promise.withResolvers<void>());
      const fallbackTimers: ReturnType<typeof setTimeout>[] = [];
      let calls = 0;
      let active = 0;
      let peak = 0;
      let arrived = 0;
      let scheduled = false;

      const reconcile = createTeamCredentialNativeHomeCredentialReconciler({
        baseDir,
        homeDomainAction: async request => {
          const resourceId = String((request.input as { resourceId?: string } | undefined)?.resourceId ?? '');
          const index = Number(resourceId.replace('share-fail-', ''));
          calls += 1;
          active += 1;
          peak = Math.max(peak, active);
          arrived += 1;
          const gate = gates[index]!;
          const timer = setTimeout(() => {
            if (index === 0) {
              gate.reject(Object.assign(new Error('broker down'), { code: 'broker_unavailable' }));
            } else if (index === 3) {
              gate.reject(Object.assign(new Error('transport down'), { status: 503 }));
            } else {
              gate.resolve();
            }
          }, 25);
          fallbackTimers.push(timer);
          if (arrived === deliveries.length && !scheduled) {
            scheduled = true;
            for (const t of fallbackTimers) clearTimeout(t);
            gates[3]!.reject(Object.assign(new Error('transport down'), { status: 503 }));
            gates[1]!.resolve();
            gates[2]!.resolve();
            gates[4]!.resolve();
            gates[5]!.resolve();
            setTimeout(() => {
              gates[0]!.reject(Object.assign(new Error('broker down'), { code: 'broker_unavailable' }));
            }, 15);
          }
          try {
            await gate.promise;
            return { resources: [], nextCursor: null };
          } finally {
            clearTimeout(timer);
            active -= 1;
          }
        },
      });

      let caught: unknown;
      try {
        await reconcile();
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(AggregateError);
      const errors = (caught as AggregateError).errors as Array<{ code?: string }>;
      expect(errors).toHaveLength(1);
      expect(errors[0]?.code).toBe('broker_unavailable');
      expect(calls).toBe(6);
      expect(active).toBe(0);
      expect(peak).toBe(6);

      for (const item of deliveries) {
        await expect(stat(join(home, item.credentialPaths[0]!))).resolves.toBeTruthy();
      }
      expect((await readConnectedServiceStateSharingManifest(home)).teamCredentialDeliveries).toEqual(deliveries);
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  });

  it('preserves deterministic sorted AggregateError order across independent homes under out-of-order partial failure while completing healthy siblings', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-native-withdraw-home-errors-'));
    try {
      const sortedErrKeys = ['run-err-a', 'run-err-b', 'run-err-c', 'run-err-d']
        .sort((left, right) => normalizeMaterializationKeyForPath(left).localeCompare(normalizeMaterializationKeyForPath(right)));
      const homes: string[] = [];
      for (let index = 0; index < sortedErrKeys.length; index += 1) {
        const home = join(baseDir, normalizeMaterializationKeyForPath(sortedErrKeys[index]!), 'muse');
        await mkdir(join(home, 'muse'), { recursive: true });
        await writeFile(join(home, 'muse', 'auth.json'), deliveredAuth);
        await writeFile(join(home, 'muse', 'settings.json'), 'member settings');
        await writeConnectedServiceStateSharingManifest(home, {
          v: 1,
          requestedStateMode: 'isolated',
          effectiveStateMode: 'isolated',
          lastSyncAtMs: 0,
          configEntries: ['muse/settings.json'],
          stateEntries: [],
          sessionFileMappings: [],
          diagnostics: [],
          teamCredentialDeliveries: [{
            teamId: 'team-1',
            resourceId: `share-err-${index}`,
            credentialPaths: ['muse/auth.json'],
          }],
        });
        homes.push(home);
      }

      const gates = Array.from({ length: homes.length }, () => Promise.withResolvers<void>());
      const fallbackTimers: ReturnType<typeof setTimeout>[] = [];
      let calls = 0;
      let active = 0;
      let peak = 0;
      let arrived = 0;
      let scheduled = false;

      const reconcile = createTeamCredentialNativeHomeCredentialReconciler({
        baseDir,
        homeDomainAction: async request => {
          const resourceId = String((request.input as { resourceId?: string } | undefined)?.resourceId ?? '');
          const index = Number(resourceId.replace('share-err-', ''));
          calls += 1;
          active += 1;
          peak = Math.max(peak, active);
          arrived += 1;
          const gate = gates[index]!;
          const timer = setTimeout(() => {
            if (index === 0) {
              gate.reject(Object.assign(new Error('broker down'), { code: 'broker_unavailable' }));
            } else if (index === 3) {
              gate.reject(Object.assign(new Error('transport down'), { status: 503 }));
            } else {
              gate.resolve();
            }
          }, 25);
          fallbackTimers.push(timer);
          if (arrived === homes.length && !scheduled) {
            scheduled = true;
            for (const t of fallbackTimers) clearTimeout(t);
            gates[3]!.reject(Object.assign(new Error('transport down'), { status: 503 }));
            gates[1]!.resolve();
            gates[2]!.resolve();
            setTimeout(() => {
              gates[0]!.reject(Object.assign(new Error('broker down'), { code: 'broker_unavailable' }));
            }, 15);
          }
          try {
            await gate.promise;
            return { resources: [], nextCursor: null };
          } finally {
            clearTimeout(timer);
            active -= 1;
          }
        },
      });

      let caught: unknown;
      try {
        await reconcile();
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(AggregateError);
      const errorCodes = ((caught as AggregateError).errors as Array<{ code?: string }>).map(error => error.code);
      expect(errorCodes).toEqual(['broker_unavailable', 'provider_catalog_unavailable']);
      expect(calls).toBe(4);
      expect(active).toBe(0);
      expect(peak).toBe(4);

      await expect(stat(join(homes[0]!, 'muse/auth.json'))).resolves.toBeTruthy();
      await expect(stat(join(homes[1]!, 'muse/auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(stat(join(homes[2]!, 'muse/auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(stat(join(homes[3]!, 'muse/auth.json'))).resolves.toBeTruthy();
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  });

  it('honors pre-aborted and mid-flight AbortSignal cancellation across overlapping Home RPCs with zero premature deletions', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-native-withdraw-abort-'));
    try {
      const topHomes: string[] = [];
      const nestedHomes: string[] = [];
      for (let index = 0; index < 4; index += 1) {
        const home = join(baseDir, normalizeMaterializationKeyForPath(`run-abort-${index}`), 'muse');
        await mkdir(join(home, 'muse'), { recursive: true });
        await writeFile(join(home, 'muse', 'auth.json'), deliveredAuth);
        await writeFile(join(home, 'muse', 'settings.json'), 'member settings');
        await writeConnectedServiceStateSharingManifest(home, {
          v: 1,
          requestedStateMode: 'isolated',
          effectiveStateMode: 'isolated',
          lastSyncAtMs: 0,
          configEntries: ['muse/settings.json'],
          stateEntries: [],
          sessionFileMappings: [],
          diagnostics: [],
          teamCredentialDeliveries: [{
            teamId: 'team-1',
            resourceId: `share-abort-top-${index}`,
            credentialPaths: ['muse/auth.json'],
          }],
        });
        topHomes.push(home);
      }
      for (let index = 0; index < 2; index += 1) {
        const home = join(baseDir, normalizeMaterializationKeyForPath(`csm_abort_nested_${index}`), agentId);
        await mkdir(join(home, 'muse'), { recursive: true });
        await writeFile(join(home, 'muse', 'auth.json'), deliveredAuth);
        await writeFile(join(home, 'muse', 'settings.json'), 'member settings');
        await writeConnectedServiceStateSharingManifest(home, {
          v: 1,
          requestedStateMode: 'isolated',
          effectiveStateMode: 'isolated',
          lastSyncAtMs: 0,
          configEntries: ['muse/settings.json'],
          stateEntries: [],
          sessionFileMappings: [],
          diagnostics: [],
          teamCredentialDeliveries: [{
            teamId: 'team-1',
            resourceId: `share-abort-nested-${index}`,
            credentialPaths: ['muse/auth.json'],
          }],
        });
        nestedHomes.push(home);
      }

      // Pre-aborted signal must fail fast with zero RPC calls and zero deletions.
      const preController = new AbortController();
      preController.abort(new Error('pre-aborted'));
      let preCalls = 0;
      const preReconcile = createTeamCredentialNativeHomeCredentialReconciler({
        baseDir,
        signal: preController.signal,
        homeDomainAction: async () => {
          preCalls += 1;
          return { resources: [], nextCursor: null };
        },
      });
      await expect(preReconcile()).rejects.toThrow('pre-aborted');
      expect(preCalls).toBe(0);

      // Mid-flight signal must cancel all overlapping top-level RPCs cleanly and never start nested phase.
      const midController = new AbortController();
      let active = 0;
      let peak = 0;
      let arrived = 0;
      let abortedObservers = 0;
      let nestedCalls = 0;
      let abortFallbackTimer: ReturnType<typeof setTimeout> | undefined;

      const midReconcile = createTeamCredentialNativeHomeCredentialReconciler({
        baseDir,
        signal: midController.signal,
        homeDomainAction: async request => {
          const resourceId = String((request.input as { resourceId?: string } | undefined)?.resourceId ?? '');
          if (resourceId.startsWith('share-abort-nested-')) {
            nestedCalls += 1;
          }
          active += 1;
          peak = Math.max(peak, active);
          arrived += 1;
          if (arrived === 1 && abortFallbackTimer === undefined) {
            abortFallbackTimer = setTimeout(() => {
              if (!midController.signal.aborted) midController.abort(new Error('mid-flight-cancel'));
            }, 25);
          }
          if (arrived === topHomes.length) {
            if (abortFallbackTimer !== undefined) clearTimeout(abortFallbackTimer);
            queueMicrotask(() => {
              if (!midController.signal.aborted) midController.abort(new Error('mid-flight-cancel'));
            });
          }
          try {
            await new Promise<void>((_, reject) => {
              const signal = request.signal;
              const onAbort = () => {
                abortedObservers += 1;
                reject(signal?.reason ?? new Error('aborted'));
              };
              if (signal?.aborted) {
                onAbort();
                return;
              }
              signal?.addEventListener('abort', onAbort, { once: true });
            });
            return { resources: [], nextCursor: null };
          } finally {
            active -= 1;
          }
        },
      });

      let caught: unknown;
      try {
        await midReconcile();
      } catch (error) {
        caught = error;
      } finally {
        if (abortFallbackTimer !== undefined) clearTimeout(abortFallbackTimer);
      }

      expect(caught).not.toBeInstanceOf(AggregateError);
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toBe('mid-flight-cancel');
      expect(peak).toBe(4);
      expect(abortedObservers).toBe(4);
      expect(active).toBe(0);
      expect(nestedCalls).toBe(0);
      for (const home of [...topHomes, ...nestedHomes]) {
        await expect(stat(join(home, 'muse/auth.json'))).resolves.toBeTruthy();
      }
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  });
});
