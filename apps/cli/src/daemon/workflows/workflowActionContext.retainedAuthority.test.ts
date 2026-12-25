import { describe, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { admitAgentStartV1 } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, type MachineReachV1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { materializeWorkflowAcceptedSnapshotV1, readWorkflowAcceptedActionStartDepthV1, readWorkflowRunLeafStartRequestV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { WorkflowAcceptedAuthorizationV1Schema, WorkflowAcceptedOriginV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { AutomationTriggerIdSchema, deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol';
import { buildWorkflowActionContext, createWorkflowActionContextResolver } from './workflowActionContext';

describe('retained Workflow authority at local Action execution', () => {
  it('carries the admitted person’s Session policy without changing Workflow transport authority', () => {
    const authorization = WorkflowAcceptedAuthorizationV1Schema.parse({ admittedPermissionCeiling: 'default',
      principal: { kind: 'host' } });
    const policy = { surface: 'cli', authority: 'present_user' } as const;
    const authenticatedStarterV1 = { requestRef: 'request', requester: { serverId: 'home', accountId: 'starter' } };
    const context = buildWorkflowActionContext({ runId: 'run', authorization,
      origin: { kind: 'direct', actionPolicy: policy, authenticatedStarterV1 } });
    expect(context).toMatchObject({ surface: 'agent', authority: 'account_automation',
      actionCaller: { authenticatedStarterV1, authenticatedStarterPolicySurface: 'cli' } });
    const unstamped = buildWorkflowActionContext({ runId: 'run', authorization,
      origin: { kind: 'direct', actionPolicy: policy } });
    expect(unstamped.actionCaller).not.toHaveProperty('authenticatedStarterPolicySurface');
  });

  it.each([
    { source: { kind: 'saved' as const, definitionId: 'saved-hunt', revision: { headerVersion: 2, bodyVersion: 2 }, savedBy: null }, workflowId: 'saved-hunt' },
    { source: { kind: 'automation' as const, automationId: 'schedule', definitionId: 'saved-hunt', revision: { headerVersion: 2, bodyVersion: 2 }, savedBy: null }, workflowId: 'saved-hunt' },
    { source: { kind: 'inline' as const }, workflowId: undefined },
    { source: { kind: 'inline' as const, sourceArtifactId: 'grant-lineage-only' }, workflowId: undefined },
    { source: { kind: 'automation' as const, automationId: 'inline-schedule' }, workflowId: undefined },
    { source: { kind: 'catalog' as const, ref: 'builtin:repository-review', version: 1 }, workflowId: undefined },
  ])('retains the accepted saved source without inventing identity for $source.kind', ({ source, workflowId }) => {
    const execution = { runId: 'run-attempt-2', source,
      authorization: WorkflowAcceptedAuthorizationV1Schema.parse({ admittedPermissionCeiling: 'read-only', principal: { kind: 'host' } }) };
    expect(buildWorkflowActionContext(execution).actionCaller).toMatchObject({ kind: 'workflowRun', runId: 'run-attempt-2',
      ...(workflowId ? { workflowId } : {}) });
    if (!workflowId) expect(buildWorkflowActionContext(execution).actionCaller).not.toHaveProperty('workflowId');
  });
  it('retains tightening for inherited origin profiles and clears it on an explicit step choice', () => {
    const origin = WorkflowAcceptedOriginV1Schema.parse({ kind: 'direct', actionPolicy: {
      authority: 'account_automation', approvalProfileId: 'picked', approvalProfileTeamOrGroupDerived: true } });
    const authorization = WorkflowAcceptedAuthorizationV1Schema.parse({ admittedPermissionCeiling: 'default',
      principal: { kind: 'host' } });
    const execution = { runId: 'run', authorization, origin };
    expect(buildWorkflowActionContext(execution)).toMatchObject({ approvalProfileId: 'picked', approvalProfileTeamOrGroupDerived: true });
    expect(buildWorkflowActionContext({ ...execution, approvalProfileId: 'picked' })).toMatchObject({
      approvalProfileId: 'picked', approvalProfileTeamOrGroupDerived: false, approvalProfileChange: true });
    expect(buildWorkflowActionContext({ ...execution, approvalProfileId: null })).toMatchObject({
      approvalProfileId: null, approvalProfileTeamOrGroupDerived: false });
  });
  describe('a profile saved in the Workflow of a Run that a trigger started', () => {
    const triggerId = AutomationTriggerIdSchema.parse('trigger');
    const own = { kind: 'person' as const, accountId: 'owner' };
    const agent = { kind: 'agent' as const, accountId: 'owner', sessionId: 'session' };
    const other = { kind: 'person' as const, accountId: 'member' };
    const asks = (change: Partial<Parameters<typeof buildWorkflowActionContext>[0]>, savedBy: typeof own | typeof agent | null = own) =>
      buildWorkflowActionContext({ runId: 'run', sourceKey: '$root', sessionStartup: true,
        source: { kind: 'automation', automationId: 'automation', definitionId: 'saved', revision: { headerVersion: 1, bodyVersion: 1 }, savedBy },
        authorization: WorkflowAcceptedAuthorizationV1Schema.parse({ admittedPermissionCeiling: 'default', principal: { kind: 'host' } }),
        origin: WorkflowAcceptedOriginV1Schema.parse({ kind: 'direct', actionPolicy: { authority: 'account_automation' },
          authenticatedStarterV1: { requestRef: 'run', requester: { serverId: 'home', accountId: 'owner' } } }),
        automationCause: { kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 1, occurredAt: 1,
          occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor: 1 } }),
          evidence: { scheduledFor: 1 } },
        approvalProfileId: 'builtin:full-trust', workflowApprovalProfileSource: 'step', ...change }).approvalProfileChange === true;

    it.each(['step', 'workflow'] as const)('is the person’s own choice in the %s', workflowApprovalProfileSource => {
      expect(asks({ workflowApprovalProfileSource })).toBe(false);
      expect(asks({ workflowApprovalProfileSource }, agent)).toBe(true);
      expect(asks({ workflowApprovalProfileSource }, other)).toBe(true);
      expect(asks({ workflowApprovalProfileSource }, null)).toBe(true);
    });
    it('is the person’s own choice inside another Workflow only when they saved all of them', () => {
      expect(asks({ sourceKey: 'child', frozenChildrenSavedBy: { child: own } })).toBe(false);
      expect(asks({ sourceKey: 'child', frozenChildrenSavedBy: { child: agent } })).toBe(true);
      expect(asks({ sourceKey: 'child', frozenChildrenSavedBy: { child: own, around: other } })).toBe(true);
      expect(asks({ sourceKey: 'child', frozenChildrenSavedBy: { child: own } }, agent)).toBe(true);
      expect(asks({ sourceKey: 'child' })).toBe(true);
    });
    it('asks when the person set the trigger to ask', () => {
      expect(asks({ origin: WorkflowAcceptedOriginV1Schema.parse({ kind: 'direct', triggerAsks: true, actionPolicy: { authority: 'account_automation' },
        authenticatedStarterV1: { requestRef: 'run', requester: { serverId: 'home', accountId: 'owner' } } }) })).toBe(true);
    });
    it('asks when only a Team default brings the profile, although the person saved the Workflow', () => {
      const teamDefault = WorkflowAcceptedOriginV1Schema.parse({ kind: 'direct', actionPolicy: { authority: 'account_automation',
        approvalProfileId: 'builtin:full-trust', approvalProfileTeamOrGroupDerived: true },
        authenticatedStarterV1: { requestRef: 'run', requester: { serverId: 'home', accountId: 'owner' } } });
      expect(asks({ origin: teamDefault, workflowApprovalProfileSource: undefined })).toBe(true);
      expect(asks({ origin: teamDefault, workflowApprovalProfileSource: 'step' })).toBe(false);
    });
    it('asks when nobody chose it in the Workflow, or when nobody knows who wrote it', () => {
      expect(asks({ workflowApprovalProfileSource: undefined })).toBe(true);
      expect(asks({ workflowApprovalProfileSource: 'trigger' })).toBe(true);
      expect(asks({ source: { kind: 'automation', automationId: 'inline' } })).toBe(true);
    });
    it('is the person’s own choice in steps they wrote straight into the trigger', () => {
      const wrote = (inlineSavedBy: typeof own | typeof agent) => ({ source: { kind: 'automation' as const, automationId: 'inline', inlineSavedBy } });
      expect(asks(wrote(own))).toBe(false);
      expect(asks(wrote(agent))).toBe(true);
      expect(asks(wrote(other))).toBe(true);
    });
  });
  it('keeps the original restricted PAT grant effective after accepted-context serialization', async () => {
    const grant = ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
      actions: { families: [], ids: ['machines.setup.plan'] } });
    const original = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'original-pat-root', binding: {
      serverIdentityId: 'home', accountId: 'requester', principalId: 'requester', credentialId: 'pat', grant,
      custodianAccountId: 'custodian', machineId: 'machine', installationId: 'installation',
      actionId: 'machines.setup.plan', requestId: 'root-request', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' }, admittedMachineRole: 'manage',
    } });
    const authorization = WorkflowAcceptedAuthorizationV1Schema.parse(JSON.parse(JSON.stringify({
      admittedPermissionCeiling: 'default', principal: {
        kind: 'api', accountId: 'requester', principalId: 'requester', credentialId: 'pat',
      }, externalActionExecutionAuthorization: original,
    })));
    const context = buildWorkflowActionContext({ runId: 'run', authorization });
    const result = await createActionExecutor({}).execute('machines.setup.apply', {
      homeId: 'home', machineId: 'machine', targets: [{ homeId: 'home', machineId: 'machine',
        sources: [{ kind: 'direct', setup: {} }], recipePlans: [], desiredRevision: 0 }],
    }, context);
    expect(result).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    expect(context.externalActionExecutionAuthorization).toEqual(original);
    expect(() => buildWorkflowActionContext({ runId: 'run', authorization: {
      admittedPermissionCeiling: 'default', principal: authorization.principal,
    } })).toThrow('run_access_denied');
  });

  it('carries starter machineDriveReach through accepted Workflow authorization into drive leaves (session.message.send)', async () => {
    const runDrive = async (machineDriveReach: MachineReachV1, targetSessionId: 's-m1' | 's-m2') => {
      const starterContext = {
        caller: { kind: 'session' as const, sessionId: 'starter-session', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'm1', directory: '/repo' },
        ledSubtreeSessionIds: ['s-m1', 's-m2'],
        workDepthLimit: 4,
        roles: {},
        callerPermissionCeiling: 'default' as const,
        machineDriveReach,
      };
      const materialized = await materializeWorkflowAcceptedSnapshotV1({
        definition: {
          version: 1,
          defaults: {},
          inputs: [],
          blocks: [
            {
              id: 'drive',
              kind: 'action',
              actionId: 'session.message.send',
              input: {
                sessionId: { kind: 'literal', value: targetSessionId },
                message: { kind: 'literal', value: 'hello from workflow' },
              },
            },
          ],
        },
        context: {
          actionCaller: { kind: 'session', sessionId: 'starter-session', starterDepth: 0, turnDepth: 0 },
          source: { kind: 'inline' },
          inputs: {},
          machineId: 'm1',
          executionTarget: { kind: 'session' },
          workspaceTarget: { project: { machineId: 'm1', directory: '/repo', checkoutRootPath: '/repo' } },
          authorization: { principal: { kind: 'session', sessionId: 'starter-session' } },
        },
        admission: {
          kind: 'agent',
          admitRun: async ({ permissionCeiling }) =>
            admitAgentStartV1(
              DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
              { kind: 'workflow_run', facts: { machineId: 'm1', directory: '/repo', permissionMode: permissionCeiling } },
              starterContext,
            ),
          admitLeaf: async () => {
            throw new Error('drive-only workflow has no agent-start leaves');
          },
        },
        effects: {
          resolveTargetAvailability: async () => true,
          readActionContract: async () => ({
            inputSchema: { type: 'object', properties: { sessionId: { type: 'string' }, message: { type: 'string' } }, required: ['sessionId', 'message'] },
            outputSchema: { type: 'object' },
            retrySafe: false,
          }),
        },
      });
      expect(materialized).toMatchObject({ ok: true });
      if (!materialized.ok) throw new Error('expected materialized snapshot');

      const resolveContext = createWorkflowActionContextResolver(
        async () => ({
          effects: { resolveTargetAvailability: async () => true },
          agentStartPolicySnapshot: {
            policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
            workDepthLimit: 4,
            allowLists: { allowedRoleIds: null, allowedAgentTargetKeys: null },
          },
        }) as never,
      );
      const actionContext = await resolveContext({
        runId: 'wf-drive-run',
        invocationRecordId: 'inv-1',
        authorization: materialized.snapshot.authorization,
        workspace: materialized.snapshot.workspaceTarget.project,
        workDepth: materialized.snapshot.workDepth,
        originSessionId: 'starter-session',
      });

      const sessionSendMessage = vi.fn(async () => ({ status: 'accepted', localId: 'msg-1' }));
      const executor = createActionExecutor({
        sessionSendMessage,
        sessionRead: async ({ sessionIds: [sessionId] }) => ({
          id: sessionId,
          active: true,
          metadata: { machineId: sessionId === 's-m2' ? 'm2' : 'm1', path: '/repo', parentSessionId: 'starter-session' },
        }),
        sessionStatusGet: async ({ sessionId }) => ({
          session: { id: sessionId, active: true, machineId: sessionId === 's-m2' ? 'm2' : 'm1' },
        }),
      });
      const result = await executor.execute(
        'session.message.send',
        { sessionId: targetSessionId, message: 'hello from workflow' },
        { ...actionContext, bypassApprovals: true },
      );
      return { result, sessionSendMessage, authorization: materialized.snapshot.authorization };
    };

    // Starter on m1 with "this" machine reach driving Session on m2 must be refused.
    const denied = await runDrive({ kind: 'own_machine' }, 's-m2');
    expect(denied.authorization).toMatchObject({
      machineDriveReach: { kind: 'own_machine' },
      machineDriveReachCallerMachineId: 'm1',
    });
    expect(denied.result).toMatchObject({ ok: false, errorCode: 'machine_reach_denied' });
    expect(denied.sessionSendMessage).not.toHaveBeenCalled();

    // Same starter driving Session on m1 succeeds.
    const sameMachine = await runDrive({ kind: 'own_machine' }, 's-m1');
    expect(sameMachine.result, JSON.stringify(sameMachine.result)).toMatchObject({ ok: true });
    expect(sameMachine.sessionSendMessage).toHaveBeenCalledTimes(1);

    // Starter with "any" reach driving Session on m2 succeeds.
    const anyReach = await runDrive({ kind: 'any' }, 's-m2');
    expect(anyReach.result, JSON.stringify(anyReach.result)).toMatchObject({ ok: true });
    expect(anyReach.sessionSendMessage).toHaveBeenCalledTimes(1);
  });

  it('carries starter machineDriveReach into deferred-Machine Agent-start leaves (session.spawn_new)', async () => {
    const runDeferredSpawn = async (machineDriveReach: MachineReachV1, resolvedMachineId: 'm1' | 'm2') => {
      const starterContext = {
        caller: { kind: 'session' as const, sessionId: 'starter-session', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'm1', directory: '/repo' },
        ledSubtreeSessionIds: [],
        workDepthLimit: 4,
        roles: {},
        callerPermissionCeiling: 'default' as const,
        machineDriveReach,
      };
      const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
      const materialized = await materializeWorkflowAcceptedSnapshotV1({
        definition: {
          version: 1,
          defaults: {},
          inputs: [],
          blocks: [
            {
              id: 'pick',
              kind: 'wait',
              document: { text: 'Choose a machine', references: [], attachments: [] },
            },
            {
              id: 'spawn',
              kind: 'action',
              actionId: 'session.spawn_new',
              input: {
                executionTarget: { kind: 'result', producer: { blockId: 'pick', scope: { kind: 'current' } }, path: [] },
                directory: { kind: 'literal', value: { kind: 'path', path: '/repo' } },
                agentTarget: { kind: 'literal', value: agentTarget },
              },
            },
          ],
        },
        context: {
          actionCaller: { kind: 'session', sessionId: 'starter-session', starterDepth: 0, turnDepth: 0 },
          source: { kind: 'inline' },
          inputs: {},
          machineId: 'm1',
          executionTarget: { kind: 'session' },
          workspaceTarget: { project: { machineId: 'm1', directory: '/repo', checkoutRootPath: '/repo' } },
          authorization: { principal: { kind: 'session', sessionId: 'starter-session' } },
        },
        admission: {
          kind: 'agent',
          admitLeaf: async (leaf) =>
            admitAgentStartV1(
              DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
              readWorkflowRunLeafStartRequestV1(leaf),
              starterContext,
            ),
        },
        effects: {
          resolveTargetAvailability: async () => true,
          readActionContract: async () => ({
            inputSchema: { type: 'object' },
            outputSchema: { type: 'object' },
            retrySafe: false,
          }),
        },
      });
      expect(materialized).toMatchObject({ ok: true });
      if (!materialized.ok) throw new Error('expected materialized snapshot');

      const spawnLeaf = materialized.snapshot.materializedLeaves.find((leaf) => leaf.blockId === 'spawn')!;
      expect(readWorkflowAcceptedActionStartDepthV1(materialized.snapshot, spawnLeaf)).toBeUndefined();

      const resolveContext = createWorkflowActionContextResolver(
        async () => ({
          effects: { resolveTargetAvailability: async () => true },
          agentStartPolicySnapshot: {
            policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
            workDepthLimit: 4,
            allowLists: { allowedRoleIds: null, allowedAgentTargetKeys: null },
          },
        }) as never,
      );
      const actionContext = await resolveContext({
        runId: 'wf-spawn-run',
        authorization: materialized.snapshot.authorization,
        workspace: materialized.snapshot.workspaceTarget.project,
        workDepth: materialized.snapshot.workDepth,
      });

      const sessionSpawnNew = vi.fn(async () => ({ type: 'pending' as const, retryWithSameCreationKey: true as const, outcome: 'accepted' as const }));
      const executor = createActionExecutor({
        sessionSpawnNew,
      });
      const result = await executor.execute(
        'session.spawn_new',
        {
          creationKey: `wf-spawn-${resolvedMachineId}`,
          executionTarget: { serverId: 'server', machineId: resolvedMachineId },
          directory: { kind: 'path', path: '/repo' },
          agentTarget,
        },
        { ...actionContext, serverId: 'server', bypassApprovals: true },
      );
      return { result, sessionSpawnNew, authorization: materialized.snapshot.authorization };
    };

    // Starter on m1 with "this" machine reach resolving deferred spawn to m2 must be refused.
    const denied = await runDeferredSpawn({ kind: 'own_machine' }, 'm2');
    expect(denied.authorization).toMatchObject({
      machineDriveReach: { kind: 'own_machine' },
      machineDriveReachCallerMachineId: 'm1',
    });
    expect(denied.result).toMatchObject({ ok: false, errorCode: 'machine_reach_denied' });
    expect(denied.sessionSpawnNew).not.toHaveBeenCalled();

    // Resolving deferred spawn to m1 succeeds.
    const sameMachine = await runDeferredSpawn({ kind: 'own_machine' }, 'm1');
    expect(sameMachine.result, JSON.stringify(sameMachine.result)).toMatchObject({ ok: true });
    expect(sameMachine.sessionSpawnNew).toHaveBeenCalledTimes(1);

    // Starter with "any" reach resolving deferred spawn to m2 succeeds.
    const anyReach = await runDeferredSpawn({ kind: 'any' }, 'm2');
    expect(anyReach.result, JSON.stringify(anyReach.result)).toMatchObject({ ok: true });
    expect(anyReach.sessionSpawnNew).toHaveBeenCalledTimes(1);
  });
});
