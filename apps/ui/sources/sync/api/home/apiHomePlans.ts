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
import { throwIfAborted } from '@/utils/runtime/abortSignals';

/**
 * What this client reads of a Home's public `GET /v1/plans`: the limits everyone has there without a plan, how
 * many days an ended plan's history limits stay, and the plans that Home has configured, each with its own limits and
 * prices, in the Home's order.
 */
const HomePlansSchema = z.object({
  baseLimits: AccountLimitsV1Schema,
  graceDays: z.int().check(z.minimum(0)),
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
        ...(params.signal ? { signal: params.signal } : {}),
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
            // The shared read can outlive the borrower that acquired this carrier.
            const releaseCarrier = authority.transferCarrierCustody?.();
            try {
              const cached = readConditionalHttpCache<HomePlans>(cacheKey);
              const response = await authority.request('/v1/plans', {
                method: 'GET',
                ...(cached ? { headers: { 'If-None-Match': cached.etag } } : {}),
                signal: sharedSignal,
              });
              throwIfAborted(sharedSignal);
              if (response.status === 304 && cached) {
                return { kind: 'ready', plans: cached.value };
              }
              if (response.status === 404) {
                deleteConditionalHttpCacheEntry(cacheKey);
                return { kind: 'unavailable' };
              }
              if (!response.ok) {
                if (response.status === 401 || response.status === 403) {
                  deleteConditionalHttpCacheEntry(cacheKey);
                }
                return { kind: 'failed' };
              }
              const body = await response.json();
              throwIfAborted(sharedSignal);
              const parsed = HomePlansSchema.safeParse(body);
              if (!parsed.success) return { kind: 'failed' };
              const etag = response.headers?.get?.('etag')?.trim();
              writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: parsed.data } : null);
              return { kind: 'ready', plans: parsed.data };
            } finally {
              await releaseCarrier?.().catch(() => {
                console.warn('Failed to release the Home Plans request carrier');
              });
            }
          },
          params.signal,
        );
      },
    );
  } catch {
    return { kind: 'unreachable' };
  }
}
