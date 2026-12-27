import { describe, expect, it, vi } from 'vitest';

import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';
import { MANAGED_SESSION_HOOKS_ACTION_ID_V1 } from './actionIds.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { doesExternalActionConsumeRequesterAccountContentV1, getActionSpec } from './actionSpecs.js';
import { resolveActionCatalogSurfaceProjection } from './actionCatalog.js';
import { PluginSessionHookAgentPluginInputSchema } from './specs/pluginSessionHooks.js';
import type { ApprovalRequest } from '../approvals/approvalRequestV1.js';

function createDeps() {
  return {
    executionRunStart: vi.fn(async () => ({})),
    executionRunList: vi.fn(async () => ({})),
    executionRunGet: vi.fn(async () => ({})),
    detachedExecutionRunSend: vi.fn(async () => ({})),
    executionRunStop: vi.fn(async () => ({})),
    executionRunAction: vi.fn(async () => ({})),
    executionRunWait: vi.fn(async () => ({})),
    sessionOpen: vi.fn(async () => ({})),
    sessionFork: vi.fn(async () => ({})),
    sessionRollback: vi.fn(async () => ({})),
    sessionSpawnNew: vi.fn(async () => ({})),
    pathsListRecent: vi.fn(async () => ({ items: [] })),
    machinesList: vi.fn(async () => ({ items: [] })),
    serversList: vi.fn(async () => ({ items: [] })),
    reviewEnginesList: vi.fn(async () => ({ items: [] })),
    agentsBackendsList: vi.fn(async () => ({ items: [] })),
    agentsModelsList: vi.fn(async () => ({ items: [] })),
    sessionSendMessage: vi.fn(async () => ({})),
    sessionPermissionRespond: vi.fn(async () => ({})),
    sessionUserActionAnswer: vi.fn(async () => ({})),
    sessionTargetPrimarySet: vi.fn(async () => ({})),
    sessionTargetTrackedSet: vi.fn(async () => ({})),
    sessionList: vi.fn(async () => ({})),
    sessionActivityGet: vi.fn(async () => ({})),
    resetGlobalVoiceAgent: vi.fn(),
    pluginSessionHookManagementAction: vi.fn<NonNullable<ActionExecutorDeps['pluginSessionHookManagementAction']>>(
      async () => ({ ok: true, rows: [], nextCursor: null, diagnostics: [] })),
  };
}

describe('createActionExecutor (plugin session hooks)', () => {
  it('only demands requester Account content when the first hook page requests sources', () => {
    const actionId = 'plugins.sessionHooks.status.get';
    const input = { intent: 'passive_inventory', includeAutoLinkSources: true };
    expect(doesExternalActionConsumeRequesterAccountContentV1({ actionId, input })).toBe(true);
    expect(doesExternalActionConsumeRequesterAccountContentV1({ actionId, input: { ...input, cursor: 'next-page' } })).toBe(false);
    expect(doesExternalActionConsumeRequesterAccountContentV1({ actionId, input: { intent: 'passive_inventory' } })).toBe(false);
  });

  it.each(['ui', 'cli', 'mcp'] as const)('returns the typed managed Session hook outcome on %s', async surface => {
    const outcome = { ok: false, diagnostic: { code: 'session_unavailable', retryable: false } };
    const executor = createActionExecutor({
      ...createDeps(),
      manageSessionHooks: async () => outcome,
    } as unknown as ActionExecutorDeps);
    await expect(executor.execute(MANAGED_SESSION_HOOKS_ACTION_ID_V1, {
      sessionId: 'live-session', operation: 'list',
    }, { surface, authority: 'present_user' })).resolves.toEqual({ ok: true, result: outcome });
  });

  it('keeps managed Session hooks away from API tokens', async () => {
    const manageSessionHooks = vi.fn();
    const executor = createActionExecutor({ ...createDeps(), manageSessionHooks } as unknown as ActionExecutorDeps);
    await expect(executor.execute(MANAGED_SESSION_HOOKS_ACTION_ID_V1, {
      sessionId: 'live-session', operation: 'list',
    }, { surface: 'api', authority: 'present_user' })).resolves.toMatchObject({ ok: false, errorCode: 'action_disabled' });
    expect(manageSessionHooks).not.toHaveBeenCalled();
  });

  it('carries the person\'s managed Session hook switch straight to the Session and preserves the vendor policy refusal', async () => {
    const outcome = { ok: false, diagnostic: { code: 'permission_denied', retryable: false } } as const;
    const toggle = vi.fn(async () => outcome);
    const confirm = vi.fn(async () => true);
    const executor = createActionExecutor({ manageSessionHooks: toggle, presentUserActionConfirmation: confirm });
    const input = { sessionId: 'live-session', operation: 'set_enabled', hookId: 'managed:enforced', enabled: false };
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      serverId: 'server-one', runtimeAccountId: 'account-one' } as const;
    await expect(executor.execute(MANAGED_SESSION_HOOKS_ACTION_ID_V1, input, context))
      .resolves.toEqual({ ok: true, result: outcome });
    expect(confirm).not.toHaveBeenCalled();
    expect(toggle).toHaveBeenCalledWith(input, expect.objectContaining({ surface: 'ui' }));
    const ask = ActionsSettingsV1Schema.parse({ v: 1, actions: { [MANAGED_SESSION_HOOKS_ACTION_ID_V1]: { approvalRequiredSurfaces: ['ui'] } } });
    await executor.execute(MANAGED_SESSION_HOOKS_ACTION_ID_V1, input, { ...context, actionsSettings: ask });
    expect(confirm).toHaveBeenCalledOnce();
  });

  it.each(['agent', 'mcp'] as const)('presents the exact Machine hook preview for a %s install proposal', async surface => {
    const actionId = 'plugins.sessionHooks.install';
    const agent = { pluginId: 'author.example', localId: 'codex' };
    const installPreview = {
      previewId: `hook-install-preview:v1:${'a'.repeat(64)}`,
      targets: [{ targetId: 'configuration', absolutePath: '/agents/config.json', changes: [{
        kind: 'append_json_array_entry', collectionId: 'hooks', eventId: 'started', nativeEventName: 'SessionStart',
        entry: { matcher: 'main', hooks: [{ type: 'command', command: 'happier hook --event started', timeout: 1 }] },
      }] }],
    };
    const requests: ApprovalRequest[] = [];
    const transport = vi.fn<NonNullable<ActionExecutorDeps['pluginSessionHookManagementAction']>>(async args => {
      if (args.actionId !== 'plugins.sessionHooks.status.get') throw new Error('Hooks changed before approval');
      return { ok: true, rows: [{ agent, status: { state: 'not_installed', installPreview } }],
        nextCursor: null, diagnostics: [] };
    });
    const executor = createActionExecutor({ pluginSessionHookManagementAction: transport,
      observeActionExecution: async () => {},
      approvalsCreate: async ({ request }) => { requests.push(request); return { artifactId: 'hook-approval' }; },
      approvalsGet: async () => requests[0] ?? null,
      approvalsWaitForDecision: async ({ request }) => ({ decision: 'reject', request }),
      approvalsUpdate: async () => ({ ok: true }),
    });
    const context = { surface, authority: 'account_automation', serverId: 'home', runtimeAccountId: 'requester',
      externalActionTarget: { kind: 'machine', machineId: 'machine-one' } } as const;
    await expect(executor.prepare(actionId, { agent }, context))
      .resolves.toMatchObject({ kind: 'settled', result: { ok: true, result: { kind: 'approval_request_created' } } });
    expect(requests).toMatchObject([{ actionArgs: { agent, expectedPreviewId: installPreview.previewId, installPreview } }]);
    const observed = await executor.execute('approval.request.get', { artifactId: 'hook-approval' }, context);
    expect(observed).toMatchObject({ ok: true, result: { request: { actionArgs: { agent, expectedPreviewId: installPreview.previewId } } } });
    expect(JSON.stringify(observed)).not.toContain(installPreview.targets[0].absolutePath);
    expect(transport).toHaveBeenCalledOnce();
    const spec = getActionSpec(actionId);
    expect(resolveActionCatalogSurfaceProjection(spec, surface).inputSchema.safeParse({ agent }).success).toBe(true);
    expect(resolveActionCatalogSurfaceProjection(spec, 'ui').inputSchema.safeParse({ agent }).success).toBe(false);
    expect(resolveActionCatalogSurfaceProjection(spec, surface).inputSchema.safeParse({ agent,
      expectedPreviewId: installPreview.previewId, installPreview }).success).toBe(false);
  });

  it.each(['install', 'disable', 'enable', 'uninstall'] as const)('admits UI %s through configurable shared approval', async operation => {
    const actionId = `plugins.sessionHooks.${operation}` as const;
    const transport = vi.fn(async () => ({ ok: true, status: operation === 'uninstall'
      ? { state: 'not_installed' } : { state: 'installed_enabled', installationId: 'installation-one' } }));
    const confirm = vi.fn(async () => false);
    const executor = createActionExecutor({ ...createDeps(), pluginSessionHookManagementAction: transport,
      presentUserActionConfirmation: confirm } as unknown as ActionExecutorDeps);
    const input = { agent: { pluginId: 'author.example', localId: 'codex' }, ...(operation === 'install'
      ? { expectedPreviewId: `hook-install-preview:v1:${'a'.repeat(64)}` }
      : { installationId: 'installation-one' }) };
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      serverId: 'server-one', runtimeAccountId: 'account-one', externalActionTarget: { kind: 'machine', machineId: 'machine-one' } } as const;
    const defaultResult = await executor.execute(actionId, input, context);
    if (operation === 'install' || operation === 'uninstall') {
      expect(defaultResult).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
      expect(transport).not.toHaveBeenCalled();
      expect(confirm).toHaveBeenCalledTimes(1);
    } else {
      expect(defaultResult).toMatchObject({ ok: true, result: { ok: true } });
      expect(confirm).not.toHaveBeenCalled();
    }
    const waived = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: ['ui'] } });
    expect(await executor.execute(actionId, input, { ...context, actionsSettings: waived }))
      .toMatchObject({ ok: true, result: { ok: true } });
    const writes = transport.mock.calls.length;
    const ask = ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } });
    // A person's explicit Ask is answered in place; declining it stops before native effects.
    expect(await executor.execute(actionId, input, { ...context, actionsSettings: ask }))
      .toMatchObject({ ok: false, errorCode: 'approval_canceled' });
    expect(transport).toHaveBeenCalledTimes(writes);
  });
  it.each(['agent', 'mcp', 'cli'] as const)('PARITY2 reads hook inventory on %s without approval or plugin identity binding', async (surface) => {
    const deps = createDeps();
    const executor = createActionExecutor(deps as unknown as ActionExecutorDeps);
    const input = { intent: 'install_preview', agent: { pluginId: 'author.example', localId: 'codex' } } as const;
    await expect(executor.execute('plugins.sessionHooks.status.get', input, { surface, authority: 'account_automation' }))
      .resolves.toEqual({ ok: true, result: { ok: true, rows: [], nextCursor: null, diagnostics: [] } });
    expect(deps.pluginSessionHookManagementAction).toHaveBeenCalledWith({ actionId: 'plugins.sessionHooks.status.get', input });
  });

  it('binds the caller plugin identity and routes through the canonical management dependency', async () => {
    const deps = createDeps();
    const signal = new AbortController().signal;
    const executor = createActionExecutor(deps as unknown as ActionExecutorDeps);

    const context = {
      surface: 'plugin',
      actionCaller: { kind: 'plugin', pluginId: 'author.example' },
      signal,
      bypassApprovals: true,
    } as const;

    await expect(executor.execute('plugins.sessionHooks.status.get', { intent: 'passive_inventory' }, context))
      .resolves.toMatchObject({ ok: true });
    expect(deps.pluginSessionHookManagementAction).toHaveBeenLastCalledWith({
      actionId: 'plugins.sessionHooks.status.get',
      input: expect.objectContaining({ intent: 'passive_inventory' }),
      signal,
    });

    expect(vi.mocked(deps.pluginSessionHookManagementAction).mock.lastCall?.[0]).not.toHaveProperty('input.agent');

    await expect(executor.execute('plugins.sessionHooks.status.get', {
      intent: 'install_preview', agent: { localId: 'author.example/codex' },
    }, context)).resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(deps.pluginSessionHookManagementAction).toHaveBeenCalledOnce();

    using parseAgent = vi.spyOn(PluginSessionHookAgentPluginInputSchema._zod, 'run');
    const result = await executor.execute('plugins.sessionHooks.status.get', {
      intent: 'install_preview', agent: { localId: 'codex' },
    }, context);

    expect(result.ok).toBe(true);
    expect(deps.pluginSessionHookManagementAction).toHaveBeenLastCalledWith({
      actionId: 'plugins.sessionHooks.status.get',
      input: {
        intent: 'install_preview',
        agent: { pluginId: 'author.example', localId: 'codex' },
      },
      signal,
    });
    expect(parseAgent).toHaveBeenCalledOnce();
  });
});
