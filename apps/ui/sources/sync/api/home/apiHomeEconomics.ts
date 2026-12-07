import {
  HomeEconomicsCsvV1Schema,
  HomeEconomicsPeriodV1Schema,
  HomeEconomicsOverviewV1Schema,
  type HomeEconomicsOverviewInputV1,
  type HomeEconomicsOverviewV1,
  type HomeEconomicsCsvV1,
  type HomeEconomicsPeriodInputV1,
  type HomeEconomicsPeriodV1,
} from '@happier-dev/protocol/home/economics';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { serverFetch } from '@/sync/http/client';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';

/**
 * One period's revenue, cost and fixed costs on this Home, as the server answered it. `forbidden`: the Home refused
 * this Account (owners only); `unavailable`: the Home sells no plans; `failed`: it could not be read now.
 */
export type HomeEconomicsReadResult<T> =
  | Readonly<{ kind: 'ready'; period: T }>
  | Readonly<{ kind: 'forbidden' }>
  | Readonly<{ kind: 'unavailable' }>
  | Readonly<{ kind: 'failed' }>;

type EconomicsRequest<Input> = Readonly<{
    scope: ServerAccountScope;
    period: Input;
    signal?: AbortSignal;
}>;

export type HomeEconomicsOverviewRead = HomeEconomicsReadResult<HomeEconomicsOverviewV1>;

export async function fetchHomeEconomicsOverview(params: EconomicsRequest<HomeEconomicsOverviewInputV1>): Promise<HomeEconomicsOverviewRead> {
  return await fetchEconomics(params, '/v1/home/economics/overview', HomeEconomicsOverviewV1Schema);
}

export async function fetchHomeEconomicsPeriod(params: EconomicsRequest<HomeEconomicsPeriodInputV1>): Promise<HomeEconomicsReadResult<HomeEconomicsPeriodV1>> {
  return await fetchEconomics(params, '/v1/home/economics/period', HomeEconomicsPeriodV1Schema);
}

export async function fetchHomeEconomicsCsv(params: EconomicsRequest<HomeEconomicsOverviewInputV1>): Promise<HomeEconomicsReadResult<HomeEconomicsCsvV1>> {
  return await fetchEconomics(params, '/v1/home/economics/csv', HomeEconomicsCsvV1Schema);
}

/** Use the exact Home and Account the console was opened for. */
async function fetchEconomics<Input, Result>(
  params: EconomicsRequest<Input>, path: string,
  schema: { safeParse(value: unknown): { success: true; data: Result } | { success: false } },
): Promise<HomeEconomicsReadResult<Result>> {
  return await runWithServerRequestAuthorityForServerAccountScope(
    {
      scope: params.scope,
      activeRequest: async (path, init) => await serverFetch(path, init),
    },
    async (authority) => {
      const response = await authority.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params.period),
        ...(params.signal ? { signal: params.signal } : {}),
      });
      if (response.status === 403) return { kind: 'forbidden' as const };
      if (response.status === 404) return { kind: 'unavailable' as const };
      if (!response.ok) return { kind: 'failed' as const };
      const parsed = schema.safeParse(
        await response.json(),
      );
      return parsed.success
        ? { kind: 'ready' as const, period: parsed.data }
        : { kind: 'failed' as const };
    },
  );
}
