import { describe, expect, it, vi } from 'vitest';
import { listActionSpecsForCatalogSurface } from './actionCatalog.js';
import { createActionExecutor } from './actionExecutor.js';
import { ACCOUNT_HOSTED_WORKFLOWS_SET_ACTION_ID_V1 as actionId } from './actionIds.js';
import { isPluginSurfaceExcludedActionId } from './pluginActionSurface.js';

describe('hosted Workflow custody Action', () => {
  it.each(['agent', 'mcp', 'cli', 'voice'] as const)('refuses %s even with present-user authority and approval bypass', async surface => {
    const setHostedWorkflows = vi.fn(async () => ({ enabled: true }));
    const executor = createActionExecutor({ accountHostedWorkflowsSetAction: setHostedWorkflows });
    const result = await executor.execute(actionId, { enabled: true }, { surface, authority: 'present_user', bypassApprovals: true });
    expect(result).toMatchObject({ ok: false, errorCode: 'action_disabled', details: { surface, reason: 'unsupported_surface' } });
    expect(setHostedWorkflows).not.toHaveBeenCalled();
    expect(listActionSpecsForCatalogSurface({ surface }).map(action => action.id)).not.toContain(actionId);
  });

  it('stays out of reach of plugins', () => {
    expect(isPluginSurfaceExcludedActionId(actionId)).toBe(true);
  });

  it('answers the present person with the stored choice', async () => {
    const executor = createActionExecutor({ accountHostedWorkflowsSetAction: async ({ input }) => input });
    expect(await executor.execute(actionId, { enabled: true }, { surface: 'ui', authority: 'present_user' }))
      .toEqual({ ok: true, result: { enabled: true } });
  });
});
