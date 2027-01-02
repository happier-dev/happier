import { describe, expect, it } from 'vitest';

import { resolveDaemonExecutionRunBrokerAuthority } from './executionRunBrokerAuthority';

const request = {
  v: 1 as const,
  requestNonce: '11111111-1111-4111-8111-111111111111',
  serverIdentityId: 'srv_home_one',
  requestingAccountId: 'account-one',
  workerMachineId: 'machine-one',
  executionRunId: 'run-one',
  expectedIntent: 'voice_agent' as const,
  expectedOccurrenceId: 'occurrence-one',
};

describe('resolveDaemonExecutionRunBrokerAuthority', () => {
  const liveCurrent = async () => ({
    status: 'current' as const,
    executionRunId: 'run-one',
    occurrenceId: 'occurrence-one',
    parentSessionId: 'session-one',
    intent: 'voice_agent' as const,
    runtimeState: 'active_turn' as const,
    activeTurnId: 'voice-turn-1',
    teamCredentialProviderModel: { resourceId: 'resource-one', deliveryMode: 'brokered' as const },
  });

  it('returns only the exact current Session-owned occurrence and active-turn state', async () => {
    await expect(resolveDaemonExecutionRunBrokerAuthority(request, {
      currentIdentity: { serverIdentityId: 'srv_home_one', machineId: 'machine-one' },
      listMarkers: async () => [{
        runId: 'run-one', happySessionId: 'session-one', intent: 'voice_agent', status: 'running',
        executionRunBrokerAuthorityV1: { occurrenceId: 'occurrence-one', turnState: 'active_turn' },
      }],
      resolveLiveAuthority: liveCurrent,
    })).resolves.toEqual({
      status: 'current',
      requestNonce: request.requestNonce,
      serverIdentityId: request.serverIdentityId,
      requestingAccountId: request.requestingAccountId,
      workerMachineId: request.workerMachineId,
      executionRunId: request.executionRunId,
      occurrenceId: 'occurrence-one',
      parentSessionId: 'session-one',
      intent: 'voice_agent',
      runtimeState: 'active_turn',
      activeTurnId: 'voice-turn-1',
      // The Run owner's own accepted selection travels to the Home unchanged.
      teamCredentialProviderModel: { resourceId: 'resource-one', deliveryMode: 'brokered' },
    });
  });

  it('routes a detached Run to the daemon-owned live controller without fabricating a Session', async () => {
    const detachedRequest = { ...request, expectedIntent: 'agent' as const };
    const projectSourceRef = { serverId: request.serverIdentityId, sourceId: 'team-project' };
    await expect(resolveDaemonExecutionRunBrokerAuthority(detachedRequest, {
      currentIdentity: { serverIdentityId: 'srv_home_one', machineId: 'machine-one' },
      listMarkers: async () => [{
        runId: 'run-one', happySessionId: null, intent: 'agent', status: 'running',
      }],
      resolveLiveAuthority: async ({ sessionId }) => ({
        status: 'current',
        executionRunId: 'run-one',
        occurrenceId: 'occurrence-one',
        parentSessionId: sessionId,
        projectSourceRef,
        intent: 'agent',
        runtimeState: 'idle',
        teamCredentialProviderModel: null,
      }),
    })).resolves.toEqual({
      status: 'current',
      requestNonce: request.requestNonce,
      serverIdentityId: request.serverIdentityId,
      requestingAccountId: request.requestingAccountId,
      workerMachineId: request.workerMachineId,
      executionRunId: request.executionRunId,
      occurrenceId: 'occurrence-one',
      parentSessionId: null,
      projectSourceRef,
      intent: 'agent',
      runtimeState: 'idle',
      activeTurnId: null,
      teamCredentialProviderModel: null,
    });
  });

  it('routes a foreign recipient attached Run to its exact Session authority without using custodian identity as recipient identity', async () => {
    const result = await resolveDaemonExecutionRunBrokerAuthority(request, {
      currentIdentity: { serverIdentityId: 'srv_home_one', machineId: 'machine-one' },
      listMarkers: async () => [{ runId: 'run-one', happySessionId: 'session-one', intent: 'voice_agent', status: 'running' }],
      resolveLiveAuthority: async input => {
        expect(input).toMatchObject({ sessionId: 'session-one', requestingAccountId: 'account-one' });
        return liveCurrent();
      },
    });
    expect(result).toMatchObject({ status: 'current', requestingAccountId: 'account-one', parentSessionId: 'session-one' });
  });

  it('attests a Workflow reviewer under its admitted guest Account', async () => {
    await expect(resolveDaemonExecutionRunBrokerAuthority(request, {
      currentIdentity: { serverIdentityId: 'srv_home_one', machineId: 'machine-one' },
      listMarkers: async () => [{ runId: 'run-one', happySessionId: null, intent: 'voice_agent', status: 'running' }],
      resolveLiveAuthority: async ({ requestingAccountId }) => {
        expect(requestingAccountId).toBe(request.requestingAccountId);
        return { ...await liveCurrent(), parentSessionId: null, workflowRunId: 'review-workflow' };
      },
    })).resolves.toMatchObject({
      status: 'current', parentSessionId: null, requestingAccountId: request.requestingAccountId,
      workflowRunId: 'review-workflow',
    });
  });

  it('preserves the detached Run owner’s refusal of a foreign requester', async () => {
    await expect(resolveDaemonExecutionRunBrokerAuthority(request, {
      currentIdentity: { serverIdentityId: 'srv_home_one', machineId: 'machine-one' },
      listMarkers: async () => [{ runId: 'run-one', happySessionId: null, intent: 'voice_agent', status: 'running' }],
      resolveLiveAuthority: async ({ requestingAccountId }) => {
        expect(requestingAccountId).toBe(request.requestingAccountId);
        return { status: 'not_current', reason: 'identity_mismatch' };
      },
    })).resolves.toMatchObject({ status: 'not_current', reason: 'identity_mismatch' });
  });

  it.each([
    ['wrong Home', { ...request, serverIdentityId: 'srv_other' }, 'identity_mismatch'],
    ['wrong Machine', { ...request, workerMachineId: 'machine-other' }, 'identity_mismatch'],
    ['wrong occurrence', { ...request, expectedOccurrenceId: 'occurrence-old' }, 'occurrence_mismatch'],
  ] as const)('rejects %s', async (_label, candidate, reason) => {
    await expect(resolveDaemonExecutionRunBrokerAuthority(candidate, {
      currentIdentity: { serverIdentityId: 'srv_home_one', machineId: 'machine-one' },
      listMarkers: async () => [{
        runId: 'run-one', happySessionId: 'session-one', intent: 'voice_agent', status: 'running',
        executionRunBrokerAuthorityV1: { occurrenceId: 'occurrence-one', turnState: 'idle' },
      }],
      resolveLiveAuthority: liveCurrent,
    })).resolves.toEqual({ status: 'not_current', requestNonce: candidate.requestNonce, reason });
  });

  it('rejects a current Run of the wrong runtime intent', async () => {
    await expect(resolveDaemonExecutionRunBrokerAuthority(request, {
      currentIdentity: { serverIdentityId: 'srv_home_one', machineId: 'machine-one' },
      listMarkers: async () => [{
        runId: 'run-one', happySessionId: 'session-one', intent: 'agent', status: 'running',
        executionRunBrokerAuthorityV1: { occurrenceId: 'occurrence-one', turnState: 'active_turn' },
      }],
      resolveLiveAuthority: async () => ({ status: 'not_current', reason: 'identity_mismatch' }),
    })).resolves.toEqual({
      status: 'not_current',
      requestNonce: request.requestNonce,
      reason: 'identity_mismatch',
    });
  });

  it.each([
    ['missing', [], 'not_found'],
    ['terminal', [{ runId: 'run-one', happySessionId: 'session-one', intent: 'voice_agent', status: 'succeeded' }], 'terminal'],
    ['unwitnessed', [{ runId: 'run-one', happySessionId: 'session-one', intent: 'voice_agent', status: 'running' }], null],
  ] as const)('handles a %s Run through marker routing plus live authority', async (_label, markers, reason) => {
    await expect(resolveDaemonExecutionRunBrokerAuthority(request, {
      currentIdentity: { serverIdentityId: 'srv_home_one', machineId: 'machine-one' },
      listMarkers: async () => markers,
      resolveLiveAuthority: reason === null
        ? liveCurrent
        : async () => ({ status: 'not_current' as const, reason }),
    })).resolves.toEqual(reason === null
      ? expect.objectContaining({ status: 'current', occurrenceId: 'occurrence-one' })
      : { status: 'not_current', requestNonce: request.requestNonce, reason });
  });

  it.each([
    ['Session', 'is no longer held', 'session-one', async () => ({ status: 'not_current' as const, reason: 'runtime_unavailable' as const })],
    ['Session', 'cannot be reached', 'session-one', async () => { throw new Error('connect ECONNREFUSED'); }],
    ['detached', 'is no longer held', null, async () => ({ status: 'not_current' as const, reason: 'runtime_unavailable' as const })],
  ] as const)('refuses a %s Run whose process %s by its live owner', async (_owner, _state, happySessionId, resolveLiveAuthority) => {
    await expect(resolveDaemonExecutionRunBrokerAuthority(request, {
      currentIdentity: { serverIdentityId: 'srv_home_one', machineId: 'machine-one' },
      listMarkers: async () => [{ runId: 'run-one', happySessionId, intent: 'voice_agent', status: 'running' }],
      resolveLiveAuthority,
    })).resolves.toEqual({ status: 'not_current', requestNonce: request.requestNonce, reason: 'runtime_unavailable' });
  });

  it('denies stale active marker authority after the live owner settled', async () => {
    await expect(resolveDaemonExecutionRunBrokerAuthority(request, {
      currentIdentity: { serverIdentityId: 'srv_home_one', machineId: 'machine-one' },
      listMarkers: async () => [{
        runId: 'run-one', happySessionId: 'session-one', intent: 'voice_agent', status: 'running',
        executionRunBrokerAuthorityV1: { occurrenceId: 'occurrence-one', turnState: 'active_turn' },
      }],
      resolveLiveAuthority: async () => ({ status: 'not_current', reason: 'terminal' }),
    })).resolves.toEqual({ status: 'not_current', requestNonce: request.requestNonce, reason: 'terminal' });
  });

  it('uses the resumed Review owner while the persisted marker still describes the finished occurrence', async () => {
    const reviewRequest = { ...request, expectedIntent: 'review' as const, expectedOccurrenceId: 'resumed-occurrence' };
    await expect(resolveDaemonExecutionRunBrokerAuthority(reviewRequest, {
      currentIdentity: { serverIdentityId: 'srv_home_one', machineId: 'machine-one' },
      listMarkers: async () => [{
        runId: 'run-one', happySessionId: 'session-one', intent: 'review', status: 'succeeded',
        executionRunBrokerAuthorityV1: { occurrenceId: 'finished-occurrence', turnState: 'idle' },
      }],
      // Session RPC boundary: provisioning already published this admitted resume;
      // the activity marker is written after the credential-backed provision.
      resolveLiveAuthority: async () => ({
        ...await liveCurrent(), intent: 'review', occurrenceId: 'resumed-occurrence', runtimeState: 'idle', activeTurnId: null,
      }),
    })).resolves.toMatchObject({ status: 'current', intent: 'review', occurrenceId: 'resumed-occurrence' });
  });

  it('denies an old occurrence after the live owner replaced it even when the marker write failed', async () => {
    await expect(resolveDaemonExecutionRunBrokerAuthority(request, {
      currentIdentity: { serverIdentityId: 'srv_home_one', machineId: 'machine-one' },
      listMarkers: async () => [{
        runId: 'run-one', happySessionId: 'session-one', intent: 'voice_agent', status: 'running',
        executionRunBrokerAuthorityV1: { occurrenceId: 'occurrence-one', turnState: 'active_turn' },
      }],
      resolveLiveAuthority: async () => ({ status: 'not_current', reason: 'occurrence_mismatch' }),
    })).resolves.toEqual({ status: 'not_current', requestNonce: request.requestNonce, reason: 'occurrence_mismatch' });
  });

  it('fails closed when the live Session owner cannot be reached', async () => {
    await expect(resolveDaemonExecutionRunBrokerAuthority(request, {
      currentIdentity: { serverIdentityId: 'srv_home_one', machineId: 'machine-one' },
      listMarkers: async () => [{
        runId: 'run-one', happySessionId: 'session-one', intent: 'voice_agent', status: 'running',
      }],
      resolveLiveAuthority: async () => { throw new Error('socket unavailable'); },
    })).resolves.toEqual({ status: 'not_current', requestNonce: request.requestNonce, reason: 'runtime_unavailable' });
  });
});
