import { expect, it } from 'vitest';

import { getActionSpec, isWorkflowStepActionSpecV1 } from '../actions/actionSpecs.js';
import { MACHINE_DETAIL_ACTION_ID_V1 } from '../actions/actionIds.js';
import { prepareActionCompletionV1 } from '../actions/actionCompletion.js';
import { createActionExecutor, type ActionExecutorDeps } from '../actions/actionExecutor.js';
import { normalizeUsageQuery } from '../inputs/usageQuery.js';
import { normalizeStrictJsonValue } from '../json/strictJsonValue.js';
import { resolveUsagePageAggregation } from './resolveUsagePageAggregation.js';
import { UsageAnalyticsQueryResponseSchema } from './usageAnalyticsContracts.js';
import { USAGE_QUERY_ACTION_ID_V1 } from './usageActionIdsV1.js';
import { bundledUsageModelPriceCatalog } from './usageModelPriceCatalog.js';

it('completes a Workflow Usage query with the admitted Accounting totals', async () => {
  const input = {
    period: { startMs: 100, endMs: 200 },
    includeQuota: false, includeComparison: false, includeCoach: false,
    includeSessionEvidence: false, includeTranscriptEvidence: false, includeWorkEvidence: false,
  };
  const query = normalizeUsageQuery(input);
  const tokens = { input: 10, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 };
  const accounting = UsageAnalyticsQueryResponseSchema.parse({
    v: 1, totals: { eventCount: 1, tokens, cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } },
  });
  const reply = resolveUsagePageAggregation({
    queries: [query], accounting: [{ query, value: accounting, status: 'available' }],
  }, bundledUsageModelPriceCatalog);
  // Only the authenticated Account transport is substituted. The real Usage aggregation,
  // Action executor and Workflow settlement consume the same reply as the live path.
  const executor = createActionExecutor({ usageActions: { query: async () => reply } } as ActionExecutorDeps);
  const executed = await executor.execute(USAGE_QUERY_ACTION_ID_V1, { queries: [input] }, { surface: 'agent' });

  expect(executed.ok).toBe(true);
  expect(prepareActionCompletionV1(getActionSpec(USAGE_QUERY_ACTION_ID_V1).completion, executed)).toMatchObject({
    kind: 'completed', value: { results: [{ accounting: { totals: { tokens } } }] },
  });
});

it('completes Workflow Machine details without an absent host', async () => {
  const spec = getActionSpec(MACHINE_DETAIL_ACTION_ID_V1);
  expect(isWorkflowStepActionSpecV1(spec)).toBe(true);
  const details = { status: 'ready', machineId: 'worker', lastSeenAt: null, metadataVersion: 1, platform: 'linux' };
  const executor = createActionExecutor({
    machineDetail: async () => ({ ...details, host: undefined }),
  } as ActionExecutorDeps);
  const executed = await executor.execute(spec.id, { machineId: 'worker' }, {
    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
  });
  expect(executed).toMatchObject({ ok: true, result: details });
  expect(executed).toHaveProperty('result.host', undefined);
  expect(prepareActionCompletionV1(spec.completion, executed)).toStrictEqual({
    kind: 'completed', value: normalizeStrictJsonValue(details),
  });
});
