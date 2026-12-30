import { join } from 'node:path';
import type { ActionExecutorDeps, TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol';

import { readConnectedServiceHomeDirectoryNames } from '../homes/inventory';
import { listConnectedServiceMaterializedIdentityRoots } from '../materialize/cleanup/ConnectedServiceMaterializedHomeCleanupScheduler';
import { runSerializedMaterializationPromotion } from '../materialize/rootQueue';
import { SessionTeamCredentialBindingRejectedError } from '@/api/session/sessionCreationInitialAccess';
import { readSessionTeamCredentialResourceCatalog } from '@/session/services/sessionTeamCredentialCatalog';
import { createCoalescedAsyncPass } from '@/utils/async/createCoalescedAsyncPass';
import { readExistingConnectedServiceStateSharingManifest, writeConnectedServiceStateSharingManifest } from './connectedServiceStateSharingManifest';
import { removeConnectedServiceNativeHomeCredentials } from './materializeConnectedServiceNativeHomeCredentials';

type WithdrawalScope = Readonly<{
  baseDir: string;
  homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']>;
  signal?: AbortSignal;
}>;

/** The daemon owns only these Account-local staging homes. Agent-UID launch
 * material is removed by its existing child-finally cleanup at process exit. */
export function createTeamCredentialNativeHomeCredentialReconciler(input: WithdrawalScope): () => Promise<void> {
  return createCoalescedAsyncPass(() => reconcileTeamCredentialNativeHomeCredentials(input)).trigger;
}

type HomeReconcileOutcome =
  | Readonly<{ kind: 'notManifest'; home: string }>
  | Readonly<{ kind: 'ok'; home: string }>
  | Readonly<{ kind: 'failed'; home: string; error: unknown }>;

async function settleAllInOrder<T, R>(
  items: readonly T[],
  signal: AbortSignal | undefined,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  signal?.throwIfAborted();
  if (items.length === 0) return [];
  const settled = await Promise.allSettled(items.map((item) => run(item)));
  signal?.throwIfAborted();
  const results: R[] = [];
  for (const outcome of settled) {
    if (outcome.status === 'rejected') throw outcome.reason;
    results.push(outcome.value);
  }
  return results;
}

async function reconcileTeamCredentialNativeHomeCredentials(input: WithdrawalScope): Promise<void> {
  input.signal?.throwIfAborted();
  const resources = new Map<string, Promise<readonly TeamCredentialResourceCatalogEntryV1[]>>();
  const failures: unknown[] = [];
  const readDeliveryResource = (delivery: Readonly<{ teamId?: string; resourceId: string }>) => {
    const key = JSON.stringify([delivery.teamId ?? null, delivery.resourceId]);
    let current = resources.get(key);
    if (!current) {
      current = readSessionTeamCredentialResourceCatalog({
        homeDomainAction: input.homeDomainAction, applications: [], resourceId: delivery.resourceId,
        ...(delivery.teamId ? { teamIds: [delivery.teamId] } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      }).catch((error: unknown) => {
        // The Home answers a former member with this refusal instead of a list without the credential.
        if (error instanceof SessionTeamCredentialBindingRejectedError && error.reason === 'access_removed') return [];
        throw error;
      });
      resources.set(key, current);
    }
    return current;
  };
  const reconcileHome = async (home: string): Promise<HomeReconcileOutcome> => {
    input.signal?.throwIfAborted();
    try {
      return await runSerializedMaterializationPromotion(home, async () => {
        const manifest = await readExistingConnectedServiceStateSharingManifest(home);
        if (!manifest) return { kind: 'notManifest' as const, home };
        if (!manifest.teamCredentialDeliveries?.length) return { kind: 'ok' as const, home };
        const deliveryChecks = await settleAllInOrder(
          manifest.teamCredentialDeliveries,
          input.signal,
          async (delivery) => {
            const rows = await readDeliveryResource(delivery);
            const resource = rows.find(row => row.id === delivery.resourceId);
            // Successful absence is Home's unentitled answer. A source outage,
            // corrupt projection, stale tuple or transport failure cannot prove withdrawal.
            const withdrawn = !resource || resource.readiness.kind === 'available' && !resource.mayReceiveDirect;
            return { delivery, withdrawn };
          },
        );
        const retained = [];
        for (const { delivery, withdrawn } of deliveryChecks) {
          input.signal?.throwIfAborted();
          if (!withdrawn) { retained.push(delivery); continue; }
          await removeConnectedServiceNativeHomeCredentials({ targetRoot: home, declaredSecretEntries: delivery.credentialPaths });
        }
        if (retained.length !== manifest.teamCredentialDeliveries.length) {
          await writeConnectedServiceStateSharingManifest(home, { ...manifest, teamCredentialDeliveries: retained }, undefined, manifest);
        }
        return { kind: 'ok' as const, home };
      }, input.signal);
    } catch (error) {
      input.signal?.throwIfAborted();
      return { kind: 'failed', home, error };
    }
  };
  const identities = [...(await listConnectedServiceMaterializedIdentityRoots(input.baseDir))]
    .sort((left, right) => left.name.localeCompare(right.name));
  // The existing hierarchy has either routing-id or plugin/local-id homes.
  // Recognize stored manifests even after plugin uninstall, and stop at a home;
  // never traverse native state, attempts, or another requester's namespace.
  const topLevelHomes = (await settleAllInOrder(identities, input.signal, async (identity) => {
    const directories = [...(await readConnectedServiceHomeDirectoryNames(identity.path))]
      .sort((left, right) => left.localeCompare(right));
    return directories.map((directory) => join(identity.path, directory));
  })).flat();
  const topLevelOutcomes = await settleAllInOrder(topLevelHomes, input.signal, reconcileHome);
  const nonManifestDirs: string[] = [];
  for (const outcome of topLevelOutcomes) {
    if (outcome.kind === 'notManifest') {
      nonManifestDirs.push(outcome.home);
    } else if (outcome.kind === 'failed') {
      failures.push(outcome.error);
    }
  }
  if (nonManifestDirs.length > 0) {
    const nestedHomes = (await settleAllInOrder(nonManifestDirs, input.signal, async (home) => {
      const localIds = [...(await readConnectedServiceHomeDirectoryNames(home))]
        .sort((left, right) => left.localeCompare(right));
      return localIds.map((localId) => join(home, localId));
    })).flat();
    const nestedOutcomes = await settleAllInOrder(nestedHomes, input.signal, reconcileHome);
    for (const outcome of nestedOutcomes) {
      if (outcome.kind === 'failed') failures.push(outcome.error);
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Team delivered credential cleanup failed');
}
