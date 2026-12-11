import {
  AccountLimitsV1Schema,
  PlanDefinitionV1Schema,
} from '@happier-dev/protocol/plans/accountPlanV1';
import { z } from 'zod/mini';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
  buildHttpConditionalCacheKey,
  deleteConditionalHttpCacheEntry,
  readConditionalHttpCache,
  resolveHttpConditionalScope,
  runCoalescedConditionalHttpRequest,
  writeConditionalHttpCache,
} from '@/sync/api/httpConditionalCache';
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
        const scope = resolveHttpConditionalScope({
          namespace: 'home-plans',
          serverId: params.scope.serverId,
          accountId: params.scope.accountId,
          request: authority.request,
        });
        const cacheKey = buildHttpConditionalCacheKey(scope, '/v1/plans');
        return await runCoalescedConditionalHttpRequest<HomePlansRead>(
          cacheKey,
          async (sharedSignal) => {
            const cached = readConditionalHttpCache<HomePlans>(cacheKey);
            const response = await authority.request('/v1/plans', {
              method: 'GET',
              ...(cached ? { headers: { 'If-None-Match': cached.etag } } : {}),
              ...(params.signal ? { signal: sharedSignal } : {}),
            });
            if (response.status === 304 && cached) {
              return { kind: 'ready' as const, plans: cached.value };
            }
            if (response.status === 404) {
              deleteConditionalHttpCacheEntry(cacheKey);
              return { kind: 'unavailable' as const };
            }
            if (!response.ok) {
              if (response.status === 401 || response.status === 403) {
                deleteConditionalHttpCacheEntry(cacheKey);
              }
              return { kind: 'failed' as const };
            }
            const parsed = HomePlansSchema.safeParse(await response.json());
            if (!parsed.success) return { kind: 'failed' as const };
            const etag = response.headers?.get?.('etag')?.trim();
            writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: parsed.data } : null);
            return { kind: 'ready' as const, plans: parsed.data };
          },
          params.signal,
        );
      },
    );
  } catch {
    return { kind: 'unreachable' };
  }
}
