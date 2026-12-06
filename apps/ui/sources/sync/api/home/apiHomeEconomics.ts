import {
  HomeEconomicsPeriodV1Schema,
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
export type HomeEconomicsPeriodRead =
  | Readonly<{ kind: 'ready'; period: HomeEconomicsPeriodV1 }>
  | Readonly<{ kind: 'forbidden' }>
  | Readonly<{ kind: 'unavailable' }>
  | Readonly<{ kind: 'failed' }>;

/** `POST /v1/home/economics/period` for the exact Home and Account the console was opened for. */
export async function fetchHomeEconomicsPeriod(
  params: Readonly<{
    scope: ServerAccountScope;
    period: HomeEconomicsPeriodInputV1;
    signal?: AbortSignal;
  }>,
): Promise<HomeEconomicsPeriodRead> {
  return await runWithServerRequestAuthorityForServerAccountScope(
    {
      scope: params.scope,
      activeRequest: async (path, init) => await serverFetch(path, init),
    },
    async (authority) => {
      const response = await authority.request('/v1/home/economics/period', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params.period),
        ...(params.signal ? { signal: params.signal } : {}),
      });
      if (response.status === 403) return { kind: 'forbidden' as const };
      if (response.status === 404) return { kind: 'unavailable' as const };
      if (!response.ok) return { kind: 'failed' as const };
      const parsed = HomeEconomicsPeriodV1Schema.safeParse(
        await response.json(),
      );
      return parsed.success
        ? { kind: 'ready' as const, period: parsed.data }
        : { kind: 'failed' as const };
    },
  );
}
