import { ActionsSettingsV1Schema } from './actionSettings.js';
import { describe, expect, it, vi } from 'vitest';

import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';
import { ActionIdSchema } from './actionIds.js';
import { createSessionMembershipReadFixture } from '../sessions/read/sessionReadBatchV1.testkit.js';
import { computeWorkspaceSyncPolicyDigest, type HandoffWorkspaceActionV1 } from '../sessions/control/handoff/workspaceSyncSchemas.js';

function createExecutor(overrides: Partial<ActionExecutorDeps> = {}) {
  // Dependencies represent host transport/effect boundaries; internal admission stays real.
  return createActionExecutor({  ...overrides } as ActionExecutorDeps);
}

describe('hands-off Action admission', () => {
  it('refuses handoff copy and new relationship effects while preserving no-transfer and linked handoffs', async () => {
    const issued: Array<Readonly<{ phase: 'preflight' | 'handoff'; workspaceAction?: HandoffWorkspaceActionV1 }>> = [];
    const executor = createExecutor({
      // These are the host's network/effect boundaries, not mocked admission logic.
      sessionHandoffTargetReplacementApprovalPreflight: async input => {
        issued.push({ phase: 'preflight', workspaceAction: input.workspaceAction });
        return { type: 'not_required' };
      },
      sessionHandoffStart: async input => {
        issued.push({ phase: 'handoff', workspaceAction: input.workspaceAction });
        return { ok: false, errorCode: 'handoff_transport_unavailable', error: 'handoff_transport_unavailable' };
      },
    });
    const context = { surface: 'rpc' as const, workspaceWrites: 'deny' as const,
      authority: 'account_automation' as const, actionRequestId: 'handoff-write-ceiling', serverId: 'home' };
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const contentPolicy = { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) };
    const writes: HandoffWorkspaceActionV1[] = [
      { kind: 'copy_once', contentPolicy },
      { kind: 'create_relationship', mode: 'keep_synced', contentPolicy, flushBeforeCommit: true },
    ];
    for (const workspaceAction of writes) {
      const input = { sessionId: 'source', targetMachineId: 'target', targetPath: '/target', workspaceAction };
      await expect(executor.prepare('session.handoff', input, context)).resolves.toMatchObject({
        kind: 'settled', result: { ok: false, errorCode: 'workspace_write_denied' },
      });
      await expect(executor.execute('session.handoff', input, context))
        .resolves.toMatchObject({ ok: false, errorCode: 'workspace_write_denied' });
    }
    expect(issued).toEqual([]);
    for (const workspaceAction of [{ kind: 'none' }, { kind: 'linked_workspace' }] as const) {
      await expect(executor.execute('session.handoff', {
        sessionId: 'source', targetMachineId: 'target', targetPath: '/target', workspaceAction,
      }, context)).resolves.toMatchObject({ ok: false, errorCode: 'handoff_transport_unavailable' });
    }
    expect(issued).toEqual([
      { phase: 'handoff', workspaceAction: { kind: 'none' } },
      { phase: 'handoff', workspaceAction: { kind: 'linked_workspace' } },
    ]);
  });

  it('admits session role edits only for the agent own or server-proved led sessions', async () => {
    const roleActionExecute = vi.fn(async () => ({ updated: true }));
    let accessible = true;
    const executor = createExecutor({ roleActionExecute,
      sessionRead: async ({ sessionIds }) => createSessionMembershipReadFixture(sessionIds, accessible ? ['report'] : []),
    });
    const context = { surface: 'agent' as const, defaultSessionId: 'session-self', workspaceWrites: 'allow' as const,
      agentStartContext: { caller: { kind: 'session' as const, sessionId: 'session-self', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine-1', directory: '/repo' }, ledSubtreeSessionIds: ['report'],
        workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'default' as const } };
    await expect(executor.execute('session.notes.set', { sessionId: 'unrelated', notes: 'task' }, context))
      .resolves.toMatchObject({ ok: false, errorCode: 'subtree_denied' });
    expect(roleActionExecute).not.toHaveBeenCalled();
    await expect(executor.execute('session.notes.set', { sessionId: 'report', notes: 'task' }, context))
      .resolves.toEqual({ ok: true, result: { updated: true } });
    const prepared = await executor.prepare('session.notes.set', { sessionId: 'report', notes: 'stale task' }, context);
    expect(prepared.kind).toBe('ready');
    if (prepared.kind !== 'ready') throw new Error('Expected admitted led Session notes');
    accessible = false;
    roleActionExecute.mockClear();
    await expect(prepared.invocation.run()).resolves.toMatchObject({ ok: false, errorCode: 'subtree_denied' });
    expect(roleActionExecute).not.toHaveBeenCalled();
    await expect(executor.execute('session.notes.set', { sessionId: 'session-self', notes: 'own task' }, context))
      .resolves.toMatchObject({ ok: true });
  });

  it('admits an originless Run only on its proven origin without applying start depth to a target write', async () => {
    const executor = createExecutor({ roleActionExecute: async () => ({ updated: true }) });
    const runContext = { surface: 'agent' as const, workspaceWrites: 'allow' as const,
      agentStartContext: { caller: { kind: 'originless' as const, runId: 'workflow-run', runDepth: 4, runOriginSessionId: 'session-self' },
        baseline: { machineId: 'machine-1', directory: '/repo' }, ledSubtreeSessionIds: [],
        workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'default' as const } };
    await expect(executor.execute('session.notes.set', { sessionId: 'session-self', notes: 'origin task' }, runContext))
      .resolves.toMatchObject({ ok: true });
    await expect(executor.execute('session.notes.set', { sessionId: 'report', notes: 'detached task' }, runContext))
      .resolves.toMatchObject({ ok: false, errorCode: 'subtree_denied' });
    await expect(executor.execute('session.notes.set', { sessionId: 'session-self', notes: 'unproved task' }, {
      ...runContext, agentStartContext: { ...runContext.agentStartContext,
        caller: { kind: 'originless', runId: 'workflow-run', runDepth: 4 } },
    })).resolves.toMatchObject({ ok: false, errorCode: 'subtree_denied' });
  });
  it('rechecks the live workspace ceiling when a prepared invocation finally dispatches', async () => {
    let workspaceWrites: 'allow' | 'deny' = 'allow';
    const scmActionExecute = vi.fn(async () => ({ success: true, alreadyInitialized: false }));
    const executor = createExecutor({ scmActionExecute, getCurrentWorkspaceWrites: () => workspaceWrites });
    const prepared = await executor.prepare('scm.repository.init', { cwd: '/repo' }, { surface: 'rpc', workspaceWrites: 'allow', bypassApprovals: true });
    expect(prepared.kind).toBe('ready');
    if (prepared.kind !== 'ready') throw new Error('Expected an admitted invocation');
    workspaceWrites = 'deny';
    await expect(prepared.invocation.run()).resolves.toMatchObject({ ok: false, errorCode: 'workspace_write_denied' });
    expect(scmActionExecute).not.toHaveBeenCalled();
  });
  it('asks before an Action writes with an Ask workspace limit despite an Account waiver', async () => {
    const actionId = 'scm.repository.init';
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'write-approval' }));
    const scmActionExecute = vi.fn(async () => ({ success: true, alreadyInitialized: false }));
    const executor = createExecutor({ approvalsCreate, scmActionExecute, readActionsSettings: () => ActionsSettingsV1Schema.parse({
      v: 1, approvalWaivedSurfaces: { [actionId]: ['rpc'] },
    }) });
    const result = await executor.execute(actionId, { cwd: '/repo' }, {
      surface: 'rpc', workspaceWrites: 'ask', serverId: 'home', runtimeAccountId: 'account', defaultSessionMachineId: 'machine',
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'write-approval' } });
    expect(scmActionExecute).not.toHaveBeenCalled();
  });

  it('asks before saving reviewed browser answers and refuses the save under Never', async () => {
    const actionId = 'browser.har.record.save';
    const runtimeActionExecute = vi.fn(async () => ({ ok: false as const, errorCode: 'host_called', error: 'host_called' }));
    const executor = createExecutor({ runtimeActionExecute, approvalsCreate: async () => ({ artifactId: 'har-approval' }),
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } }),
    });
    const ctx = { surface: 'agent', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'account',
      actionCaller: { kind: 'session', sessionId: 'self', starterDepth: 0, turnDepth: 0 } } as const;
    const input = { recordingFile: 'answers.har' };
    await expect(executor.execute(actionId, input, { ...ctx, workspaceWrites: 'ask' }))
      .resolves.toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'har-approval' } });
    await expect(executor.execute(actionId, input, { ...ctx, workspaceWrites: 'deny' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'workspace_write_denied' });
    expect(runtimeActionExecute).not.toHaveBeenCalled();
  });

  it('honors the calling Session’s saved Always Allow under an Ask workspace limit', async () => {
    const actionId = 'scm.repository.init';
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'write-approval' }));
    const scmActionExecute = vi.fn(async () => ({ success: true, alreadyInitialized: false }));
    const executor = createExecutor({ approvalsCreate, scmActionExecute,
      readSessionApprovalConsents: async () => ({ sessionId: 'self', rows: [{ actionId, audience: 'agent', mode: 'allowed' }] }),
    });
    await expect(executor.execute(actionId, { cwd: '/repo' }, { surface: 'agent', workspaceWrites: 'ask',
      authority: 'account_automation', actionCaller: { kind: 'session', sessionId: 'self', starterDepth: 0, turnDepth: 0 },
    })).resolves.toMatchObject({ ok: true, result: { success: true } });
    expect(approvalsCreate).not.toHaveBeenCalled();
  });

  it('asks when the live workspace limit tightens after preparing a write', async () => {
    let workspaceWrites: 'allow' | 'ask' = 'allow';
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'write-approval' }));
    const scmActionExecute = vi.fn(async () => ({ success: true, alreadyInitialized: false }));
    const executor = createExecutor({ approvalsCreate, scmActionExecute, getCurrentWorkspaceWrites: () => workspaceWrites });
    const prepared = await executor.prepare('scm.repository.init', { cwd: '/repo' }, {
      surface: 'rpc', bypassApprovals: true, serverId: 'home', runtimeAccountId: 'account', defaultSessionMachineId: 'machine',
    });
    expect(prepared.kind).toBe('ready');
    if (prepared.kind !== 'ready') throw new Error('Expected an admitted invocation');
    workspaceWrites = 'ask';
    const result = await prepared.invocation.run();
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'write-approval' } });
    expect(scmActionExecute).not.toHaveBeenCalled();
  });

  it('refuses a workspace-writing Action before approval and preserves read Actions', async () => {
    const scmActionExecute = vi.fn(async () => ({ success: true, alreadyInitialized: false }));
    const executor = createExecutor({ scmActionExecute, machinesList: async () => ({ items: [] }) });
    await expect(executor.execute('scm.repository.init', { cwd: '/repo' }, {
      surface: 'rpc', workspaceWrites: 'deny', bypassApprovals: true,
    })).resolves.toMatchObject({ ok: false, errorCode: 'workspace_write_denied' });
    expect(scmActionExecute).not.toHaveBeenCalled();
    await expect(executor.execute('machines.list', {}, {
      surface: 'cli', workspaceWrites: 'deny',
    })).resolves.toMatchObject({ ok: true, result: { items: [] } });
  });

  it.each(['deny', 'ask'] as const)('an agent cannot relax %s on its own Session, even with approval bypass', async workspaceWrites => {
    const executor = createExecutor();
    await expect(executor.execute(ActionIdSchema.parse('session.roles.override.set'), {
      sessionId: 'session-self', roleId: 'orchestrator', workspaceWrites: 'allow',
    }, {
      surface: 'agent', defaultSessionId: 'session-self', workspaceWrites, bypassApprovals: true,
    })).resolves.toMatchObject({ ok: false, errorCode: 'workspace_write_escalation_denied' });
  });

  it('allows an agent to tighten and a present user to relax through the role owner', async () => {
    const roleActionExecute = vi.fn(async () => ({ updated: true }));
    const executor = createExecutor({ roleActionExecute });
    await expect(executor.execute('session.roles.override.set', {
      sessionId: 'session-self', roleId: 'builder', workspaceWrites: 'deny',
    }, {
      surface: 'agent', defaultSessionId: 'session-self', workspaceWrites: 'allow',
      agentStartContext: { caller: { kind: 'session', sessionId: 'session-self', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine-1', directory: '/repo' }, ledSubtreeSessionIds: [],
        workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'default' },
    })).resolves.toMatchObject({ ok: true, result: { updated: true } });
    await expect(executor.execute('session.roles.override.set', {
      sessionId: 'session-self', roleId: 'builder', workspaceWrites: 'allow',
    }, {
      surface: 'ui', defaultSessionId: 'session-self', workspaceWrites: 'deny',
    })).resolves.toMatchObject({ ok: true, result: { updated: true } });
  });

  it('refuses workspace effects at prepare admission before creating an approval', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'approval' }));
    const scmActionExecute = vi.fn();
    const executor = createExecutor({ approvalsCreate, scmActionExecute, readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: Object.fromEntries(ActionIdSchema.options.map(actionId => [actionId, { approvalRequiredSurfaces: [context.surface ?? 'ui'] }])) }) });
    await expect(executor.prepare('scm.repository.init', { cwd: '/repo' }, {
      surface: 'rpc', workspaceWrites: 'deny',
    })).resolves.toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'workspace_write_denied' } });
    expect(approvalsCreate).not.toHaveBeenCalled();
    expect(scmActionExecute).not.toHaveBeenCalled();
  });
});
