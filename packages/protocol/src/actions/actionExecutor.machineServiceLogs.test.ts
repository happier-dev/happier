import { describe, expect, it } from 'vitest';
import { createActionExecutor } from './actionExecutor.js';
import { ActionIdSchema } from './actionIds.js';
import { getActionSpec } from './actionSpecs.js';
import { ActionsSettingsV1Schema, setScopedActionApprovalPreference, type ActionApprovalScopeV1 } from './actionSettings.js';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '../approvals/approvalRequestV1.js';
import { decideApprovalRequestTransition } from '../approvals/approvalRequestTransition.js';
import { readActionApprovalScopeAdmissionV1 } from './executor/approvalScope.js';

describe('Machine service log Action', () => {
  it('runs a finite exact-service command through Action policy and preserves its result', async () => {
    const requests: unknown[] = [];
    let daemonReply: unknown = { exitCode: 7, stdout: 'literal output', stderr: 'command diagnostic' };
    const scope = { kind: 'environment' as const, environmentId: 'environment' };
    // The target daemon is the boundary; shared admission and output parsing stay real.
    const executor = createActionExecutor({
      machineServiceScope: async () => scope,
      machineServiceExec: async request => {
        requests.push(request.input);
        return daemonReply;
      },
    });
    const actionId = 'machines.services.exec';
    const input = { serverId: 'home', machineId: 'machine',
      target: { kind: 'current', serviceId: 'environment/db', expectedGeneration: 'generation-1' },
      mode: 'exec', argv: ['printf', '%s', 'literal; $(not-a-host-shell)'] };
    const settings = setScopedActionApprovalPreference({ actionId, scope, surface: 'cli', mode: 'waived',
      settings: ActionsSettingsV1Schema.parse({ v: 1, actions: {} }) });
    const context = { surface: 'cli' as const, serverId: 'home', actionsSettings: settings };
    expect(await executor.execute(actionId, input, context))
      .toMatchObject({ ok: true, result: { exitCode: 7, stdout: 'literal output', stderr: 'command diagnostic' } });
    expect(requests).toEqual([input]);
    expect(await executor.execute(actionId, { ...input, serverId: 'other' }, context))
      .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
    expect(requests).toHaveLength(1);

    daemonReply = { exitCode: 'not-an-exit-code' };
    expect(await executor.execute(actionId, input, context))
      .toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
    daemonReply = { ok: false, errorCode: 'service_generation_changed', error: 'service_generation_changed' };
    expect(await executor.execute(actionId, input, context)).toMatchObject(daemonReply);
  });

  it.each(['machines.services.control', 'machines.services.exec'] as const)(
    'replays approved %s for an Environment service using its persisted environmentApprovalScope without re-resolving scope',
    async actionId => {
      const scope = { kind: 'environment' as const, environmentId: 'env-prod' };
      const input = actionId === 'machines.services.control'
        ? { serverId: 'home', machineId: 'machine', serviceId: 'env-prod/db', expectedGeneration: 'gen-1', operation: 'stop' as const }
        : { serverId: 'home', machineId: 'machine',
            target: { kind: 'current' as const, serviceId: 'env-prod/db', expectedGeneration: 'gen-1' },
            mode: 'exec' as const, argv: ['pg_isready'] };
      let stored: ApprovalRequestV2 | undefined;
      let scopeCalls = 0;
      const dispatches: Array<{ input: unknown; approvalScope?: ActionApprovalScopeV1 }> = [];
      // Approval persistence, session outcome delivery, and the target daemon are the boundaries; scope admission and replay stay real.
      const executor = createActionExecutor({
        isApprovalExecutionOriginCurrent: async () => true,
        sessionSendMessage: async () => ({ status: 'accepted' as const, localId: 'local-1' }),
        approvalsCreate: async ({ request }) => {
          stored = ApprovalRequestV2Schema.parse(request);
          return { artifactId: `approval-${actionId}` };
        },
        approvalsGet: async () => stored ?? null,
        approvalsUpdate: async ({ request, expectedStatus }) => {
          if (!stored) throw new Error('Missing stored approval request');
          const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
          if (!transition.ok) return transition;
          stored = ApprovalRequestV2Schema.parse(request);
          return { ok: true };
        },
        machineServiceScope: async () => {
          scopeCalls += 1;
          return scope;
        },
        machineServiceControl: async request => {
          dispatches.push({ input: request.input, approvalScope: request.approvalScope });
          return { kind: 'observed', serviceId: 'env-prod/db', generation: 'gen-1', state: 'stopped',
            operation: { operationId: 'control-op-1' } };
        },
        machineServiceExec: async request => {
          dispatches.push({ input: request.input, approvalScope: request.approvalScope });
          return { exitCode: 0, stdout: 'accepting connections', stderr: '' };
        },
      });
      const agent = { surface: 'agent' as const, authority: 'account_automation' as const,
        serverId: 'home', runtimeAccountId: 'owner',
        actionCaller: { kind: 'session' as const, sessionId: 's1', starterDepth: 0, turnDepth: 0 } };
      const created = await executor.execute(actionId, input, agent);
      expect(created, JSON.stringify(created)).toMatchObject({
        ok: true, result: { kind: 'approval_request_created', artifactId: `approval-${actionId}` },
      });
      expect(stored?.environmentApprovalScope).toEqual(scope);
      expect(scopeCalls).toBe(1);
      expect(dispatches).toHaveLength(0);

      const decided = await executor.execute('approval.request.decide',
        { artifactId: `approval-${actionId}`, decision: 'approve' },
        { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
          serverId: 'home', runtimeAccountId: 'owner' });
      expect(decided, JSON.stringify(decided)).toMatchObject({
        ok: true, result: { status: 'executed', execution: { ok: true } },
      });
      expect(scopeCalls).toBe(1);
      expect(dispatches).toEqual([{ input, approvalScope: scope }]);
    },
  );

  it('fails closed when dynamic service replay carries null or mismatched environmentApprovalScope and still replays adopted Machine services', async () => {
    const actionId = 'machines.services.control';
    const input = { serverId: 'home', machineId: 'machine', serviceId: 'adopted/worker',
      expectedGeneration: 'gen-1', operation: 'stop' as const };
    const machineScope: ActionApprovalScopeV1 = { kind: 'machine', machineId: 'machine' };
    let stored: ApprovalRequestV2 | undefined;
    let scopeCalls = 0;
    const dispatches: Array<{ input: unknown; approvalScope?: ActionApprovalScopeV1 }> = [];
    const executor = createActionExecutor({
      isApprovalExecutionOriginCurrent: async () => true,
      sessionSendMessage: async () => ({ status: 'accepted' as const, localId: 'local-1' }),
      approvalsCreate: async ({ request }) => {
        stored = ApprovalRequestV2Schema.parse(request);
        return { artifactId: 'approval-service-control' };
      },
      approvalsGet: async () => stored ?? null,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!stored) throw new Error('Missing stored approval request');
        const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
        if (!transition.ok) return transition;
        stored = ApprovalRequestV2Schema.parse(request);
        return { ok: true };
      },
      machineServiceScope: async () => {
        scopeCalls += 1;
        return machineScope;
      },
      machineServiceControl: async request => {
        dispatches.push({ input: request.input, approvalScope: request.approvalScope });
        return { kind: 'observed', serviceId: input.serviceId, generation: input.expectedGeneration,
          state: 'stopped', operation: { operationId: 'control-op-adopted' } };
      },
    });
    const agent = { surface: 'agent' as const, authority: 'account_automation' as const,
      serverId: 'home', runtimeAccountId: 'owner',
      actionCaller: { kind: 'session' as const, sessionId: 's1', starterDepth: 0, turnDepth: 0 } };
    const created = await executor.execute(actionId, input, agent);
    expect(created, JSON.stringify(created)).toMatchObject({
      ok: true, result: { kind: 'approval_request_created', artifactId: 'approval-service-control' },
    });
    expect(stored?.environmentApprovalScope).toBeUndefined();
    expect(scopeCalls).toBe(1);

    // Negative control: null environmentApprovalScope on a dynamic machine/environment Action must fail closed.
    const originalStored = stored!;
    stored = ApprovalRequestV2Schema.parse({ ...originalStored, environmentApprovalScope: null });
    const rejected = await executor.execute('approval.request.decide',
      { artifactId: 'approval-service-control', decision: 'approve' },
      { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: 'home', runtimeAccountId: 'owner' });
    expect(rejected, JSON.stringify(rejected)).toMatchObject({
      ok: true, result: { status: 'failed', execution: { ok: false, errorCode: 'approval_stale', effectAttempted: false } },
    });
    expect(dispatches).toHaveLength(0);

    // Negative control: mismatched retained.actionId on replay must fail closed rather than falling open.
    const mismatched = await readActionApprovalScopeAdmissionV1({
      actionId,
      spec: getActionSpec(actionId),
      input,
      phase: 'replay',
      context: {
        surface: 'agent',
        serverId: 'home',
        approvedActionReplay: {
          artifactId: 'approval-service-control',
          origin: { surface: 'agent', caller: { kind: 'session', sessionId: 's1', starterDepth: 0, turnDepth: 0 } },
          environmentApproval: { actionId: 'machines.services.exec', scope: { kind: 'environment', environmentId: 'env-prod' } },
        },
      },
      deps: {
        machineServiceScope: async () => {
          scopeCalls += 1;
          return machineScope;
        },
      },
      isSameHome: (a, b) => a === b,
    });
    expect(mismatched).toEqual({ ok: false, errorCode: 'approval_stale', error: 'approval_stale', effectAttempted: false });
    expect(scopeCalls).toBe(1);

    // Adopted Machine service (no environmentApprovalScope) replays cleanly via machineServiceScope.
    stored = originalStored;
    const approved = await executor.execute('approval.request.decide',
      { artifactId: 'approval-service-control', decision: 'approve' },
      { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: 'home', runtimeAccountId: 'owner' });
    expect(approved, JSON.stringify(approved)).toMatchObject({
      ok: true, result: { status: 'executed', execution: { ok: true } },
    });
    expect(scopeCalls).toBe(2);
    expect(dispatches).toEqual([{ input, approvalScope: machineScope }]);
  });

  it('publishes one exact-installation reboot Action with ordinary Ask and closed input/output', async () => {
    const actionId = ActionIdSchema.safeParse('machines.reboot');
    expect(actionId.success).toBe(true);
    if (!actionId.success) throw new Error('The canonical Action catalog must declare reboot');
    const spec = getActionSpec(actionId.data);
    expect(spec.executionPlacement).toBe('machine');
    expect(spec.bindings?.rpcMethod).toBe('machines.reboot');
    expect(spec.operation?.version).toBe(1);
    const input = { serverId: 'home', machineId: 'machine', expectedInstallationId: 'installation' };
    let effects = 0;
    const deps = Object.assign({ machineServiceLogsRead: async () => null }, {
      // The receiving daemon is a system boundary; catalog parsing and policy
      // are real. No native power action can run from this test.
      machineReboot: async (_request: { input: unknown }) => {
        effects++; return { kind: 'accepted', operation: { operationId: 'reboot-operation' }, bootedAt: 1000 };
      },
    });
    const executor = createActionExecutor(deps);
    const person = { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'home',
      presentUserConfirmation: { actionId: actionId.data } };
    expect(await executor.execute(actionId.data, input, person))
      .toMatchObject({ ok: true, result: { kind: 'accepted', bootedAt: 1000 } });
    expect(effects).toBe(1);
    expect(await executor.execute(actionId.data, { ...input, requestId: 'second-identity' }, person)).toMatchObject({ ok: false });
    expect(await executor.execute(actionId.data, { ...input, serverId: 'other-home' }, person))
      .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
    expect(effects).toBe(1);
  });
  it('dispatches direct person control under actual owner scope while agent Ask follows the scope of each request', async () => {
    const actionId = 'machines.services.control';
    const input = { serverId: 'home', machineId: 'machine', serviceId: 'instance/db', expectedGeneration: 'native-1', operation: 'restart' };
    let scope: ActionApprovalScopeV1 = { kind: 'environment', environmentId: 'production' };
    const requests: unknown[] = [];
    // The target-daemon transport is the boundary; Action admission and policy stay real.
    const executor = createActionExecutor({ machineServiceScope: async () => scope,
      machineServiceControl: async request => { requests.push(request); return { kind: 'observed', serviceId: input.serviceId,
        generation: input.expectedGeneration, state: 'running', operation: { operationId: 'control-operation' } }; } });
    let confirmations = 0;
    const person = { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'home',
      presentUserConfirmation: async () => { confirmations++; return true; } };
    expect(await executor.execute(actionId, input, person)).toMatchObject({ ok: true, result: { kind: 'observed' } });
    expect(confirmations).toBe(0);
    expect(requests).toHaveLength(1);
    const agent = { surface: 'agent' as const, serverId: 'home' };
    expect(await executor.prepare(actionId, input, agent)).toMatchObject({ kind: 'settled', result: { ok: false } });
    expect(requests).toHaveLength(1);
    let settings = setScopedActionApprovalPreference({ actionId, scope: { kind: 'machine', machineId: 'machine' },
      surface: 'agent', mode: 'waived', settings: ActionsSettingsV1Schema.parse({ v: 1, actions: {} }) });
    expect(await executor.prepare(actionId, input, { ...agent, actionsSettings: settings }))
      .toMatchObject({ kind: 'settled', result: { ok: false } });
    scope = { kind: 'environment', environmentId: 'staging' };
    settings = setScopedActionApprovalPreference({ actionId, scope, surface: 'agent', mode: 'waived', settings });
    const prepared = await executor.prepare(actionId, input, { ...agent, actionsSettings: settings });
    expect(prepared.kind).toBe('ready');
    if (prepared.kind !== 'ready') throw new Error('Exact Staging waiver must admit the control');
    // Admission resolves the scope once. A new request reads Production, where nothing is waived.
    scope = { kind: 'environment', environmentId: 'production' };
    expect(await prepared.invocation.run()).toMatchObject({ ok: true });
    expect(requests).toHaveLength(2);
    expect(await executor.prepare(actionId, input, { ...agent, actionsSettings: settings }))
      .toMatchObject({ kind: 'settled', result: { ok: false } });
    expect(await executor.execute(actionId, { ...input, scope }, person)).toMatchObject({ ok: false });
    expect(requests).toHaveLength(2);
  });
  it('preserves exact native accounting from an explicit service Detail without converting unknown values to zero', async () => {
    const service = { serviceId: 'watched-service', name: 'Worker', authority: 'machine' as const,
      lifecyclePurpose: 'infrastructure' as const, generation: 'actual-native-generation', state: 'running' as const,
      watchId: 'watch', watchRevision: 'watch-revision',
      capabilities: { start: false, stop: true, restart: false, logs: false, accounting: true } };
    const result = { kind: 'service' as const, service, accounting: { kind: 'sample' as const,
      samples: [{ nativeResourceId: 'user/worker.service', cpuPercent: null, memoryBytes: 128,
        networkReceivedBytes: 0, networkSentBytes: null, restartCount: 3 }] } };
    // The target daemon is the system boundary; shared Detail output parsing stays real.
    const executor = createActionExecutor({ machineServiceAction: async () => result });
    expect(await executor.execute('machines.services.detail', { serverId: 'home', machineId: 'machine', serviceId: service.serviceId },
      { surface: 'agent', serverId: 'home' })).toEqual({ ok: true, result });
  });

  it.each([false, true])('allows safe watch intent and honors the exact Machine approval preference (selection: %s)', async selection => {
    const requests: unknown[] = [];
    const executor = createActionExecutor(Object.assign({}, {
      // The daemon transport is the boundary; spec parsing and approval stay real.
      machineServiceAction: async (request: { input: unknown }) => {
        requests.push(request.input);
        return selection ? { kind: 'selection', outcomes: [{ candidateId: 'candidate', result: { kind: 'applied', revision: 'watch-revision-1' } }] }
          : { kind: 'applied', revision: 'watch-revision-1' };
      },
    }));
    const actionId = 'machines.services.watch' as never;
    const choice = { candidateId: 'candidate', expectedRevision: 'native-1' };
    const input = { serverId: 'home', machineId: 'machine', ...(selection ? { selection: [choice] } : choice), lifecyclePurpose: 'deployment' };
    const context = { surface: 'agent' as const, serverId: 'home' };
    expect(await executor.execute(actionId, input, context)).toMatchObject({ ok: true, result: { kind: selection ? 'selection' : 'applied' } });
    const settings = setScopedActionApprovalPreference({ actionId, scope: { kind: 'machine', machineId: 'machine' },
      surface: 'agent', mode: 'required', settings: ActionsSettingsV1Schema.parse({ v: 1, actions: {} }) });
    expect(await executor.prepare(actionId, input, { ...context, actionsSettings: settings }))
      .toMatchObject({ kind: 'settled', result: { ok: false } });
    expect(requests).toHaveLength(1);
    expect(await executor.execute(actionId, { ...input, serverId: 'other' }, context))
      .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
    expect(await executor.execute(actionId, { ...input, scope: { kind: 'environment', environmentId: 'forged' } }, context))
      .toMatchObject({ ok: false });
    expect(requests).toHaveLength(1);
  });

  it('reads the shared inventory, discovery and detail through one typed family and rejects malformed output', async () => {
    const inputs: unknown[] = [];
    let malformed = false;
    const executor = createActionExecutor(Object.assign({}, {
      machineServiceAction: async (request: { actionId: string; input: unknown }) => {
        inputs.push(request.input);
        if (malformed) return { kind: 'snapshot', services: [], inventedAuthority: 'trusted' };
        return request.actionId === 'machines.services.list' ? { kind: 'snapshot', services: [] }
          : request.actionId === 'machines.services.discovery' ? { kind: 'snapshot', candidates: [], failures: [] }
            : { kind: 'unavailable', reason: 'denied' };
      },
    }));
    const context = { surface: 'agent' as const, serverId: 'home' };
    const machine = { serverId: 'home', machineId: 'machine' };
    expect(await executor.execute('machines.services.list' as never, machine, context)).toMatchObject({ ok: true, result: { kind: 'snapshot', services: [] } });
    expect(await executor.execute('machines.services.discovery' as never, machine, context)).toMatchObject({ ok: true, result: { kind: 'snapshot', candidates: [], failures: [] } });
    expect(await executor.execute('machines.services.detail' as never, { ...machine, serviceId: 'service', expectedGeneration: 'native-1' }, context))
      .toMatchObject({ ok: true, result: { kind: 'unavailable', reason: 'denied' } });
    expect(inputs).toHaveLength(3);
    malformed = true;
    expect(await executor.execute('machines.services.list' as never, machine, context)).toMatchObject({ ok: false });
  });

  it('reads one exact admitted service and refuses a different Home before transport', async () => {
    const requests: unknown[] = [];
    // Only the target-daemon transport is substituted; Action admission stays real.
    const executor = createActionExecutor({ machineServiceLogsRead: async (request: { input: unknown }) => {
      requests.push(request.input);
      return { kind: 'page', page: { sourceRevision: 'container-a', text: 'db output', nextCursor: null, truncated: false } };
    } });
    const actionId = 'machines.services.logs.read';
    const input = { serverId: 'home', machineId: 'machine', serviceId: 'environment/db' };
    expect(await executor.execute(actionId, input, { surface: 'cli', serverId: 'home' }))
      .toMatchObject({ ok: true, result: { kind: 'page', page: { text: 'db output' } } });
    expect(requests).toEqual([input]);
    expect(await executor.execute(actionId, { ...input, serverId: 'other' }, { surface: 'cli', serverId: 'home' }))
      .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
    expect(requests).toHaveLength(1);
  });
  it('uses the host-proved Environment scope of each request, never the waiver of another scope', async () => {
    const actionId = 'machines.services.logs.read';
    const input = { serverId: 'home', machineId: 'machine', serviceId: 'instance/db' };
    let scope: ActionApprovalScopeV1 = { kind: 'environment', environmentId: 'environment' };
    let reads = 0;
    // These two ports are the target-host boundary; shared policy and preparation are real.
    const executor = createActionExecutor({
      machineServiceScope: async () => scope,
      machineServiceLogsRead: async () => { reads++; return { kind: 'unavailable', reason: 'unsupported' }; },
    });
    const settings = setScopedActionApprovalPreference({ actionId, scope, surface: 'cli', mode: 'waived',
      settings: ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['cli'] } } }) });
    const prepared = await executor.prepare(actionId, input, { surface: 'cli', serverId: 'home', actionsSettings: settings });
    expect(prepared.kind).toBe('ready');
    if (prepared.kind !== 'ready') throw new Error('Scoped waiver must admit this read');
    // Admission resolves the scope once; the next request resolves it again and has no waiver there.
    scope = { kind: 'environment', environmentId: 'another-environment' };
    expect(await prepared.invocation.run()).toMatchObject({ ok: true });
    expect(reads).toBe(1);
    expect(await executor.execute(actionId, input, { surface: 'cli', serverId: 'home', actionsSettings: settings }))
      .toMatchObject({ ok: false });
    expect(reads).toBe(1);
  });
});
