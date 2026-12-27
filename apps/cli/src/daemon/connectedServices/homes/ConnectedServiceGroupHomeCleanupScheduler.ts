import { readBuiltInLegacyConnectedAccountServiceKeyIngress } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { ConnectedAccountServiceKey, ConnectedServiceId, QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import type { CatalogAgentId } from '@/agent/catalog/ids';
import type { ConnectedServiceRuntimeRegistry } from '../runtimeRegistry/registry';
import { resolveConnectedServiceAccountHomesDir } from './resolveConnectedServiceHomeDir';
import { listNativeHomeCredentialTargets } from './listNativeHomeCredentialTargets';
import { removeConnectedServiceNativeHomeCredentials } from '../stateSharing/materializeConnectedServiceNativeHomeCredentials';

type DeletedAccountCleanupTarget = Readonly<{
  account: QualifiedConnectedAccountRef;
  path: string;
  activeServerDir: string;
}>;

type DeletedHomeCleanupResult = Readonly<{
  cleaned: boolean;
  pending?: boolean;
  path: string;
}>;

type GroupHomeUseTarget = Readonly<{
  serviceId: ConnectedServiceId | ConnectedAccountServiceKey;
  groupId: string;
  agentId: CatalogAgentId;
}>;

const CLEANUP_IO_CONCURRENCY = 6;

async function mapWithBoundedConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let failed = false;
  let firstError: unknown;

  const runner = async (): Promise<void> => {
    while (!failed) {
      const index = nextIndex;
      if (index >= items.length) return;
      nextIndex += 1;
      try {
        results[index] = await worker(items[index]!, index);
      } catch (error) {
        if (!failed) {
          failed = true;
          firstError = error;
        }
        return;
      }
    }
  };

  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runner()));
  if (failed) throw firstError;
  return results;
}

export class ConnectedServiceGroupHomeCleanupScheduler {
  private readonly pendingDeletedTargetsByKey = new Map<string, DeletedAccountCleanupTarget>();

  constructor(private readonly deps: Readonly<{
    activeServerDir: string;
    additionalAccountHomeRoots?: readonly string[];
    runtimeRegistry?: ConnectedServiceRuntimeRegistry;
    hasLiveTarget(input: GroupHomeUseTarget): boolean;
    hasLiveAccountTarget?(account: QualifiedConnectedAccountRef): boolean;
  }>) {}

  private async removeHome(key: string, target: DeletedAccountCleanupTarget): Promise<boolean> {
    try {
      // Account cleanup removes declared credentials while preserving native history.
      if (this.hasLiveAccountTarget(target.account)) return false;
      let pending = false;
      const serviceId = buildQualifiedPluginContributionKey(target.account.service);
      const homes = await listNativeHomeCredentialTargets({ activeServerDir: target.activeServerDir, account: target.account });
      const removableHomes: typeof homes[number][] = [];
      for (const home of homes) {
        if (home.groupId !== null && this.hasLiveTarget({ serviceId, groupId: home.groupId, agentId: home.agentId })) {
          pending = true;
          continue;
        }
        removableHomes.push(home);
      }
      await mapWithBoundedConcurrency(removableHomes, CLEANUP_IO_CONCURRENCY, async (home) => {
        await removeConnectedServiceNativeHomeCredentials({ targetRoot: home.path, declaredSecretEntries: home.secretEntries });
      });
      if (pending) return false;
      this.pendingDeletedTargetsByKey.delete(key);
      return true;
    } catch (error) {
      this.pendingDeletedTargetsByKey.set(key, target);
      throw error;
    }
  }

  private hasLiveAccountTarget(account: QualifiedConnectedAccountRef): boolean {
    const serviceKey = buildQualifiedPluginContributionKey(account.service);
    return this.deps.runtimeRegistry?.listTargets().some(target => target.activeBindings.some(binding => (
      binding.serviceId === serviceKey && binding.profileId === account.accountId
    ))) === true || this.deps.hasLiveAccountTarget?.(account) === true;
  }

  async scheduleDeletedAccountCleanup(input: Readonly<{ account: QualifiedConnectedAccountRef }>): Promise<DeletedHomeCleanupResult> {
    const serviceId = buildQualifiedPluginContributionKey(input.account.service);
    const path = resolveConnectedServiceAccountHomesDir({ activeServerDir: this.deps.activeServerDir,
      serviceId, profileId: input.account.accountId });
    const targets = [this.deps.activeServerDir, ...(this.deps.additionalAccountHomeRoots ?? [])].map(activeServerDir => {
      const path = resolveConnectedServiceAccountHomesDir({ activeServerDir, serviceId, profileId: input.account.accountId });
      return { key: `account\0${path}`, target: { account: input.account, path, activeServerDir } };
    });
    // A failed removal leaves every remaining known root in the existing cleanup queue.
    for (const { key, target } of targets) this.pendingDeletedTargetsByKey.set(key, target);
    const cleanedFlags = await mapWithBoundedConcurrency(
      targets,
      CLEANUP_IO_CONCURRENCY,
      ({ key, target }) => this.removeHome(key, target),
    );
    const pending = cleanedFlags.some(cleaned => !cleaned);
    return pending ? { cleaned: false, pending: true, path } : { cleaned: true, path };
  }

  private hasLiveTarget(target: GroupHomeUseTarget): boolean {
    const serviceKey = readBuiltInLegacyConnectedAccountServiceKeyIngress(target.serviceId);
    return this.deps.runtimeRegistry?.listTargets().some(runtimeTarget => (
      runtimeTarget.agentId === target.agentId
      && runtimeTarget.activeBindings.some(binding => (
        binding.serviceId === serviceKey && binding.groupId === target.groupId
      ))
    )) === true || this.deps.hasLiveTarget(target);
  }

  async cleanupPendingDeletedGroupHomes(): Promise<ReadonlyArray<Readonly<{ cleaned: true; path: string }>>> {
    const snapshot = [...this.pendingDeletedTargetsByKey.entries()];
    const outcomes = await mapWithBoundedConcurrency(
      snapshot,
      CLEANUP_IO_CONCURRENCY,
      async ([key, target]): Promise<Readonly<{ cleaned: true; path: string }> | null> => {
        if (!await this.removeHome(key, target)) return null;
        return { cleaned: true, path: target.path };
      },
    );
    return outcomes.filter((entry): entry is Readonly<{ cleaned: true; path: string }> => entry !== null);
  }
}
