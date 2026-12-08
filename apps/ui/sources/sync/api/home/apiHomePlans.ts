import {
  AccountLimitsV1Schema,
  PlanDefinitionV1Schema,
} from '@happier-dev/protocol/plans/accountPlanV1';
import { z } from 'zod/mini';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { serverFetch } from '@/sync/http/client';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';

/**
 * What this client reads of a Home's public `GET /v1/plans`: the limits everyone has there without a plan, and the
 * plans that Home has configured, each with its own limits and prices, in the Home's order.
 */
const HomePlansSchema = z.object({
  baseLimits: AccountLimitsV1Schema,
  plans: z.array(PlanDefinitionV1Schema),
});
export type HomePlans = z.infer<typeof HomePlansSchema>;

/**
 * `unavailable`: the Home sells no plans (404); `unreachable`: no answer was obtained; `failed`: it answered something
 * this client cannot read.
 */
export type HomePlansRead =
  | Readonly<{ kind: 'ready'; plans: HomePlans }>
  | Readonly<{ kind: 'unavailable' }>
  | Readonly<{ kind: 'unreachable' }>
  | Readonly<{ kind: 'failed' }>;

/** `GET /v1/plans` of the exact Home a console was opened for, which may not be the active one. */
export async function fetchHomePlans(
  params: Readonly<{ scope: ServerAccountScope; signal?: AbortSignal }>,
): Promise<HomePlansRead> {
  try {
    return await runWithServerRequestAuthorityForServerAccountScope(
      {
        scope: params.scope,
        activeRequest: async (path, init) => await serverFetch(path, init),
      },
      async (authority) => {
        const response = await authority.request('/v1/plans', {
          method: 'GET',
          ...(params.signal ? { signal: params.signal } : {}),
        });
        if (response.status === 404) return { kind: 'unavailable' as const };
        if (!response.ok) return { kind: 'failed' as const };
        const parsed = HomePlansSchema.safeParse(await response.json());
        return parsed.success
          ? { kind: 'ready' as const, plans: parsed.data }
          : { kind: 'failed' as const };
      },
    );
  } catch {
    return { kind: 'unreachable' };
  }
}
