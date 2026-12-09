import { expect, it } from 'vitest';
import { admitAccountWritePolicy } from '../crypto/accountScopedCipher.js';
import { getActionSpec, projectExternalActionMachineRuntimeDemandV1, readExternalActionMachineRuntimeDemandV1 } from './actionSpecs.js';
import { sealExternalActionRequestV2 } from './externalActionEncryption.js';
import type { ActionExecutorContext } from './executor/types.js';
import { readAgentMachineDriveActionV1, readExternalActionMachineReachTargetV1 } from './agentStartActions.js';

const context: ActionExecutorContext = { serverId: 'home', defaultSessionId: 'current',
  externalActionTarget: { kind: 'machine', machineId: 'guest' }, executionRunTargetMachineId: 'guest' };

it('requires public Send delivery runtime while local ordinary and enqueued input retain accepted activation', () => {
  const target = { kind: 'session' as const, sessionId: 'selected' };
  for (const kind of [undefined, 'enqueue', 'send_now'] as const) {
    const input = { sessionId: target.sessionId, message: 'hello', ...(kind ? { requestedAction: { v: 1, kind } } : {}) };
    const demand = getActionSpec('session.message.send').machineRuntimeDemandForInput?.(input, context);
    expect(demand).toEqual({ target, serverId: 'home', ...(kind === 'send_now' ? {} : { activation: 'accepted-input' }) });
    const envelope = sealExternalActionRequestV2({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding: { serverIdentityId: 'srv_home', accountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
        actionId: 'session.message.send', requestId: 'send-now', target }, input,
      material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(7) }, randomBytes: size => new Uint8Array(size).fill(5) });
    expect(readExternalActionMachineRuntimeDemandV1('session.message.send', envelope)).toBe('required');
  }
});

it('classifies explicit runtime work at its original Action declaration and keeps detached run scope exact', () => {
  const session = { target: { kind: 'session', sessionId: 'selected' }, serverId: 'home' };
  expect(getActionSpec('session.message.send').machineRuntimeDemandForInput?.({ sessionId: 'selected' }, context))
    .toEqual({ ...session, activation: 'accepted-input' });
  expect(getActionSpec('session.open').machineRuntimeDemandForInput?.({ sessionId: 'selected', intent: 'resume' }, context)).toEqual(session);
  expect(getActionSpec('execution.run.start').machineRuntimeDemandForInput?.({ sessionId: 'selected' }, context)).toEqual(session);
  expect(getActionSpec('execution.run.start').machineRuntimeDemandForInput?.({}, context))
    .toEqual({ ...session, target: { kind: 'session', sessionId: 'current' } });
  const machine = { target: { kind: 'machine', machineId: 'guest' }, serverId: 'home' };
  expect(getActionSpec('execution.run.start').machineRuntimeDemandForInput?.({ sessionId: null }, context)).toEqual(machine);
  expect(getActionSpec('session.spawn_new').machineRuntimeDemandForInput?.({ executionTarget: { serverId: 'home', machineId: 'guest' } }, context)).toEqual(machine);
  expect(getActionSpec('machines.terminal.open').machineRuntimeDemandForInput?.({ serverId: 'home', machineId: 'guest' }, context)).toEqual(machine);
  expect(getActionSpec('machines.terminal.restart').machineRuntimeDemandForInput?.({ serverId: 'home', machineId: 'guest' }, context)).toEqual(machine);
  expect(getActionSpec('daemon.filesystem.readFile').machineRuntimeDemandForInput?.({}, context)).toEqual(machine);
});

it('does not turn Session navigation, terminal observation or passive file discovery into runtime demand', () => {
  expect(getActionSpec('session.message.send').machineRuntimeDemandForInput?.({ sessionId: { selector: 'workers' } }, context)).toBeNull();
  expect(getActionSpec('session.open').machineRuntimeDemandForInput?.({ sessionId: 'selected' }, context) ?? null).toBeNull();
  expect(getActionSpec('machines.terminal.list').machineRuntimeDemandForInput?.({}, context) ?? null).toBeNull();
  expect(getActionSpec('machines.terminal.read').machineRuntimeDemandForInput?.({}, context) ?? null).toBeNull();
  expect(getActionSpec('daemon.filesystem.listDirectory').machineRuntimeDemandForInput?.({}, context) ?? null).toBeNull();
  expect(getActionSpec('execution.run.list').machineRuntimeDemandForInput?.({}, context) ?? null).toBeNull();
});

it('uses declared runtime targets for Agent drives including resume, terminal work and passive controls', () => {
  expect(readAgentMachineDriveActionV1('session.open', { sessionId: 'selected', intent: 'resume' }, context))
    .toEqual({ target: { kind: 'session', sessionId: 'selected' }, serverId: 'home' });
  expect(readAgentMachineDriveActionV1('machines.terminal.open', { serverId: 'home', machineId: 'guest' }, context))
    .toEqual({ target: { kind: 'machine', machineId: 'guest' }, serverId: 'home' });
  expect(readAgentMachineDriveActionV1('session.open', { sessionId: 'selected' }, context)).toBeNull();
  expect(readAgentMachineDriveActionV1('machines.terminal.read', {}, context)).toBeNull();
  expect(readAgentMachineDriveActionV1('session.spawn_new', { executionTarget: { serverId: 'home', machineId: 'guest' } }, context))
    .toBeNull();
});

it('classifies a Session open as a drive of its Machine for both envelope versions', () => {
  const session = { kind: 'session' as const, sessionId: 'selected' };
  const receiving = { kind: 'machine' as const, machineId: 'receiving' };
  const v1 = (input: Record<string, unknown>, target?: typeof session) =>
    ({ v: 1 as const, requestId: 'open', ...(target ? { target } : {}), input });
  // An open without intent still resumes an inactive Session on its Machine.
  expect(readExternalActionMachineReachTargetV1('session.open', v1({ sessionId: 'selected' }, session))).toEqual(session);
  expect(readExternalActionMachineReachTargetV1('session.open', v1({ sessionId: 'selected' }), receiving)).toEqual(receiving);
  expect(readExternalActionMachineReachTargetV1('session.open', v1({ sessionId: 'selected', intent: 'resume' }), receiving))
    .toEqual(session);
  expect(readExternalActionMachineReachTargetV1('session.list', v1({}, session))).toBeNull();
});

it('projects the native fork source Session without an envelope target or Session default', () => {
  const actionId = 'session.fork';
  const spec = getActionSpec(actionId);
  const target = { kind: 'session' as const, sessionId: 'fork-source' };
  const input = spec.inputSchema.parse({ sessionId: target.sessionId, strategy: 'native', forkPoint: { type: 'latest' } });

  expect(spec.machineRuntimeDemandForInput?.(input, { serverId: 'home' })).toEqual({ target, serverId: 'home' });
  expect(readExternalActionMachineReachTargetV1(actionId, { v: 1, requestId: 'fork', input },
    { kind: 'machine', machineId: 'receiving' })).toEqual(target);
  expect(projectExternalActionMachineRuntimeDemandV1(actionId, input, undefined)).toBe('required');
});

it('demands the explicit Sync controller for flush while passive relationship reads stay asleep', () => {
  expect(getActionSpec('workspace.sync.relationship.flush').machineRuntimeDemandForInput?.(
    { controllerMachineId: 'sync-controller', relationshipId: 'link' }, context))
    .toEqual({ target: { kind: 'machine', machineId: 'sync-controller' }, serverId: 'home' });
  expect(getActionSpec('workspace.sync.relationships.list').machineRuntimeDemandForInput?.({}, context) ?? null).toBeNull();
});

it('keeps auxiliary run starts on the same exact Session or explicitly detached Machine', () => {
  const session = { target: { kind: 'session', sessionId: 'selected' }, serverId: 'home' };
  for (const actionId of ['execution.run.ensure_or_start', 'execution.run.stream.start', 'subagents.plan.start',
    'subagents.delegate.start', 'voice_agent.start', 'review.start'] as const) {
    expect(getActionSpec(actionId).machineRuntimeDemandForInput?.({ sessionId: 'selected' }, context), actionId).toEqual(session);
  }
  const detached = { target: { kind: 'machine', machineId: 'guest' }, serverId: 'home' };
  expect(getActionSpec('subagents.plan.start').machineRuntimeDemandForInput?.({ target: { kind: 'detached' } }, context)).toEqual(detached);
  expect(getActionSpec('review.start').machineRuntimeDemandForInput?.({ target: { kind: 'detached' } }, context)).toEqual(detached);
});
