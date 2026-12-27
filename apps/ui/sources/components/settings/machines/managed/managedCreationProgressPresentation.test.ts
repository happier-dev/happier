import { describe, expect, it } from 'vitest';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { t } from '@/text';
import { describeInlineMachineAgentStartRefusal } from '@/components/machines/agents/presentMachineAgentStartRefusal';
import { describeManagedCreationProgress, presentManagedCreationRun, presentSessionManagedCreation } from './managedCreationProgressPresentation';

const operation: ActionOperationSnapshotV1 = {
  version: 1, operationId: 'spawn', revision: 1, actionId: 'session.spawn_new', state: 'running',
  scope: { accountId: 'account', machineId: 'controller' }, title: 'Start Session',
  createdAt: 1, cancellation: 'supported',
};
const operationAddress = { serverId: 'home', machineId: 'controller', operationId: operation.operationId };

describe('Session sandbox creation progress', () => {
  it('projects one retained spawn record into the live run and its settled first-turn marker', () => {
    const snapshot: ActionOperationSnapshotV1 = { ...operation, startedAt: 1000,
      domainRef: { kind: 'spawnAttempt', id: 'attempt', destinationSessionId: 'session' },
      progress: { kind: 'phase', phase: 'setup', label: 'Setup', steps: [
        { id: 'machines.managed.acquire', label: 'Create', state: 'succeeded', startedAt: 1000, settledAt: 5000 },
        { id: 'setup', label: 'Setup', state: 'running', startedAt: 5000 },
      ] } };
    const live = presentSessionManagedCreation('Devbox', { serverId: 'home', snapshot });
    expect(live?.presentation.steps[0]).toMatchObject({ state: 'succeeded', durationMs: 4000 });
    expect(live?.ready).toBeNull();
    const settled = { ...snapshot, state: 'succeeded' as const, settledAt: 42000,
      domainRef: { ...snapshot.domainRef, kind: 'spawnAttempt' as const, id: 'attempt', firstTurnLocalId: 'first-turn' } };
    expect(presentSessionManagedCreation('Devbox', { serverId: 'home', snapshot: settled })?.ready).toEqual({
      operationId: 'spawn', firstTurnLocalId: 'first-turn', machineName: 'Devbox', durationMs: 41000,
    });
    expect(presentSessionManagedCreation('Devbox', { serverId: 'home', snapshot: { ...settled, state: 'failed' } })?.ready).toBeNull();
    // A normal Session's setup and successful spawn are not managed-machine creation.
    expect(presentSessionManagedCreation('Devbox', { serverId: 'home', snapshot: { ...settled,
      progress: { kind: 'phase', phase: 'setup', label: 'Setup' } } })).toBeNull();
  });
  it('projects recorded completed stages and their times without inferring unobserved work', () => {
    const progress = { kind: 'session_starting' as const, operationAddress,
      operation: { ...operation, progress: { kind: 'phase' as const, phase: 'setup', label: 'Setup', steps: [
        { id: 'machines.managed.acquire', label: 'Create', state: 'succeeded' as const, startedAt: 1000, settledAt: 5000 },
        { id: 'ssh.installCli', label: 'Install', state: 'succeeded' as const, startedAt: 5000, settledAt: 9000 },
        { id: 'setup', label: 'Setup', state: 'running' as const, startedAt: 9000 },
      ] } } };
    expect(describeManagedCreationProgress('Guest', progress).steps).toEqual([
      { id: 'create', state: 'done', startedAt: 1000, settledAt: 5000 },
      { id: 'install', state: 'done', startedAt: 5000, settledAt: 9000 },
      { id: 'setup', state: 'running', startedAt: 9000 },
      { id: 'ready', state: 'upcoming' },
    ]);
    const run = presentManagedCreationRun('Guest', progress);
    expect(run?.steps.map(step => step.durationMs)).toEqual([4000, 4000, undefined, undefined]);
    expect(run?.activeStepStartedAtMs).toBe(9000);
  });

  it('retains a recorded copy stage after it ends and combines installation subphases', () => {
    const run = presentManagedCreationRun('Guest', { kind: 'session_starting', operationAddress,
      operation: { ...operation, state: 'failed', progress: { kind: 'phase', phase: 'setup', label: 'Setup', steps: [
        { id: 'ssh.installCli.upload', label: 'Upload', state: 'succeeded', startedAt: 1000, settledAt: 2000 },
        { id: 'ssh.installCli.verify', label: 'Verify', state: 'succeeded', startedAt: 2000, settledAt: 5000 },
        { id: 'project_files_copy', label: 'Copy', state: 'succeeded', startedAt: 5000, settledAt: 8000 },
        { id: 'setup', label: 'Setup', state: 'failed', startedAt: 8000, settledAt: 10000 },
      ] } } });
    expect(run?.steps.map(step => [step.id, step.state, step.durationMs])).toEqual([
      ['create', 'pending', undefined], ['install', 'succeeded', 4000], ['copy', 'succeeded', 3000],
      ['setup', 'failed', 2000], ['ready', 'pending', undefined],
    ]);
    expect(run?.activeStepStartedAtMs).toBeNull();
  });
  it('has no creation steps before Send admits an operation', () => {
    expect(describeManagedCreationProgress('Guest', { kind: 'idle' }).steps).toEqual([]);
  });

  it.each([false, true])('shows a continuation refusal after install completed (wrapped=%s)', (wrapped) => {
    const presentation = describeManagedCreationProgress('Guest', {
      kind: 'failed',
      code: wrapped ? 'action_failed' : 'credential_scope_denied',
      ...(wrapped ? { failureCause: { phase: 'machines.managed.get', errorClass: 'ManagedMachineControllerError',
        errorCode: 'credential_scope_denied', httpStatus: null } } : {}),
      operation: { ...operation, actionId: 'machines.managed.acquire', state: 'succeeded' },
    });
    expect(presentation).toMatchObject({
      failed: true,
      label: t('inbox.actionOperations.status.failed'),
      failureMessage: t('errors.permissionDenied'),
    });
  });

  it('says that the person stopped it, not that it could not start', () => {
    const run = presentManagedCreationRun('Guest', { kind: 'failed', code: 'creation_canceled', managedId: 'paid', stoppedByPerson: true,
      operation: { ...operation, actionId: 'machines.managed.acquire', state: 'failed', error: { errorCode: 'action_failed', error: 'cancelled' } } });
    expect(run).toMatchObject({ title: t('managedMachines.creation.stoppedTitle', { name: 'Guest' }),
      failure: { cause: t('managedMachines.creation.stoppedCause') } });
    expect(run?.steps.some(step => step.state === 'failed')).toBe(false);
  });

  it('says that Home has no install files for the computer', () => {
    const code = 'guest_payload_missing';
    const words = t('managedMachines.creation.homeFilesMissing');
    expect(presentManagedCreationRun('Guest', { kind: 'failed', code })?.failure).toEqual({ cause: words, details: code });
    expect(presentManagedCreationRun('Guest', { kind: 'failed', code, operation: { ...operation,
      actionId: 'machines.managed.acquire', state: 'failed', error: { errorCode: code, error: 'Private installer text' } } })?.failure)
      .toEqual({ cause: words, details: code });
  });

  it.each(['agent_signed_out', 'agent_cli_missing'] as const)('says why the Agent could not start on the new computer (%s)', code => {
    const run = presentManagedCreationRun('Devbox', { kind: 'failed', code, operation: { ...operation,
      actionId: 'machines.managed.acquire', state: 'failed', error: { errorCode: code, error: 'Agent is not ready',
        details: { kind: 'managedAgentStart', machineId: 'guest', agentId: 'claude' } } } });
    expect(run?.failure).toEqual({ details: code,
      cause: describeInlineMachineAgentStartRefusal({ code, agentTitle: 'Claude', machineName: 'Devbox' }) });
  });

  it('says why the new computer started no install of its missing Agent', () => {
    const code = 'agent_cli_not_ready' as const;
    const run = presentManagedCreationRun('Devbox', { kind: 'failed', code, operation: { ...operation,
      actionId: 'machines.managed.acquire', state: 'failed', error: { errorCode: code, error: 'Agent is not ready',
        details: { kind: 'managedAgentStart', machineId: 'guest', agentId: 'claude', failure: { type: 'error', code, agentId: 'claude',
          retryable: false, failureCause: { phase: 'session.creation.agent_readiness', errorClass: 'Error',
            errorCode: 'install_unavailable', nativeErrorReason: 'daemon_stopping', httpStatus: null } } } } } });
    expect(run?.failure?.cause).toContain(t('agentInstallJob.daemonStoppingBody'));
  });

  it('names a controller refusal carried inside an Action failure', () => {
    expect(describeManagedCreationProgress('Guest', { kind: 'failed', code: 'action_failed',
      failureCause: { phase: 'machines.managed.acquire', errorClass: 'ManagedMachineControllerError',
        errorCode: 'controller_unavailable', httpStatus: null },
    }).failureMessage).toBe(t('managedMachines.controller.requiredUnnamed'));
  });

  it.each([
    ['machines.managed.acquire', ['running', 'upcoming', 'upcoming', 'upcoming']],
    ['ssh.installCli.upload', ['upcoming', 'running', 'upcoming', 'upcoming']],
    ['setup', ['upcoming', 'upcoming', 'running', 'upcoming']],
  ] as const)('projects actual %s progress into four ordered steps', (phase, states) => {
    const presentation = describeManagedCreationProgress('Guest', { kind: 'session_starting', operationAddress,
      operation: { ...operation, progress: { kind: 'phase', phase, label: 'Current work' } } });
    expect(presentation.steps.map(step => step.id)).toEqual(['create', 'install', 'setup', 'ready']);
    expect(presentation.steps.map(step => step.state)).toEqual(states);
  });

  it('puts Copying project files before Setup, because setup needs the files (lab F6)', () => {
    const copying = describeManagedCreationProgress('Guest', { kind: 'session_starting', operationAddress,
      operation: { ...operation, progress: { kind: 'phase', phase: 'project_files_copy', label: 'Copying project files' } } },
      { projectFiles: true });
    expect(copying.steps.map(step => step.id)).toEqual(['create', 'install', 'copy', 'setup', 'ready']);
    expect(copying.steps.map(step => step.state)).toEqual(['upcoming', 'upcoming', 'running', 'upcoming', 'upcoming']);
    // The step is reserved from the start for a Session that gets project files, so nothing moves when it begins.
    const creating = describeManagedCreationProgress('Guest', { kind: 'session_starting', operationAddress,
      operation: { ...operation, progress: { kind: 'phase', phase: 'machines.managed.acquire', label: 'Creating' } } },
      { projectFiles: true });
    expect(creating.steps.map(step => step.id)).toEqual(['create', 'install', 'copy', 'setup', 'ready']);
    // A Session without a folder keeps the four steps.
    expect(describeManagedCreationProgress('Guest', { kind: 'session_starting', operationAddress,
      operation: { ...operation, progress: { kind: 'phase', phase: 'setup', label: 'Setup' } } }).steps.map(step => step.id))
      .toEqual(['create', 'install', 'setup', 'ready']);
  });

  it('keeps Ready pending after acquisition success and completes only at Session success', () => {
    expect(describeManagedCreationProgress('Guest', { kind: 'acquiring',
      operation: { ...operation, actionId: 'machines.managed.acquire', state: 'succeeded' } }).steps).toEqual([]);
    expect(describeManagedCreationProgress('Guest', { kind: 'session_starting', operationAddress,
      operation: { ...operation, state: 'succeeded' } }).steps.map(step => step.state)).toEqual(['upcoming', 'upcoming', 'upcoming', 'done']);
  });

  it('does not fabricate installation or Setup history for a no-Setup Session', () => {
    const presentation = describeManagedCreationProgress('Guest', { kind: 'session_starting', operationAddress,
      operation: { ...operation, state: 'succeeded', progress: {
        kind: 'phase', phase: 'machines.managed.acquire', label: 'Creating',
      } } });
    expect(presentation.steps.map(step => step.state)).toEqual(['done', 'upcoming', 'upcoming', 'done']);
  });

  it.each(['failed', 'cancelled'] as const)('retains the unsuccessful setup stage when the Session is %s', state => {
    const presentation = describeManagedCreationProgress('Guest', { kind: 'session_starting', operationAddress,
      operation: { ...operation, state, progress: { kind: 'phase', phase: 'setup', label: 'Setup' } } });
    expect(presentation.steps.map(step => step.state)).toEqual(['upcoming', 'upcoming', 'failed', 'upcoming']);
    expect(presentation.operationStage).toEqual({ id: 'setup', label: 'Setup', state: 'failed' });
    expect(presentation.failed).toBe(true);
  });
});

describe('A creation as its transcript run and composer line (machine-pick-1204 group G)', () => {
  it('names each observed stage in the run and counts the current one on the composer line', () => {
    const run = presentManagedCreationRun('vercel-node22-7f3a', { kind: 'session_starting', operationAddress,
      operation: { ...operation, progress: { kind: 'phase', phase: 'ssh.installCli', label: 'Installing' } } });
    expect(run?.title).toBe(t('managedMachines.creation.starting', { name: 'vercel-node22-7f3a' }));
    expect(run?.steps.map(step => [step.label, step.state])).toEqual([
      [t('managedMachines.creation.create'), 'pending'],
      [t('managedMachines.creation.install'), 'running'],
      [t('managedMachines.creation.setup'), 'pending'],
      [t('managedMachines.add.status.ready'), 'pending'],
    ]);
    expect(run?.line).toBe(t('managedMachines.creation.startingStep', { name: 'vercel-node22-7f3a', current: 2, total: 4 }));
    expect(run?.failure).toBeNull();
  });

  it('names the copy stage by its own title', () => {
    const run = presentManagedCreationRun('Guest', { kind: 'session_starting', operationAddress,
      operation: { ...operation, progress: { kind: 'phase', phase: 'project_files_copy', label: 'copy' } } }, { projectFiles: true });
    expect(run?.steps[2]?.label).toBe(t('managedMachines.creation.copy'));
  });

  it('says the typed cause as a sentence when the start failed, its code once under Technical details', () => {
    const run = presentManagedCreationRun('vercel-node22-7f3a', { kind: 'session_starting', operationAddress,
      operation: { ...operation, state: 'failed', progress: { kind: 'phase', phase: 'machines.managed.acquire', label: 'Creating' },
        error: { errorCode: 'managed_start_refused', error: 'refused' } } });
    expect(run?.title).toBe(t('managedMachines.creation.startFailed', { name: 'vercel-node22-7f3a' }));
    expect(run?.steps[0]?.state).toBe('failed');
    expect(run?.line).toBe('Couldn’t start · your message is still queued');
    expect(run?.failure?.cause).not.toContain('managed_start_refused');
    expect(run?.failure?.details).toBe('managed_start_refused');
  });

  it('reads a one-off the draft still holds from its acquisition, with the failed stage\'s recorded time', () => {
    const run = presentManagedCreationRun('vercel-1', { kind: 'failed', code: 'target_unavailable',
      operation: { ...operation, actionId: 'machines.managed.acquire', state: 'failed',
        progress: { kind: 'phase', phase: 'machines.managed.acquire', label: 'Creating', steps: [
          { id: 'machines.managed.acquire', label: 'Create', state: 'failed', startedAt: 1000, settledAt: 5000 }] },
        error: { errorCode: 'target_unavailable', error: 'target_unavailable' } } });
    expect(run?.steps.map(step => [step.id, step.state, step.durationMs])).toEqual([
      ['create', 'failed', 4000], ['install', 'pending', undefined], ['setup', 'pending', undefined], ['ready', 'pending', undefined]]);
    expect(run?.failure?.cause).not.toContain('target_unavailable');
    expect(run?.failure?.details).toBe('target_unavailable');
  });

  it('says a typed refusal that arrives as the text of a general failure', () => {
    const run = presentManagedCreationRun('Guest', { kind: 'failed', code: 'action_failed', operation: { ...operation,
      actionId: 'machines.managed.acquire', state: 'failed', error: { errorCode: 'action_failed', error: 'controller_retired' } } });
    expect(run?.failure?.cause).toBe(t('session.startFailure.cause.controller_retired'));
    expect(run?.failure).not.toHaveProperty('stoppedAtStep');
  });

  it('says where the cause is when the provider\'s own command failed, and shows what it answered', () => {
    const run = presentManagedCreationRun('Guest', { kind: 'failed', code: 'native_intent_unconfirmed', operation: { ...operation,
      actionId: 'machines.managed.acquire', state: 'failed', error: { errorCode: 'native_intent_unconfirmed', error: 'native_intent_unconfirmed',
        details: { kind: 'managedNative', nativeCause: { localCause: 'native_command_failed', command: 'run', exitCode: 125,
          stderr: 'port is already allocated' } } } } });
    expect(run?.failure?.cause).toContain(t('approvals.failureUnworded'));
    expect(run?.failure?.details).toContain('port is already allocated');
  });

  it('names the failed step apart from the cause when no cause is known, and never says that a bare code is the cause', () => {
    const run = presentManagedCreationRun('E2B enc', { kind: 'failed', code: 'bootstrap.failed', managedId: 'paid', retryInstallationAvailable: true });
    expect(run?.steps.find(step => step.state === 'failed')?.id).toBe('install');
    expect(run?.failure).toEqual({
      cause: '', stoppedAtStep: t('managedMachines.creation.stoppedAtStep', { step: t('managedMachines.creation.install') }), details: 'bootstrap.failed' });
    // A Session's own start reads its recorded steps the same way.
    const starting = presentManagedCreationRun('E2B enc', { kind: 'session_starting', operationAddress,
      operation: { ...operation, state: 'failed', progress: { kind: 'phase', phase: 'setup', label: 'Setup' },
        error: { errorCode: 'some_unknown_code', error: 'some_unknown_code' } } });
    expect(starting?.failure?.stoppedAtStep).toBe(t('managedMachines.creation.stoppedAtStep', { step: t('managedMachines.creation.setup') }));
  });

  it('keeps the failure at Install Happier when it is read from its operation after a reload', () => {
    const run = presentManagedCreationRun('docker-1', { kind: 'failed', code: 'installation_failed', managedId: 'paid',
      operation: { ...operation, actionId: 'machines.managed.acquire', state: 'failed', domainRef: { kind: 'managedMachine', id: 'paid',
        resource: { contributionRef: { pluginId: 'machine.docker', localId: 'container' }, schemaVersion: 1, value: { id: 'c1' } } },
        error: { errorCode: 'installation_failed', error: 'installation_failed' } } });
    expect(run?.steps.map(step => [step.id, step.state])).toEqual([
      ['create', 'succeeded'], ['install', 'failed'], ['setup', 'pending'], ['ready', 'pending']]);
  });

  it('marks the last step when the machine joined and only its Session is still starting or was refused', () => {
    const progress = { kind: 'phase' as const, phase: 'machines.managed.agentStart', label: 'Starting Session' };
    const starting = presentManagedCreationRun('Guest', { kind: 'acquiring',
      operation: { ...operation, actionId: 'machines.managed.acquire', progress } });
    expect(starting?.steps.map(step => step.state)).toEqual(['succeeded', 'succeeded', 'succeeded', 'running']);
    const run = presentManagedCreationRun('Guest', { kind: 'failed', code: 'credential_scope_denied', managedId: 'managed-1',
      operation: { ...operation, actionId: 'machines.managed.acquire', state: 'failed', progress, error: {
        errorCode: 'credential_scope_denied', error: 'credential_scope_denied' } } });
    expect(run?.steps.map(step => step.state)).toEqual(['succeeded', 'succeeded', 'succeeded', 'failed']);
  });

  it('has no run before Send admits an operation', () => {
    expect(presentManagedCreationRun('Guest', { kind: 'idle' })).toBeNull();
  });
});
