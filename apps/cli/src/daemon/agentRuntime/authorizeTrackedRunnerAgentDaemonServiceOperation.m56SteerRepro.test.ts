import { describe, expect, it } from 'vitest';

import type { AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { projectAgentRuntimeDaemonServiceTurnWitnessV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceTurnWitness';
import type { TrackedSession } from '../types';
import {
  createAgentSessionRunnerFactoryBinding,
} from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import {
  authorizeTrackedRunnerAgentDaemonServiceOperation,
} from './authorizeTrackedRunnerAgentDaemonServiceOperation';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

const binding = createAgentSessionRunnerFactoryBinding({
  v: 1,
  pluginId: 'plugin.runner',
  pluginVersion: '1.0.0',
  agentId: 'runner',
  localAgentId: 'runner',
  sourceCustody: {
    kind: 'managed',
    immutableGenerationId: 'generation-g',
    installSource: 'localPath',
  },
  locator: {
    module: './runtime.mjs',
    export: 'createRuntime',
    runtimeApiVersion: 1,
  },
  normalizedModulePath: 'runtime.mjs',
  loadMode: 'immutable-js',
});
const sessionId = 'session-1';
const runner = {
  pid: 42,
  processStartTimeMs: 123,
  processCommandHash: '5'.repeat(64),
  snapshotIdentity: 'snapshot:test',
};
const direct = Object.freeze({
  sessionId,
  runner,
  retainedAgent: binding,
});
const witness = {
  turnId: 'turn-1',
  inputId: 'input-1',
  userMessageSeq: 7,
  userMessageSeqs: [6, 7],
};

function tracked(admission: typeof witness): TrackedSession {
  return {
    trackingKey: legacyPidSessionTrackingKey(41), pid: 41,
    sessionRunnerPid: 42,
    startedBy: 'daemon',
    happySessionId: sessionId,
    runnerAgentSourceCustodyV1: binding.sourceCustody,
    processStartTimeMs: 123,
    processCommandHash: '5'.repeat(64),
    runnerProcessIdentity: { pid: runner.pid, processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash },
    agentRuntimeDaemonServiceAdmittedTurnId:
      admission.turnId,
    agentRuntimeDaemonServiceAdmittedInputId:
      admission.inputId,
    agentRuntimeDaemonServiceAdmittedUserMessageSeq:
      admission.userMessageSeq,
    agentRuntimeDaemonServiceAdmittedUserMessageSeqs:
      [...admission.userMessageSeqs],
  };
}

describe('tracked daemon-service authorization after a native steer', () => {
  it('continues authorizing the admitted turn after accepting another Queue input', async () => {
    let observe: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    let sequence = 0;
    const provider: AgentSessionRuntime = {
      async send(request) {
        observe?.({
          kind: 'input-accepted', sessionId, sequence: ++sequence, emittedAtMs: sequence,
          inputIds: request.inputIds, delivery: request.delivery,
        });
        if (request.delivery.kind === 'newTurn') {
          observe?.({
            kind: 'turn-start', sessionId, sequence: ++sequence, emittedAtMs: sequence,
            turnId: request.delivery.turnId, startedBy: 'host',
          });
        }
        return { status: 'admitted' };
      },
      watch(listener) {
        observe = listener;
        return { dispose() { observe = undefined; } };
      },
      dispose() {},
    };
    let current: TrackedSession | undefined;
    const native = createNativeAgentSessionOperations(
      provider, sessionId, undefined, undefined, undefined, undefined, undefined, {
        context: {} as AgentSessionRuntimeContext, cwd: '/workspace', connectedAccounts: [],
        capabilities: { open: ['create'], delivery: ['newTurn', 'steer'], cancel: false },
        cancellation: { declared: false }, configuration: { declared: false },
        compaction: { capability: null },
      },
      undefined, [], undefined, undefined,
      async (input) => {
        const admitted = projectAgentRuntimeDaemonServiceTurnWitnessV1(input);
        if (admitted.userMessageSeq === null) throw new Error('Expected a committed Queue input');
        current = tracked({ ...admitted, userMessageSeq: admitted.userMessageSeq });
        return { status: 'admitted' };
      },
    );
    const callDaemonService = (admission = current) => {
      if (!admission) throw new Error('Expected the daemon to record the admission');
      const active = native.readActiveTurnAdmissionWitness?.();
      const refused: string[] = [];
      const ok = authorizeTrackedRunnerAgentDaemonServiceOperation({
        ...direct, tracked: admission,
        witness: active ? projectAgentRuntimeDaemonServiceTurnWitnessV1(active) : undefined,
        allowIdleCurrentGeneration: false, onRefused: (predicate) => refused.push(predicate),
      });
      return { ok, refused };
    };

    try {
      await native.sendTurnPrompt('first input', {
        localId: witness.inputId, turnId: witness.turnId,
        userMessageSeq: witness.userMessageSeq, userMessageSeqs: witness.userMessageSeqs,
      });
      expect(callDaemonService()).toEqual({ ok: true, refused: [] });

      await native.steerInFlightTurn('steer input', {
        localId: 'input-steer', userMessageSeq: 9, userMessageSeqs: [9],
      });
      expect(callDaemonService()).toEqual({ ok: true, refused: [] });
      expect(native.readActiveTurnAdmissionWitness?.()).toMatchObject({
        inputId: witness.inputId, sourceInputId: 'input-steer',
      });

      const previousAdmission = current;
      if (!previousAdmission) throw new Error('Expected the original daemon admission');
      observe?.({ kind: 'turn-complete', sessionId, turnId: witness.turnId, sequence: ++sequence, emittedAtMs: sequence });
      await native.sendTurnPrompt('next input', {
        localId: 'input-2', turnId: 'turn-2', userMessageSeq: 10, userMessageSeqs: [10],
      });
      expect(callDaemonService(previousAdmission)).toEqual({ ok: false, refused: ['turn_witness'] });
      expect(callDaemonService()).toEqual({ ok: true, refused: [] });
    } finally {
      await native.resetOrDisposeRuntime();
    }
  });
});
