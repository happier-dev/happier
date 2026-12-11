import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { createProtocolStoredReadSchema } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { ConnectedServiceUsageSourceV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { isOwnedQualifiedConnectedAccountGroupMemberV4, QualifiedConnectedAccountGroupV4Schema, QualifiedConnectedAccountProfileV4Schema, QualifiedConnectedAccountServiceRefSchema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { QualifiedConnectedServiceUsageSourceV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { ConnectedServiceUsageSourceV1, ProviderAccountUsageRecordId, QualifiedConnectedAccountGroupV4, QualifiedConnectedAccountProfileV4, QualifiedConnectedAccountRef, QualifiedConnectedAccountServiceRef, QualifiedConnectedServiceUsageSourceV4 } from '@happier-dev/protocol';

import type { StoredCredentials } from '@/persistence';
import { QualifiedProviderAccountUsageOwnershipError } from '@/api/client/qualifiedConnectedAccountApi';

import {
  buildProviderAccountUsageCurrentSourceKey,
  hydrateProviderAccountUsageStoreFromCurrentSources,
  type ProviderAccountUsageCurrentSourceHydrationDisposition,
  type ProviderAccountUsageCurrentSourceResolution,
  type ProviderAccountUsageHydrationApi,
  type ProviderAccountUsageHydrationSource,
  type ProviderAccountUsageUsageIdentityResolver,
  type ProviderAccountUsageCurrentSourceIdentityResolver,
} from './hydration';
import { createProviderAccountUsageStore, type ProviderAccountUsageStore } from './store';

type CurrentSourceApi = ProviderAccountUsageHydrationApi & Readonly<{
  listAccounts: (params: Readonly<{
    service: QualifiedConnectedAccountServiceRef;
  }>) => Promise<Readonly<{
    service: QualifiedConnectedAccountServiceRef;
    accounts: readonly QualifiedConnectedAccountProfileV4[];
  }>>;
  listGroups: (params: Readonly<{
    service: QualifiedConnectedAccountServiceRef;
  }>) => Promise<Readonly<{
    groups: readonly QualifiedConnectedAccountGroupV4[];
  }>>;
  resolveSource: (params: Readonly<{
    source: QualifiedConnectedServiceUsageSourceV4;
  }>) => Promise<ProviderAccountUsageCurrentSourceResolution | null>;
}>;

type SourceResolution = Awaited<ReturnType<CurrentSourceApi['resolveSource']>>;

const CURRENT_SOURCE_RESOLUTION_CONCURRENCY = 4;

/**
 * The inventory changed while an atomic startup snapshot was being assembled.
 * This is safe to retry from the canonical startup owner because the staging
 * store has not yet been committed.
 */
export class ConnectedServiceCurrentSourceHydrationConflictError extends Error {
  override readonly name = 'ConnectedServiceCurrentSourceHydrationConflictError';
}

type SkippedCurrentSource = Readonly<{
  code: 'invalid_local_usage_source';
  source: QualifiedConnectedServiceUsageSourceV4;
}>;

export type ConnectedServiceCurrentSourceHydrationResult = Readonly<{
  sources: ConnectedServiceUsageSourceV1[];
  skippedSources: readonly SkippedCurrentSource[];
  hydration: Readonly<{
    hydratedRecordIds: ProviderAccountUsageRecordId[];
    dispositions: ProviderAccountUsageCurrentSourceHydrationDisposition[];
  }>;
}>;

const storedAccountServiceRefSchema = createProtocolStoredReadSchema(QualifiedConnectedAccountServiceRefSchema);
const storedAccountProfileSchema = createStoredReadSchema(QualifiedConnectedAccountProfileV4Schema);
const storedAccountGroupSchema = createStoredReadSchema(QualifiedConnectedAccountGroupV4Schema);
const storedUsageSourceSchema = createStoredReadSchema(QualifiedConnectedServiceUsageSourceV4Schema);

function sameQualifiedService(
  left: QualifiedConnectedAccountServiceRef,
  right: QualifiedConnectedAccountServiceRef,
): boolean {
  return left.pluginId === right.pluginId && left.localId === right.localId;
}

function buildQualifiedUsageSourceKey(
  source: QualifiedConnectedServiceUsageSourceV4,
): string {
  const { pluginId, localId } = source.ref.service;
  const accountId = source.ref.accountId;
  if (source.bindingKind === 'account') {
    return `a|${pluginId.length}:${pluginId}|${localId.length}:${localId}|${accountId.length}:${accountId}`;
  }
  const gen = source.groupGeneration === undefined ? 'n' : String(source.groupGeneration);
  return `g|${pluginId.length}:${pluginId}|${localId.length}:${localId}|${accountId.length}:${accountId}|${source.groupId.length}:${source.groupId}|${gen}`;
}

function sourcePairsMatch(
  left: ProviderAccountUsageHydrationSource,
  right: ProviderAccountUsageHydrationSource,
): boolean {
  return buildProviderAccountUsageCurrentSourceKey(left.localSource)
    === buildProviderAccountUsageCurrentSourceKey(right.localSource)
    && buildQualifiedUsageSourceKey(left.qualifiedSource)
      === buildQualifiedUsageSourceKey(right.qualifiedSource);
}

function buildCurrentSources(input: Readonly<{
  qualifiedService: QualifiedConnectedAccountServiceRef;
  accounts: Readonly<{
    service: QualifiedConnectedAccountServiceRef;
    accounts: readonly QualifiedConnectedAccountProfileV4[];
  }>;
  groups: Readonly<{ groups: readonly QualifiedConnectedAccountGroupV4[] }>;
}>): QualifiedConnectedServiceUsageSourceV4[] {
  const qualifiedService = QualifiedConnectedAccountServiceRefSchema.parse(
    input.qualifiedService,
  );
  const accountsService = storedAccountServiceRefSchema.parse(
    input.accounts.service,
  );
  if (!sameQualifiedService(accountsService, qualifiedService)) {
    throw new Error('Qualified connected-account inventory returned a mismatched service');
  }
  const sources: QualifiedConnectedServiceUsageSourceV4[] = [];
  for (const rawAccount of input.accounts.accounts) {
    const account = storedAccountProfileSchema.parse(rawAccount);
    if (!sameQualifiedService(account.ref.service, qualifiedService)) {
      throw new Error('Qualified connected-account profile inventory is inconsistent');
    }
    sources.push({
      ref: account.ref,
      bindingKind: 'account',
    });
  }

  for (const rawGroup of input.groups.groups) {
    const group = storedAccountGroupSchema.parse(rawGroup);
    if (!sameQualifiedService(group.ref.service, qualifiedService)) {
      throw new Error('Qualified connected-account group inventory returned a mismatched service');
    }
    for (const member of group.members) {
      if (!member.enabled || !isOwnedQualifiedConnectedAccountGroupMemberV4(member)) continue;
      sources.push({
        ref: {
          service: qualifiedService,
          accountId: member.connectedAccountId,
        },
        bindingKind: 'group_member',
        groupId: group.ref.groupId,
        groupGeneration: group.generation,
      });
    }
  }
  return sources;
}

function qualifiedAccountKey(ref: QualifiedConnectedAccountRef): string {
  return `${ref.service.pluginId.length}:${ref.service.pluginId}|${ref.service.localId.length}:${ref.service.localId}|${ref.accountId}`;
}

async function listCurrentSources(input: Readonly<{
  accounts: readonly QualifiedConnectedAccountRef[];
  api: Pick<CurrentSourceApi, 'listAccounts' | 'listGroups'>;
}>): Promise<Readonly<{
  sources: ProviderAccountUsageHydrationSource[];
  skippedSources: SkippedCurrentSource[];
}>> {
  const admittedAccounts = new Set(input.accounts.map(qualifiedAccountKey));
  const services = new Map(input.accounts.map(account => [
    buildQualifiedPluginContributionKey(account.service), account.service,
  ]));
  const inventories = await Promise.all([...services.values()].map(async (qualifiedService) => {
    const [accounts, groups] = await Promise.all([
      input.api.listAccounts({ service: qualifiedService }),
      input.api.listGroups({ service: qualifiedService }),
    ]);
    return buildCurrentSources({ qualifiedService, accounts, groups });
  }));

  const sourcesByLocalKey = new Map<string, ProviderAccountUsageHydrationSource>();
  const skippedSources: SkippedCurrentSource[] = [];
  for (const qualifiedSource of inventories.flat()) {
    // Only accounts the live quota path may read are hydrated (account-status consent).
    if (!admittedAccounts.has(qualifiedAccountKey(qualifiedSource.ref))) continue;
    const serviceId = buildQualifiedPluginContributionKey(qualifiedSource.ref.service);
    const profileId = qualifiedSource.ref.accountId;
    const local = ConnectedServiceUsageSourceV1Schema.safeParse(qualifiedSource.bindingKind === 'account'
      ? { serviceId, profileId, bindingKind: 'profile' }
      : {
        serviceId,
        profileId,
        bindingKind: 'group_member',
        groupId: qualifiedSource.groupId,
        groupGeneration: qualifiedSource.groupGeneration,
      });
    if (!local.success) {
      skippedSources.push({ code: 'invalid_local_usage_source', source: qualifiedSource });
      continue;
    }
    const source = { localSource: local.data, qualifiedSource };
    const localKey = buildProviderAccountUsageCurrentSourceKey(source.localSource);
    const existing = sourcesByLocalKey.get(localKey);
    if (existing && !sourcePairsMatch(existing, source)) {
      throw new Error('Connected-service PAU V4 inventory has conflicting source ownership');
    }
    sourcesByLocalKey.set(localKey, source);
  }
  return { sources: [...sourcesByLocalKey.values()], skippedSources };
}

async function resolveSources(input: Readonly<{
  sources: readonly ProviderAccountUsageHydrationSource[];
  resolve: CurrentSourceApi['resolveSource'];
}>): Promise<Map<string, SourceResolution | QualifiedProviderAccountUsageOwnershipError>> {
  const resolutions = new Array<SourceResolution | QualifiedProviderAccountUsageOwnershipError>(input.sources.length);
  let nextIndex = 0;
  let firstError: unknown;
  let failed = false;
  const workerCount = Math.min(input.sources.length, CURRENT_SOURCE_RESOLUTION_CONCURRENCY);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (!failed && nextIndex < input.sources.length) {
      const index = nextIndex;
      nextIndex += 1;
      try {
        resolutions[index] = await input.resolve({
          source: input.sources[index]!.qualifiedSource,
        });
      } catch (error) {
        if (error instanceof QualifiedProviderAccountUsageOwnershipError) {
          resolutions[index] = error;
          continue;
        }
        if (!failed) {
          failed = true;
          firstError = error;
        }
      }
    }
  }));
  if (failed) throw firstError;
  return new Map(input.sources.map((source, index) => [
    buildQualifiedUsageSourceKey(source.qualifiedSource),
    resolutions[index] ?? null,
  ]));
}

function inventoriesMatch(
  first: readonly ProviderAccountUsageHydrationSource[],
  second: readonly ProviderAccountUsageHydrationSource[],
): boolean {
  if (first.length !== second.length) return false;
  const secondByLocalKey = new Map(second.map((source) => [
    buildProviderAccountUsageCurrentSourceKey(source.localSource),
    source,
  ]));
  return first.every((source) => {
    const current = secondByLocalKey.get(
      buildProviderAccountUsageCurrentSourceKey(source.localSource),
    );
    return current !== undefined && sourcePairsMatch(source, current);
  });
}

function resolutionMatches(
  first: NonNullable<SourceResolution>,
  second: SourceResolution,
): boolean {
  return second !== null
    && buildQualifiedUsageSourceKey(storedUsageSourceSchema.parse(first.source))
      === buildQualifiedUsageSourceKey(storedUsageSourceSchema.parse(second.source))
    && first.recordId === second.recordId
    && first.providerAccountId.trim() === second.providerAccountId.trim();
}

/** Hydrates only from the exact current V4 inventory, committing atomically after revalidation. */
export async function hydrateProviderAccountUsageStoreFromConnectedServiceInventory(input: Readonly<{
  /** The accounts the live quota path may read (`ConnectedServiceQuotasCoordinator.listStatusReadAccounts`). */
  accounts: Iterable<QualifiedConnectedAccountRef>;
  api: CurrentSourceApi;
  credentials: StoredCredentials;
  store: Pick<ProviderAccountUsageStore, 'recordSnapshot' | 'removeSource'>;
  nowMs: number;
  signal?: AbortSignal;
  resolveUsageIdentity?: ProviderAccountUsageUsageIdentityResolver;
  resolveCurrentProviderAccountIdentityForSource?: ProviderAccountUsageCurrentSourceIdentityResolver;
}>): Promise<ConnectedServiceCurrentSourceHydrationResult> {
  const accounts = [...input.accounts];
  const { sources } = await listCurrentSources({ accounts, api: input.api });
  const firstResolutions = await resolveSources({
    sources,
    resolve: async (params) => await input.api.resolveSource(params),
  });
  const resolveAccountIdentity = input.resolveCurrentProviderAccountIdentityForSource;
  const identitiesByAccount = new Map<string, ReturnType<ProviderAccountUsageCurrentSourceIdentityResolver>>();
  const resolveSourceIdentity: ProviderAccountUsageCurrentSourceIdentityResolver | undefined = resolveAccountIdentity
    ? (source) => {
        const key = qualifiedAccountKey(source.ref);
        let identity = identitiesByAccount.get(key);
        if (!identity) {
          identity = resolveAccountIdentity(source);
          identitiesByAccount.set(key, identity);
        }
        return identity;
      }
    : undefined;
  const stagingStore = createProviderAccountUsageStore();
  const hydration = await hydrateProviderAccountUsageStoreFromCurrentSources({
    sources,
    resolveRecordIdForSource: async (source) => {
      const resolution = firstResolutions.get(buildQualifiedUsageSourceKey(source)) ?? null;
      if (resolution instanceof QualifiedProviderAccountUsageOwnershipError) throw resolution;
      return resolution;
    },
    api: input.api,
    credentials: input.credentials,
    signal: input.signal,
    store: stagingStore,
    nowMs: input.nowMs,
    resolveUsageIdentity: input.resolveUsageIdentity,
    resolveCurrentProviderAccountIdentityForSource: resolveSourceIdentity,
  });
  const currentSources = await listCurrentSources({ accounts, api: input.api });
  if (!inventoriesMatch(sources, currentSources.sources)) {
    throw new ConnectedServiceCurrentSourceHydrationConflictError(
      'Connected service provider-account usage inventory changed during hydration',
    );
  }
  const secondResolutions = await resolveSources({
    sources,
    resolve: async (params) => await input.api.resolveSource(params),
  });
  for (const source of sources) {
    const key = buildQualifiedUsageSourceKey(source.qualifiedSource);
    const first = firstResolutions.get(key) ?? null;
    const second = secondResolutions.get(key) ?? null;
    if (first instanceof QualifiedProviderAccountUsageOwnershipError
      && second instanceof QualifiedProviderAccountUsageOwnershipError) continue;
    if (first instanceof QualifiedProviderAccountUsageOwnershipError
      || second instanceof QualifiedProviderAccountUsageOwnershipError
      || (first && !resolutionMatches(first, second))) {
      throw new ConnectedServiceCurrentSourceHydrationConflictError(
        'Connected service provider-account usage source changed during hydration',
      );
    }
  }
  input.signal?.throwIfAborted();
  const sourcesByRecordId = new Map<ProviderAccountUsageRecordId, ConnectedServiceUsageSourceV1[]>();
  for (const disposition of hydration.dispositions) {
    if (disposition.status === 'ownership_unproven') input.store.removeSource(disposition.source);
    if (disposition.recordId) {
      let list = sourcesByRecordId.get(disposition.recordId);
      if (!list) {
        list = [];
        sourcesByRecordId.set(disposition.recordId, list);
      }
      list.push(disposition.source);
    }
  }
  for (const recordId of hydration.hydratedRecordIds) {
    const snapshot = stagingStore.resolveRecordId(recordId);
    if (!snapshot) throw new Error('Provider-account usage hydration staging record is missing');
    input.store.recordSnapshot(snapshot, {
      sources: sourcesByRecordId.get(recordId) ?? [],
    });
  }
  return {
    sources: sources.map((source) => source.localSource),
    skippedSources: currentSources.skippedSources,
    hydration,
  };
}
