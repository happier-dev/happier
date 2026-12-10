import { resolveCliAccountScopedPredecessorMaterial } from '@/auth/accountScopedCryptoMaterial';
import * as z from 'zod/mini';
import { ConnectedServiceUsageSourceV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import { canRetainUsageReadFailure } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { isConnectedServiceQuotaObservationFresh } from '@happier-dev/protocol/connect/quotaObservationTime';
import { ProviderAccountUsageRecordIdSchema } from '@happier-dev/protocol/connect/account-usage-primitives';
import { QualifiedConnectedServiceUsageSourceV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { isProviderAccountUsageIdentityMatch, type ProviderAccountUsageOrganizationContext } from '@happier-dev/protocol/connect/accountUsage';
import type { PluginConnectedAccountDescriptorContributionV2 } from '@happier-dev/protocol';
import { openProviderAccountUsageEncryptedContentV4 } from '@happier-dev/protocol/connect/accountUsage';
import { parseBuiltInLegacyProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readBuiltInLegacyConnectedServiceIdForQualifiedService } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { ConnectedServiceUsageSourceV1, ProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1, QualifiedConnectedServiceUsageSourceV4, QualifiedConnectedAccountServiceRef } from '@happier-dev/protocol';
import { isConnectedServiceUsageProviderCompatible } from '@happier-dev/agents/connectedServices/usageProviderOwnership';

import {
  ConnectedServiceStoredContentUnavailableError,
} from '@/cloud/connectedServices/connectedServiceStoredContentUnavailable';
import type { StoredCredentials } from '@/persistence';

import type { ProviderAccountUsageStore } from './store';
import { isProviderAccountUsageOwnershipRefusalCode } from './persistence';

type ProviderAccountUsageV4Record = Readonly<{
  content:
    | Readonly<{ t: 'plain'; v: unknown }>
    | Parameters<typeof openProviderAccountUsageEncryptedContentV4>[0]['content'];
  metadata: Readonly<{
    fetchedAt: number;
    staleAfterMs: number;
    status: 'ok' | 'unavailable' | 'estimated' | 'error';
  }>;
  sources: readonly QualifiedConnectedServiceUsageSourceV4[];
}>;

export type ProviderAccountUsageHydrationApi = Readonly<{
  getAccountEncryptionMode?: () => Promise<'plain' | 'e2ee' | 'unknown'>;
  readProviderAccountUsageRecord: (args: Readonly<{
    recordId: ProviderAccountUsageRecordId;
  }>) => Promise<ProviderAccountUsageV4Record | null>;
}>;

/**
 * The local store's canonical source keys use the qualified Connected Account
 * service identity, and its source truth comes only from this qualified V4 pair.
 */
export type ProviderAccountUsageHydrationSource = Readonly<{
  localSource: ConnectedServiceUsageSourceV1;
  qualifiedSource: QualifiedConnectedServiceUsageSourceV4;
}>;

export type ProviderAccountUsageUsageIdentityResolver = (
  service: QualifiedConnectedAccountServiceRef,
) => Promise<PluginConnectedAccountDescriptorContributionV2['usageIdentity'] | null>;

export type ProviderAccountUsageCurrentSourceIdentityResolver = (
  source: QualifiedConnectedServiceUsageSourceV4,
) => Promise<ProviderAccountUsageOrganizationContext | null>;

export type ProviderAccountUsageCurrentSourceResolution = Readonly<{
  source: QualifiedConnectedServiceUsageSourceV4;
  recordId: ProviderAccountUsageRecordId;
  providerAccountId: string;
  fetchedAt: number | null;
  staleAfterMs: number | null;
}>;

function parseProviderAccountUsageSnapshot(value: unknown): ProviderAccountUsageSnapshotV1 | null {
  try {
    return parseBuiltInLegacyProviderAccountUsageSnapshotV1(value);
  } catch {
    return null;
  }
}

function parseProviderAccountUsageSnapshotForRecordId(input: Readonly<{
  value: unknown;
  recordId: ProviderAccountUsageRecordId;
}>): ProviderAccountUsageSnapshotV1 {
  const snapshot = parseProviderAccountUsageSnapshot(input.value);
  if (!snapshot || snapshot.recordId !== input.recordId) {
    throw new ConnectedServiceStoredContentUnavailableError(
      'provider_account_usage_snapshot',
      'stored_content_corrupt',
      { recordId: input.recordId },
    );
  }
  return snapshot;
}

function sameQualifiedUsageSource(
  leftInput: QualifiedConnectedServiceUsageSourceV4,
  rightInput: QualifiedConnectedServiceUsageSourceV4,
): boolean {
  const left = QualifiedConnectedServiceUsageSourceV4Schema.parse(leftInput);
  const right = QualifiedConnectedServiceUsageSourceV4Schema.parse(rightInput);
  if (
    left.ref.service.pluginId !== right.ref.service.pluginId
    || left.ref.service.localId !== right.ref.service.localId
    || left.ref.accountId !== right.ref.accountId
    || left.bindingKind !== right.bindingKind
  ) {
    return false;
  }
  if (left.bindingKind === 'account') return true;
  if (right.bindingKind !== 'group_member') return false;
  return left.groupId === right.groupId
    && (left.groupGeneration ?? null) === (right.groupGeneration ?? null);
}

type HydratedProviderAccountUsageSnapshot = Readonly<{
  snapshot: ProviderAccountUsageSnapshotV1;
  sources: readonly QualifiedConnectedServiceUsageSourceV4[];
}>;

async function resolveAccountEncryptionModeForHydration(
  api: ProviderAccountUsageHydrationApi,
): Promise<'plain' | 'e2ee' | 'unknown'> {
  if (!api.getAccountEncryptionMode) return 'unknown';
  try {
    return await api.getAccountEncryptionMode();
  } catch {
    return 'unknown';
  }
}

function parseQualifiedUsageSources(
  value: unknown,
): readonly QualifiedConnectedServiceUsageSourceV4[] {
  const parsed = createStoredReadSchema(z.array(QualifiedConnectedServiceUsageSourceV4Schema)).safeParse(
    value,
  );
  return parsed.success ? parsed.data : [];
}

async function openProviderAccountUsageSnapshotForHydration(input: Readonly<{
  api: ProviderAccountUsageHydrationApi;
  credentials: StoredCredentials;
  recordId: ProviderAccountUsageRecordId;
  accountEncryptionMode: 'plain' | 'e2ee' | 'unknown';
}>): Promise<HydratedProviderAccountUsageSnapshot | null> {
  const response = await input.api.readProviderAccountUsageRecord({
    recordId: input.recordId,
  });
  if (!response) return null;
  if (input.accountEncryptionMode === 'plain') {
    if (response.content.t !== 'plain') {
      throw new ConnectedServiceStoredContentUnavailableError(
        'provider_account_usage_snapshot',
        'stored_content_corrupt',
        { recordId: input.recordId },
      );
    }
    return {
      snapshot: parseProviderAccountUsageSnapshotForRecordId({
        value: response.content.v,
        recordId: input.recordId,
      }),
      sources: parseQualifiedUsageSources(response.sources),
    };
  }
  if (input.accountEncryptionMode !== 'e2ee') {
    throw new ConnectedServiceStoredContentUnavailableError(
      'provider_account_usage_snapshot',
      'account_mode_unavailable',
      { recordId: input.recordId },
    );
  }
  if (response.content.t !== 'encrypted') {
    throw new ConnectedServiceStoredContentUnavailableError(
      'provider_account_usage_snapshot',
      'stored_content_corrupt',
      { recordId: input.recordId },
    );
  }
  const material = resolveCliAccountScopedPredecessorMaterial(input.credentials);
  if (!material) {
    throw new ConnectedServiceStoredContentUnavailableError(
      'provider_account_usage_snapshot',
      'encryption_material_unavailable',
      { recordId: input.recordId },
    );
  }
  let openedSnapshot: ProviderAccountUsageSnapshotV1 | null = null;
  try {
    openedSnapshot = openProviderAccountUsageEncryptedContentV4({
      material,
      content: response.content,
    });
  } catch {
    throw new ConnectedServiceStoredContentUnavailableError(
      'provider_account_usage_snapshot',
      'stored_content_corrupt',
      { recordId: input.recordId },
    );
  }
  if (!openedSnapshot) {
    throw new ConnectedServiceStoredContentUnavailableError(
      'provider_account_usage_snapshot',
      'stored_content_corrupt',
      { recordId: input.recordId },
    );
  }
  return {
    snapshot: parseProviderAccountUsageSnapshotForRecordId({
      value: openedSnapshot,
      recordId: input.recordId,
    }),
    sources: parseQualifiedUsageSources(response.sources),
  };
}

export type ProviderAccountUsageCurrentSourceHydrationDisposition = Readonly<{
  source: ConnectedServiceUsageSourceV1;
  status: 'hydrated_fresh' | 'hydrated_stale' | 'missing' | 'ownership_unproven';
  recordId?: ProviderAccountUsageRecordId;
}>;

export function buildProviderAccountUsageCurrentSourceKey(source: ConnectedServiceUsageSourceV1): string {
  const parsed = ConnectedServiceUsageSourceV1Schema.parse(source);
  return parsed.bindingKind === 'profile'
    ? JSON.stringify([parsed.serviceId, parsed.profileId, 'profile'])
    : JSON.stringify([
      parsed.serviceId,
      parsed.profileId,
      'group_member',
      parsed.groupId,
      parsed.groupGeneration ?? null,
    ]);
}

/**
 * Adapter seam for the bundled Agents ownership helper: it decides against
 * released scalar `supportedServiceIds`, while the local store's canonical
 * source keys are qualified contribution keys. A recognized built-in qualified
 * service is projected to its sole Protocol-owned released scalar inverse
 * before the ownership decision; a scalar key is preserved, and a qualified key
 * with no built-in inverse stays qualified so a direct
 * `providerId === serviceId` match can still prove ownership instead of
 * collapsing arbitrary local ids onto some scalar.
 */
function isProviderCompatibleWithConnectedServiceSource(input: Readonly<{
  providerId: string;
  source: ConnectedServiceUsageSourceV1;
}>): boolean {
  const qualified = parseQualifiedPluginContributionKey(input.source.serviceId);
  if (!qualified) {
    return isConnectedServiceUsageProviderCompatible({
      providerId: input.providerId,
      serviceId: input.source.serviceId,
    });
  }
  const legacyServiceId = readBuiltInLegacyConnectedServiceIdForQualifiedService(qualified);
  return isConnectedServiceUsageProviderCompatible({
    providerId: input.providerId,
    serviceId: legacyServiceId ?? input.source.serviceId,
  });
}

/**
 * Passively reconstructs canonical PAU state for exact V4 source links. The
 * scalar source is installed only as a local consumer projection after the
 * qualified record, record resolution, provider identity, and freshness agree.
 */
export async function hydrateProviderAccountUsageStoreFromCurrentSources(input: Readonly<{
  sources: Iterable<ProviderAccountUsageHydrationSource>;
  resolveRecordIdForSource: (
    source: QualifiedConnectedServiceUsageSourceV4,
  ) => Promise<ProviderAccountUsageCurrentSourceResolution | null>;
  api: ProviderAccountUsageHydrationApi;
  credentials: StoredCredentials;
  store: Pick<ProviderAccountUsageStore, 'recordSnapshot' | 'removeSource'>;
  nowMs: number;
  resolveUsageIdentity?: ProviderAccountUsageUsageIdentityResolver;
  resolveCurrentProviderAccountIdentityForSource?: ProviderAccountUsageCurrentSourceIdentityResolver;
}>): Promise<Readonly<{
  hydratedRecordIds: ProviderAccountUsageRecordId[];
  dispositions: ProviderAccountUsageCurrentSourceHydrationDisposition[];
}>> {
  const sourcesByKey = new Map<string, ProviderAccountUsageHydrationSource>();
  for (const rawSource of input.sources) {
    const local = ConnectedServiceUsageSourceV1Schema.safeParse(
      rawSource.localSource,
    );
    const qualified = QualifiedConnectedServiceUsageSourceV4Schema.safeParse(
      rawSource.qualifiedSource,
    );
    if (!local.success || !qualified.success) continue;
    sourcesByKey.set(buildProviderAccountUsageCurrentSourceKey(local.data), {
      localSource: local.data,
      qualifiedSource: qualified.data,
    });
  }

  const orderedSources = [...sourcesByKey.values()];
  if (orderedSources.length === 0) {
    return { hydratedRecordIds: [], dispositions: [] };
  }

  const hydratedRecordIds = new Set<ProviderAccountUsageRecordId>();
  const dispositions: ProviderAccountUsageCurrentSourceHydrationDisposition[] = [];
  const nowMs = Number.isFinite(input.nowMs)
    ? Math.max(0, Math.trunc(input.nowMs))
    : 0;
  const refuseSource = (source: ProviderAccountUsageHydrationSource): void => {
    input.store.removeSource(source.localSource);
    dispositions.push({ source: source.localSource, status: 'ownership_unproven' });
  };

  type ResolvePhaseOutcome =
    | Readonly<{ kind: 'resolved'; resolved: ProviderAccountUsageCurrentSourceResolution | null }>
    | Readonly<{ kind: 'ownership_unproven' }>
    | Readonly<{ kind: 'throw'; removeSource: boolean; error: unknown }>;

  const resolveOutcomes = await Promise.all(orderedSources.map(
    async (source): Promise<ResolvePhaseOutcome> => {
      try {
        return { kind: 'resolved', resolved: await input.resolveRecordIdForSource(source.qualifiedSource) };
      } catch (error) {
        const code = readActionErrorCodeV1(error);
        if (!canRetainUsageReadFailure(code ?? undefined)) {
          if (!isProviderAccountUsageOwnershipRefusalCode(code)) {
            return { kind: 'throw', removeSource: true, error };
          }
          return { kind: 'ownership_unproven' };
        }
        if (code) return { kind: 'throw', removeSource: false, error };
        return { kind: 'resolved', resolved: null };
      }
    },
  ));

  // Validate the signed source links before opening records.
  type ValidatedSourceResolution =
    | Readonly<{ kind: 'ownership_unproven' }>
    | Readonly<{ kind: 'missing' }>
    | Readonly<{
      kind: 'ready';
      recordId: ProviderAccountUsageRecordId;
      resolved: ProviderAccountUsageCurrentSourceResolution;
    }>;

  const validated: ValidatedSourceResolution[] = [];
  const distinctRecordIds = new Set<ProviderAccountUsageRecordId>();

  for (let index = 0; index < orderedSources.length; index += 1) {
    const source = orderedSources[index]!;
    const outcome = resolveOutcomes[index]!;
    if (outcome.kind === 'throw') {
      for (let prev = 0; prev < index; prev += 1) {
        if (validated[prev]?.kind === 'ownership_unproven') {
          refuseSource(orderedSources[prev]!);
        }
      }
      if (outcome.removeSource) {
        input.store.removeSource(source.localSource);
      }
      throw outcome.error;
    }
    if (outcome.kind === 'ownership_unproven') {
      validated.push({ kind: 'ownership_unproven' });
      continue;
    }
    const parsedRecordId = ProviderAccountUsageRecordIdSchema.safeParse(
      outcome.resolved?.recordId,
    );
    const resolvedSource = createStoredReadSchema(QualifiedConnectedServiceUsageSourceV4Schema).safeParse(
      outcome.resolved?.source,
    );
    if (!parsedRecordId.success) {
      validated.push({ kind: 'missing' });
      continue;
    }
    if (
      !resolvedSource.success
      || !sameQualifiedUsageSource(
        source.qualifiedSource,
        resolvedSource.data,
      )
    ) {
      validated.push({ kind: 'ownership_unproven' });
      continue;
    }
    validated.push({ kind: 'ready', recordId: parsedRecordId.data, resolved: outcome.resolved! });
    distinctRecordIds.add(parsedRecordId.data);
  }

  let accountMode: ReturnType<typeof resolveAccountEncryptionModeForHydration> | undefined;
  const records = new Map([...distinctRecordIds].map((recordId) => [recordId, (async () => {
    try {
      const hydrated = await openProviderAccountUsageSnapshotForHydration({
        api: input.api,
        credentials: input.credentials,
        recordId,
        accountEncryptionMode: await (accountMode ??= resolveAccountEncryptionModeForHydration(input.api)),
      });
      return { kind: 'opened', hydrated } as const;
    } catch (error) {
      return { kind: 'throw', error } as const;
    }
  })()]));
  const usageIdentities = new Map<string, ReturnType<ProviderAccountUsageUsageIdentityResolver>>();

  const prepared = await Promise.all(validated.map(async (entry, index) => {
    if (entry.kind !== 'ready') return entry;
    const source = orderedSources[index]!;
    const record = await records.get(entry.recordId)!;
    if (record.kind === 'throw') return record;
    const { hydrated } = record;
    if (!hydrated) return { kind: 'missing' } as const;

    const { resolved } = entry;
    const providerAccountId = resolved.providerAccountId.trim();
    const sourceProven = hydrated.sources.some((candidate) =>
      sameQualifiedUsageSource(candidate, source.qualifiedSource),
    );
    const accountIdentityProven = hydrated.snapshot.recordKey.subjectKind === 'account'
      && providerAccountId.length > 0
      && hydrated.snapshot.recordKey.accountSubjectId === providerAccountId;
    const freshnessProven = (resolved.fetchedAt === null
      || resolved.fetchedAt === hydrated.snapshot.fetchedAtMs)
      && (resolved.staleAfterMs === null
        || resolved.staleAfterMs === hydrated.snapshot.staleAfterMs);
    if (!sourceProven || !accountIdentityProven || !freshnessProven) {
      return { kind: 'ownership_unproven' } as const;
    }

    try {
      const service = source.qualifiedSource.ref.service;
      const serviceKey = buildQualifiedPluginContributionKey(service);
      let usageIdentityRead = usageIdentities.get(serviceKey);
      if (!usageIdentityRead && input.resolveUsageIdentity) {
        const resolveUsageIdentity = input.resolveUsageIdentity;
        usageIdentityRead = Promise.resolve().then(() => resolveUsageIdentity(service));
        usageIdentities.set(serviceKey, usageIdentityRead);
      }
      const usageIdentity = await usageIdentityRead;
      const current = input.resolveCurrentProviderAccountIdentityForSource
        ? await input.resolveCurrentProviderAccountIdentityForSource(source.qualifiedSource)
        : { providerAccountId, providerOrganizationId: null };
      const identityProven = isProviderAccountUsageIdentityMatch(hydrated.snapshot.recordKey, current, usageIdentity);
      const providerCompatible = Boolean(usageIdentity?.providerId)
        || isProviderCompatibleWithConnectedServiceSource({ providerId: hydrated.snapshot.providerId, source: source.localSource });
      if (identityProven && providerCompatible) return { ...entry, hydrated };
    } catch {
      return { kind: 'ownership_unproven' } as const;
    }
    return { kind: 'ownership_unproven' } as const;
  }));

  for (let index = 0; index < orderedSources.length; index += 1) {
    const source = orderedSources[index]!;
    const entry = prepared[index]!;
    if (entry.kind === 'throw') throw entry.error;
    if (entry.kind === 'ownership_unproven') {
      refuseSource(source);
      continue;
    }
    if (entry.kind === 'missing') {
      dispositions.push({ source: source.localSource, status: 'missing' });
      continue;
    }
    const { hydrated, resolved } = entry;
    input.store.recordSnapshot(hydrated.snapshot, {
      sources: [source.localSource],
    });
    hydratedRecordIds.add(entry.recordId);
    const fetchedAtMs = resolved.fetchedAt ?? hydrated.snapshot.fetchedAtMs;
    const staleAfterMs = resolved.staleAfterMs ?? hydrated.snapshot.staleAfterMs;
    const isFresh = isConnectedServiceQuotaObservationFresh({
      observedAtMs: fetchedAtMs,
      nowMs,
      maxAgeMs: staleAfterMs,
    });
    dispositions.push({
      source: source.localSource,
      status: isFresh ? 'hydrated_fresh' : 'hydrated_stale',
      recordId: entry.recordId,
    });
  }

  return {
    hydratedRecordIds: [...hydratedRecordIds],
    dispositions,
  };
}
