import { rm } from 'node:fs/promises';

import { ConnectedServiceIdSchema, readBuiltInLegacyConnectedAccountServiceKeyIngress } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { ConnectedAccountServiceKey, ConnectedServiceId, QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import type { CatalogAgentId } from '@/agent/catalog/ids';
import { resolveCatalogAgentId } from '@/agent/catalog/resolution';
import type { ConnectedServiceRuntimeRegistry } from '../runtimeRegistry/registry';
import { resolveConnectedServiceAccountHomesDir, resolveConnectedServiceGroupHomeDir } from './resolveConnectedServiceHomeDir';
import { listExistingConnectedServiceHomeSelections, readConnectedServiceHomeDirectoryNames } from './inventory';
import { listNativeHomeCredentialTargets } from './listNativeHomeCredentialTargets';
import { removeConnectedServiceNativeHomeCredentials } from '../stateSharing/materializeConnectedServiceNativeHomeCredentials';

type DeletedGroupCleanupTarget = Readonly<{
  serviceId: ConnectedServiceId;
  groupId: string;
  agentId: CatalogAgentId;
  path: string;
}>;

type DeletedAccountCleanupTarget = Readonly<{
  account: QualifiedConnectedAccountRef;
  path: string;
  activeServerDir: string;
}>;

type DeletedHomeCleanupTarget = DeletedGroupCleanupTarget | DeletedAccountCleanupTarget;

type DeletedHomeCleanupResult = Readonly<{
  cleaned: boolean;
  pending?: boolean;
  path: string;
}>;

type GroupHomeTarget = Readonly<{
  serviceId: ConnectedServiceId;
  groupId: string;
  agentId: CatalogAgentId;
}>;

type GroupHomeUseTarget = Omit<GroupHomeTarget, 'serviceId'> & Readonly<{ serviceId: ConnectedServiceId | ConnectedAccountServiceKey }>;

export type ConnectedServiceGroupDeletionAuthority = Readonly<{
  status: 'exists' | 'deleted' | 'unknown';
}>;

type GroupExists = (target: Readonly<{
  serviceId: ConnectedServiceId;
  groupId: string;
}>) => Promise<boolean>;

type ResolveGroupDeletionAuthority = (target: Readonly<{
  serviceId: ConnectedServiceId;
  groupId: string;
}>) => Promise<ConnectedServiceGroupDeletionAuthority>;

type RemoveGroupHomePath = (path: string, options: Readonly<{ recursive: true; force: true }>) => Promise<void>;

function targetKey(input: Readonly<{
  serviceId: ConnectedServiceId;
  groupId: string;
  agentId: CatalogAgentId;
}>): string {
  return `${input.serviceId}\0${input.groupId}\0${input.agentId}`;
}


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

function authorityFromLegacyGroupExists(exists: boolean): ConnectedServiceGroupDeletionAuthority {
  return exists ? { status: 'exists' } : { status: 'unknown' };
}

export class ConnectedServiceGroupHomeCleanupScheduler {
  private readonly pendingDeletedTargetsByKey = new Map<string, DeletedHomeCleanupTarget>();
  private readonly removePath: RemoveGroupHomePath;

  constructor(private readonly deps: Readonly<{
    activeServerDir: string;
    additionalAccountHomeRoots?: readonly string[];
    runtimeRegistry?: ConnectedServiceRuntimeRegistry;
    hasLiveTarget(input: GroupHomeUseTarget): boolean;
    hasLiveAccountTarget?(account: QualifiedConnectedAccountRef): boolean;
    groupExists?: GroupExists;
    resolveGroupDeletionAuthority?: ResolveGroupDeletionAuthority;
    removePath?: RemoveGroupHomePath;
  }>) {
    this.removePath = deps.removePath ?? rm;
  }

  private async removeHome(key: string, target: DeletedHomeCleanupTarget): Promise<boolean> {
    try {
      // Account cleanup removes declared credentials while preserving native history.
      if ('account' in target) {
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
      } else {
        await this.removePath(target.path, { recursive: true, force: true });
      }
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

  async scheduleDeletedGroupCleanup(input: Readonly<{
    serviceId: ConnectedServiceId;
    groupId: string;
    agentId: CatalogAgentId;
  }>): Promise<DeletedHomeCleanupResult> {
    const path = resolveConnectedServiceGroupHomeDir({
      activeServerDir: this.deps.activeServerDir,
      serviceId: input.serviceId,
      groupId: input.groupId,
      agentId: input.agentId,
    });
    if (this.hasLiveTarget(input)) {
      this.pendingDeletedTargetsByKey.set(targetKey(input), { ...input, path });
      return { cleaned: false, pending: true, path };
    }
    await this.removeHome(targetKey(input), { ...input, path });
    return { cleaned: true, path };
  }

  private async listExistingGroupHomeTargets(): Promise<ReadonlyArray<GroupHomeTarget>> {
    const selections = await listExistingConnectedServiceHomeSelections(this.deps.activeServerDir);
    const validGroupSelections: Array<Readonly<{ serviceId: ConnectedServiceId; groupId: string; directory: string }>> = [];
    for (const selection of selections) {
      if (selection.kind !== 'group') continue;
      const serviceId = ConnectedServiceIdSchema.safeParse(selection.serviceDirectoryName);
      if (!serviceId.success) continue;
      validGroupSelections.push({ serviceId: serviceId.data, groupId: selection.selectionId, directory: selection.directory });
    }
    const perSelection = await mapWithBoundedConcurrency(
      validGroupSelections,
      CLEANUP_IO_CONCURRENCY,
      async (selection) => {
        const agentDirNames = await readConnectedServiceHomeDirectoryNames(selection.directory);
        const found: GroupHomeTarget[] = [];
        for (const agentDirName of agentDirNames) {
          const agentId = resolveCatalogAgentId(agentDirName);
          if (agentId) found.push({ serviceId: selection.serviceId, groupId: selection.groupId, agentId });
        }
        return found;
      },
    );
    return perSelection.flat();
  }

  async reconcileDeletedGroupHomes(input: Readonly<{
    groupExists?: GroupExists;
    resolveGroupDeletionAuthority?: ResolveGroupDeletionAuthority;
  }>): Promise<ReadonlyArray<DeletedHomeCleanupResult>> {
    const resolveGroupDeletionAuthority = input.resolveGroupDeletionAuthority ?? this.deps.resolveGroupDeletionAuthority;
    const groupExists = input.groupExists ?? this.deps.groupExists;
    if (!resolveGroupDeletionAuthority && !groupExists) return [];
    const existingTargets = await this.listExistingGroupHomeTargets();
    const authorities = await mapWithBoundedConcurrency(
      existingTargets,
      CLEANUP_IO_CONCURRENCY,
      async (target) => resolveGroupDeletionAuthority
        ? await resolveGroupDeletionAuthority(target)
        : authorityFromLegacyGroupExists(await groupExists!(target)),
    );
    const deletedTargets = existingTargets.filter((_target, index) => authorities[index]?.status === 'deleted');
    return await mapWithBoundedConcurrency(
      deletedTargets,
      CLEANUP_IO_CONCURRENCY,
      (target) => this.scheduleDeletedGroupCleanup(target),
    );
  }

  async cleanupPendingDeletedGroupHomes(): Promise<ReadonlyArray<Readonly<{ cleaned: true; path: string }>>> {
    const snapshot = [...this.pendingDeletedTargetsByKey.entries()];
    const outcomes = await mapWithBoundedConcurrency(
      snapshot,
      CLEANUP_IO_CONCURRENCY,
      async ([key, target]): Promise<Readonly<{ cleaned: true; path: string }> | null> => {
        if ('account' in target) {
          if (!await this.removeHome(key, target)) return null;
          return { cleaned: true, path: target.path };
        }
        if (this.hasLiveTarget(target)) return null;
        if (this.deps.resolveGroupDeletionAuthority) {
          const authority = await this.deps.resolveGroupDeletionAuthority(target);
          if (authority.status === 'exists') {
            this.pendingDeletedTargetsByKey.delete(key);
            return null;
          }
          if (authority.status === 'unknown') return null;
        } else if (this.deps.groupExists) {
          const authority = authorityFromLegacyGroupExists(await this.deps.groupExists(target));
          if (authority.status === 'exists') {
            this.pendingDeletedTargetsByKey.delete(key);
            return null;
          }
          if (authority.status === 'unknown') return null;
        }
        await this.removeHome(key, target);
        return { cleaned: true, path: target.path };
      },
    );
    return outcomes.filter((entry): entry is Readonly<{ cleaned: true; path: string }> => entry !== null);
  }
}
