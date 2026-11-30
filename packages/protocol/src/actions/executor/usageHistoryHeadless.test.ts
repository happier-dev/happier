import { describe, expect, it } from 'vitest';

import { normalizeUsageQuery } from '../../inputs/usageQuery.js';
import { USAGE_HISTORY_ACTION_IDS } from '../../usage/usageActionIdsV1.js';
import { createActionExecutor, type ActionExecutorDeps } from '../actionExecutor.js';
import { clientActionUnavailable } from '../clientDispatchV1.js';

describe('Usage History without an answering client', () => {
  it('uses the admitted Account History owner after a no-client result', async () => {
    const request = { query: normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } }), operation: 'read' };
    const result = { status: 'complete', progress: { selected: 1, notRead: 0, completed: 1, failed: 0 } } as const;
    const deps = {
      usageActions: { history: async () => result, query: async () => { throw new Error('Unexpected Usage query'); } },
      clientActionExecute: async ({ actionId, context, execute }) =>
        context.surface === 'ui' ? execute() : clientActionUnavailable(actionId),
    } satisfies Partial<ActionExecutorDeps>;
    const executor = createActionExecutor(deps as ActionExecutorDeps);
    const caller = { authority: 'account_automation', bypassApprovals: true } as const;
    expect(await executor.execute(USAGE_HISTORY_ACTION_IDS.read, request, { ...caller, surface: 'ui' }))
      .toEqual({ ok: true, result });
    for (const surface of ['cli', 'mcp', 'agent'] as const) {
      expect(await executor.execute(USAGE_HISTORY_ACTION_IDS.read, request, { ...caller, surface }))
        .toEqual({ ok: true, result });
    }
  });

  it('keeps an issued client refusal terminal', async () => {
    const request = { query: normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } }), operation: 'read' };
    const refused = { ok: false, errorCode: 'permission_denied', error: 'permission_denied' } as const;
    const deps = {
      usageActions: {
        history: async () => { throw new Error('Unexpected headless History read'); },
        query: async () => { throw new Error('Unexpected Usage query'); },
      },
      clientActionExecute: async () => refused,
    } satisfies Partial<ActionExecutorDeps>;
    expect(await createActionExecutor(deps as ActionExecutorDeps).execute(USAGE_HISTORY_ACTION_IDS.read, request,
      { authority: 'account_automation', bypassApprovals: true, surface: 'agent' })).toEqual(refused);
  });
});
