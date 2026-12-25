import { expect, it } from 'vitest';
import { admitAccountWritePolicy } from '../crypto/accountScopedCipher.js';
import { getActionSpec, listActionSpecs, projectExternalActionMachineRuntimeDemandV1, readExternalActionMachineRuntimeDemandV1 } from './actionSpecs.js';
import { sealExternalActionRequestV2 } from './externalActionEncryption.js';
import type { ActionExecutorContext } from './executor/types.js';
import { hasAgentMachineDriveActionV1, isAgentMachineDriveRpcMethodV1, isAgentStartActionV1, readAgentMachineDriveActionV1, readExternalActionMachineReachTargetV1 } from './agentStartActions.js';
import { RPC_METHODS, SESSION_RPC_METHODS } from '../rpc/methods.js';
import { resolveMachineRpcGovernance } from '../machines/peer/mediation/rpc/governanceV1.js';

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
  for (const sessionPlacement of [
    { kind: 'machine', target: { serverId: 'home', machineId: 'guest' } },
    { kind: 'in_place', workspace: { serverId: 'home', workspaceId: 'workspace', controller: { machineId: 'guest' } } },
  ]) expect(getActionSpec('session.spawn_new').machineRuntimeDemandForInput?.({ sessionPlacement }, context)).toEqual(machine);
  expect(getActionSpec('machines.terminal.open').machineRuntimeDemandForInput?.({ serverId: 'home', machineId: 'guest' }, context)).toEqual(machine);
  expect(getActionSpec('machines.terminal.restart').machineRuntimeDemandForInput?.({ serverId: 'home', machineId: 'guest' }, context)).toEqual(machine);
  expect(getActionSpec('daemon.filesystem.readFile').machineRuntimeDemandForInput?.({}, context)).toEqual(machine);
});

it('wakes the computer a Workflow starts on, whatever its source, and none for a preset that picks one later', () => {
  const machine = { target: { kind: 'machine', machineId: 'guest' }, serverId: 'home', activation: 'accepted-input' };
  const starts = (input: unknown, startContext: ActionExecutorContext) =>
    getActionSpec('workflow.run.start').machineRuntimeDemandForInput?.(input, startContext) ?? null;
  for (const source of [{ kind: 'inline' }, { kind: 'saved', definitionId: 'definition' }]) {
    expect(starts({ runId: 'run', source }, context)).toEqual(machine);
  }
  const project = { machineId: 'controller', directory: '/project' };
  const onProject = (sessionPlacement?: unknown) => ({ serverId: 'home', externalActionTarget: { kind: 'machine', machineId: 'controller',
    project: { ...project, ...(sessionPlacement ? { sessionPlacement } : {}) } } }) as ActionExecutorContext;
  expect(starts({ runId: 'run', source: { kind: 'inline' } }, onProject()))
    .toMatchObject({ target: { kind: 'machine', machineId: 'controller' } });
  expect(starts({ runId: 'run', source: { kind: 'inline' } }, onProject({ kind: 'preset', homeId: 'home', presetId: 'preset' }))).toBeNull();
  expect(starts({ runId: 'run', source: { kind: 'inline' } }, { serverId: 'home' })).toBeNull();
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

it.each(['computer.input', 'browser.navigate'] as const)('applies Machine reach to %s without introducing runtime activation', actionId => {
  const target = { kind: 'machine' as const, machineId: 'other' };
  const input = getActionSpec(actionId).inputSchema.parse(actionId === 'computer.input'
    ? { machineId: target.machineId, captureId: 'capture', operation: { kind: 'type', text: 'hello' } }
    : { commandId: 'navigate', browserSessionId: 'browser', viewId: 'view', kind: 'navigate', url: 'https://example.com' });
  expect(readExternalActionMachineReachTargetV1(actionId, { v: 1, requestId: 'native', target, input })).toEqual(target);
  expect(readAgentMachineDriveActionV1(actionId, input, { serverId: 'home', externalActionTarget: target }))
    .toEqual({ target, serverId: 'home' });
  const sealed = sealExternalActionRequestV2({
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
    binding: { serverIdentityId: 'srv_home', accountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
      actionId, requestId: 'native-sealed', target }, input,
    material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(7) }, randomBytes: size => new Uint8Array(size).fill(5) });
  expect(readExternalActionMachineReachTargetV1(actionId, sealed)).toEqual(target);
  expect(readExternalActionMachineReachTargetV1('desktop.notch.set', { v: 1, requestId: 'local', input: {} })).toBeNull();
  expect(projectExternalActionMachineRuntimeDemandV1(actionId, input, target)).toBeUndefined();
});

it('counts every effect that executes, mutates or drives work on a Machine', () => {
  for (const actionId of [
    'machines.command.run', 'machines.daemon.stop', 'machines.processes.kill',
    'session.permission.remote.respond', 'session.user_action.remote.answer', 'session.approval_reviewer.set',
    'session.connected_services_auth.set', 'session.config_option.set', 'session.control.switch',
    'session.agent.transition', 'session.continue_with_replay', 'scm.suggestion.apply',
    'mcp.apps.tool.call', 'tools.call', 'computer.input', 'browser.navigate',
    // Stops any managed service on that Machine, not the requester's own work.
    'localServices.actions.stopManaged',
    // Reads that show another Machine's screen stay covered, recordings included.
    'browser.view.list', 'browser.recording.listForView', 'computer.recording.listForTarget',
  ]) expect([actionId, hasAgentMachineDriveActionV1(actionId)]).toEqual([actionId, true]);
  const target = { kind: 'machine' as const, machineId: 'other' };
  const input = { command: 'true' };
  expect(readAgentMachineDriveActionV1('machines.command.run', getActionSpec('machines.command.run').inputSchema.parse(input),
    { serverId: 'home', externalActionTarget: target }))
    .toEqual({ target, serverId: 'home' });
  expect(readExternalActionMachineReachTargetV1('machines.command.run', { v: 1, requestId: 'run', target, input })).toEqual(target);
});

it('leaves Stop or cancel of existing work, Home records, questions to the person and plain reads outside the Machine limit', () => {
  for (const actionId of [
    'session.stop', 'session.turn.cancel', 'execution.run.stop', 'browser.recording.stop',
    'session.usageLimit.waitResume.cancel', 'transcript.unfollow', 'sessions.external.unfollow', 'session.handoff.abort',
    'session.notes.set', 'session.archive', 'session.unarchive', 'session.board.item.upsert', 'session.update.post',
    'session.needs_you.raise',
    'session.list',
  ]) expect([actionId, hasAgentMachineDriveActionV1(actionId)]).toEqual([actionId, false]);
  expect(readAgentMachineDriveActionV1('session.stop', { sessionId: 'other' }, context)).toBeNull();
});

it('decides the Machine limit for every RPC method, with or without an Action', () => {
  const methods = [...new Set([...Object.values(RPC_METHODS), ...Object.values(SESSION_RPC_METHODS)])]
    .filter((method): method is string => typeof method === 'string');
  expect(methods.filter(method => !resolveMachineRpcGovernance(method).actionSpecId
    && resolveMachineRpcGovernance(method).agentMachineReach === undefined)).toEqual([]);
  for (const method of [RPC_METHODS.BASH, RPC_METHODS.DAEMON_COMPUTER_ACTION_EXECUTE, RPC_METHODS.DAEMON_COMPUTER_PERSONAL_ACTION_EXECUTE,
    RPC_METHODS.DAEMON_BROWSER_CONTROL_DISPATCH, RPC_METHODS.DAEMON_BROWSER_CONTEXT_DISPATCH,
    RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START, RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT, RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_ACTION,
    RPC_METHODS.DAEMON_BROWSER_VIEW_LIST, RPC_METHODS.STOP_DAEMON, RPC_METHODS.SPAWN_HAPPY_SESSION,
  ]) expect([method, isAgentMachineDriveRpcMethodV1(method)]).toEqual([method, true]);
  for (const method of [RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST, RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_ABORT,
    RPC_METHODS.KILL_SESSION, RPC_METHODS.SCM_STATUS_SNAPSHOT,
  ]) expect([method, isAgentMachineDriveRpcMethodV1(method)]).toEqual([method, false]);
  // A method named after an Action is that Action, with or without a route row (projects.worker.status is a read).
  expect(listActionSpecs().map(spec => spec.id).filter(id => isAgentMachineDriveRpcMethodV1(id)
    !== (isAgentStartActionV1(id) || hasAgentMachineDriveActionV1(id)))).toEqual([]);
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
