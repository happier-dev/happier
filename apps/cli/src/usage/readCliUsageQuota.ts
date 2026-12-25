import type { AccountProfile } from '@happier-dev/protocol/account/profile';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol';
import { getUsageQueryKey, resolveUsageQueryPeriod, type UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { projectUsageQuotaCoverage, projectUsageQuotaSourceCoverage, projectUsageQuotaAccountSources, type UsageQuotaCoverageRead, type UsageQuotaSourceSnapshot } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import type { readQualifiedProviderAccountUsageHeadsV4, QualifiedProviderAccountUsageHeadV4 } from '@/api/client/qualifiedConnectedAccountApi';
import type { createPendingResetStartsBatchReader } from '@/api/session/pendingQueueV2Transport';

/** `false` when no query in the read wants the work waiting on a reset. */
export type CliUsagePendingResetStartsReader = ReturnType<typeof createPendingResetStartsBatchReader> | false;

type ReadQuota = NonNullable<NonNullable<ActionExecutorDeps['usageActions']>['readQuota']>;

/** Use the request's admitted registry; standalone Actions may serve a different Account than local login. */
export async function readCliUsageServiceCapabilities(accounts: readonly AccountProfile['connectedAccountsV4'][number][]) {
  if (accounts.length === 0) return () => undefined;
  const { readAdmittedAgentCatalogSnapshotForRequest } = await import('@/agent/catalog/snapshot');
  const active = await readAdmittedAgentCatalogSnapshotForRequest();
  const registry = active ?? await (async () => {
    const { resolveMergedContributionRegistry } = await import('@/plugins/projection/registry/merged');
    return resolveMergedContributionRegistry({
      pluginIds: [...new Set(accounts.map(account => account.ref.service.pluginId))],
      accountStorageDependencies: { readCredentials: async () => null },
    });
  })();
  return (service: AccountProfile['connectedAccountsV4'][number]['ref']['service']) => {
    const descriptor = registry.connectedAccountDescriptorsById.get(buildQualifiedPluginContributionKey(service))?.definition;
    return descriptor ? descriptor.capabilities ?? [] : undefined;
  };
}

/** Messages no account holds are listed once, by the first account that read them. */
function listUnboundWaitingWorkOnce(rows: readonly UsageQuotaCoverageRead[]): readonly UsageQuotaCoverageRead[] {
  let listed = false;
  return rows.map(row => {
    if (row.value?.waitingWork?.status !== 'available' || !row.value.waitingWork.unboundEntries) return row;
    if (!listed) {
      listed = true;
      return row;
    }
    const { unboundEntries: _listed, ...waitingWork } = row.value.waitingWork;
    return { ...row, value: { ...row.value, waitingWork } };
  });
}

/** Share equivalent finite reads without attaching another period's page or continuation. */
export async function readCliUsageQuota(input: Readonly<{
  queries: readonly UsageQuery[];
  accounts: readonly AccountProfile['connectedAccountsV4'][number][];
  nowMs: number;
  context: ActionExecutorContext;
  readQuota: (request: Parameters<ReadQuota>[0], context: ActionExecutorContext,
    head?: PromiseSettledResult<QualifiedProviderAccountUsageHeadV4>,
    readPendingResetStarts?: CliUsagePendingResetStartsReader) => ReturnType<ReadQuota>;
  createPendingResetStartsBatchReader?: (sources: Parameters<typeof createPendingResetStartsBatchReader>[0]) =>
    ReturnType<typeof createPendingResetStartsBatchReader>;
  readQuotaHeads?: (refs: Parameters<typeof readQualifiedProviderAccountUsageHeadsV4>[0]['refs'],
    range?: Parameters<typeof readQualifiedProviderAccountUsageHeadsV4>[0]['range']) => ReturnType<typeof readQualifiedProviderAccountUsageHeadsV4>;
  includeDaySummariesInHeads?: boolean;
}>): Promise<ReadonlyMap<string, UsageQuotaSourceSnapshot>> {
  const groups = new Map<string, { history?: NonNullable<Parameters<ReadQuota>[0]['history']>; queries: UsageQuery[] }>();
  for (const query of input.queries) {
    if (query.includeQuota === false) continue;
    const period = resolveUsageQueryPeriod(query, input.nowMs);
    const range = { startAtMs: period.startMs ?? 0, endAtMs: period.endMs ?? input.nowMs };
    // Keep quota.get's finite-page contract; a cursor is evidence of partial coverage.
    const history = query.includeQuotaHistory && range.endAtMs > range.startAtMs ? { range, pageSize: 100 } : undefined;
    const key = history ? `${range.startAtMs}:${range.endAtMs}` : 'head';
    const group = groups.get(key);
    if (group) group.queries.push(query);
    else groups.set(key, { history, queries: [query] });
  }
  if (groups.size === 0) return new Map();
  const { accounts, unavailable } = projectUsageQuotaAccountSources(input.accounts, await readCliUsageServiceCapabilities(input.accounts));
  const wantsPendingWork = (group: Readonly<{ queries: readonly UsageQuery[] }>) => group.queries.some(query => query.includeQuotaPendingWork !== false);
  const readPendingResetStarts = [...groups.values()].some(wantsPendingWork) && input.createPendingResetStartsBatchReader?.(accounts.map(({ ref }) => ({ bindingKind: 'account', ref })));
  const refs = accounts.map(({ ref }) => ref);
  const historyGroup = [...groups.values()].find(group => group.history);
  const headReads = new Map<string, ReturnType<typeof readQualifiedProviderAccountUsageHeadsV4>>();
  const snapshots = await Promise.all([...groups.values()].map(async group => {
    // Head-only slices can use the current record in a ranged response.
    // Only attach summaries to a slice that asked for that exact range.
    const range = input.includeDaySummariesInHeads === false ? undefined : (group.history ?? historyGroup?.history)?.range;
    let headRead: ReturnType<typeof readQualifiedProviderAccountUsageHeadsV4> | undefined;
    if (refs.length > 0 && input.readQuotaHeads) {
      const key = range ? `${range.startAtMs}:${range.endAtMs}` : 'head';
      headRead = headReads.get(key);
      if (!headRead) {
        headRead = input.readQuotaHeads(refs, range).catch(reason => refs.map(() => ({ status: 'rejected' as const, reason })));
        headReads.set(key, headRead);
      }
    }
    const rangedHeads = await headRead;
    // A summary refusal must not prevent a head-only sibling opening its record.
    // Use the ordinary scalar path for only the rows whose ranged read refused.
    const heads = !group.history && range
      ? rangedHeads?.map(head => head.status === 'fulfilled' ? head : undefined)
      : rangedHeads;
    const rows = await Promise.all(accounts.map(async ({ ref }, index): Promise<UsageQuotaCoverageRead> => {
      const source = { bindingKind: 'account' as const, ref };
      const result = await input.readQuota({ source, ...(group.history ? { history: group.history } : {}) }, input.context, heads?.[index],
        wantsPendingWork(group) ? readPendingResetStarts : false);
      const settledAtMs = Date.now();
      const sourceKey = `quota:${createCanonicalJsonSigningInput(source)}`;
      if ('ok' in result) return { value: null, state: { source: sourceKey,
        status: result.errorCode === 'unsupported' ? 'unsupported' : 'error',
        errorCode: result.errorCode ?? 'usage_quota_read_failed',
      } };
      return { value: result, state: projectUsageQuotaSourceCoverage(sourceKey, result, settledAtMs, group.history !== undefined) };
    }));
    const snapshot = unavailable ?? projectUsageQuotaCoverage(listUnboundWaitingWorkOnce(rows), 'available');
    return group.queries.map(query => [getUsageQueryKey(query), snapshot] as const);
  }));
  return new Map(snapshots.flat());
}
