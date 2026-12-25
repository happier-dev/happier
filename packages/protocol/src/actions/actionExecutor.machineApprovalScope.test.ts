import { describe, expect, it } from 'vitest';
import { createActionExecutor } from './actionExecutor.js';
import { getActionSpec } from './actionSpecs.js';
import { ActionsSettingsV1Schema, setScopedActionApprovalPreference } from './actionSettings.js';
import { MachineAgentIsolationReadyPreviewV1Schema } from '../machines/agentIsolationV1.js';
import { readActionApprovalScopeAdmissionV1 } from './executor/approvalScope.js';
import { resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import type { ActionExecutorContext, ActionExecutorDeps } from './executor/types.js';

describe('declared Machine approval scope', () => {
  it('uses the original runtime target for Machine-specific Ask on nested and detached Agent starts', async () => {
    for (const [actionId, input] of [
      ['session.spawn_new', { executionTarget: { serverId: 'home', machineId: 'target' } }],
      ['execution.run.start', { sessionId: null }],
      ['subagents.delegate.start', {}],
    ] as const) {
      const settings = setScopedActionApprovalPreference({ actionId, scope: { kind: 'machine', machineId: 'target' },
        surface: 'agent', mode: 'required', settings: ActionsSettingsV1Schema.parse({ v: 1, actions: {} }) });
      const spec = getActionSpec(actionId);
      const context: ActionExecutorContext = { surface: 'agent', serverId: 'home', executionRunTargetMachineId: 'target' };
      const admission = await readActionApprovalScopeAdmissionV1({ actionId, spec, input, context, deps: {}, phase: 'prepare',
        isSameHome: (left, right) => left === right });
      expect(admission, actionId).toMatchObject({ approvalScope: { kind: 'machine', machineId: 'target' } });
      if ('ok' in admission) throw new Error(admission.errorCode);
      expect(resolveActionApprovalRouting({ actionId, spec, input, context, settings, ...admission }).required, actionId).toBe(true);
      const other = await readActionApprovalScopeAdmissionV1({ actionId, spec,
        input: actionId === 'session.spawn_new' ? { executionTarget: { serverId: 'home', machineId: 'other' } } : input,
        context: { ...context, executionRunTargetMachineId: 'other' }, deps: {}, phase: 'prepare',
        isSameHome: (left, right) => left === right });
      if ('ok' in other) throw new Error(other.errorCode);
      expect(resolveActionApprovalRouting({ actionId, spec, input, context, settings, ...other }).required, actionId).toBe(false);
    }
  });

  it('resolves Send approval against the target Session Machine and preserves a typed lookup refusal', async () => {
    const actionId = 'session.message.send';
    const spec = getActionSpec(actionId);
    const input = { sessionId: 'recipient', message: 'Hello' };
    const actionsSettings = setScopedActionApprovalPreference({ actionId, scope: { kind: 'machine', machineId: 'recipient-machine' },
      surface: 'agent', mode: 'required', settings: ActionsSettingsV1Schema.parse({ v: 1, actions: {} }) });
    const context: ActionExecutorContext = { surface: 'agent', serverId: 'home', defaultSessionId: 'source', actionsSettings };
    const deps: ActionExecutorDeps = { sessionStatusGet: async ({ sessionId }) => ({ session: { machineId: sessionId === 'recipient' ? 'recipient-machine' : 'source-machine' } }) };
    const admission = await readActionApprovalScopeAdmissionV1({ actionId, spec, input, context, deps, phase: 'prepare',
      isSameHome: (left, right) => left === right });
    expect(admission).toMatchObject({ approvalScope: { kind: 'machine', machineId: 'recipient-machine' } });
    expect(await readActionApprovalScopeAdmissionV1({ actionId, spec, input, context: { ...context, actionsSettings: undefined,
      sessionApprovalConsents: { sessionId: 'source', rows: [{ actionId, audience: 'agent', mode: 'ask_first',
        scope: { kind: 'machine', machineId: 'recipient-machine' } }] } }, deps, phase: 'prepare',
      isSameHome: (left, right) => left === right })).toMatchObject({ approvalScope: { kind: 'machine', machineId: 'recipient-machine' } });
    expect(await readActionApprovalScopeAdmissionV1({ actionId, spec, input, context: { ...context,
      approvedActionReplay: { machineApproval: { actionId, scope: { kind: 'machine', machineId: 'recipient-machine' } } } },
      deps: { sessionStatusGet: async () => { throw new Error('Replay must consume the admitted target'); } }, phase: 'replay',
      isSameHome: (left, right) => left === right })).toMatchObject({ approvalScope: { kind: 'machine', machineId: 'recipient-machine' } });
    expect(await readActionApprovalScopeAdmissionV1({ actionId, spec, input, context,
      deps: { sessionStatusGet: async () => ({ ok: false, errorCode: 'session_access_denied', error: 'session_access_denied' }) }, phase: 'prepare',
      isSameHome: (left, right) => left === right })).toMatchObject({ ok: false, errorCode: 'session_access_denied' });
  });

  it('lets a per-Machine preference decide confirmation only for the admitted target Machine', async () => {
    const actionId = 'machines.agentIsolation.set';
    const calls: string[] = [];
    // The target-daemon transport is the boundary; admission, scope resolution and policy stay real.
    const executor = createActionExecutor({ machineAgentIsolationAction: async ({ actionId, input }: { actionId: string; input: { machineId: string } }) => {
      if (actionId === 'machines.agentIsolation.preview') return MachineAgentIsolationReadyPreviewV1Schema.parse({
        kind: 'ready', policy: { enabled: false }, metadataVersion: 1, status: { kind: 'disabled' },
        plan: { roots: [], ancestorAcls: [], sessionsToReplace: 0, requiresAdmin: true, planDigest: 'digest' },
      });
      calls.push(input.machineId);
      return { kind: 'unchanged', metadataVersion: 1, status: { kind: 'disabled' } };
    } } as never);
    const input = (machineId: string) => ({ serverId: 'home', machineId, enabled: true, expectedMetadataVersion: 1,
      expectedPolicy: { enabled: false }, expectedPlanDigest: 'digest' });
    const actionsSettings = setScopedActionApprovalPreference({ actionId, scope: { kind: 'machine', machineId: 'vps-1' },
      surface: 'cli', mode: 'waived', settings: ActionsSettingsV1Schema.parse({ v: 1,
        // The person wants to be asked after typing this command, except on the Machine below.
        actions: { [actionId]: { approvalRequiredSurfaces: ['cli'] } } }) });
    const context = { surface: 'cli' as const, authority: 'present_user' as const, serverId: 'home', actionsSettings };
    const waived = await executor.prepare(actionId, input('vps-1'), context);
    const other = await executor.prepare(actionId, input('shop-prod'), context);
    expect(waived.kind).toBe('ready');
    if (waived.kind === 'ready') await waived.invocation.run();
    expect(calls).toEqual(['vps-1']);
    expect(other).toMatchObject({ kind: 'settled', result: { ok: false } });
    expect(calls).toEqual(['vps-1']);
    expect(getActionSpec(actionId).approvalScope).toBe('machine');
  });
});
