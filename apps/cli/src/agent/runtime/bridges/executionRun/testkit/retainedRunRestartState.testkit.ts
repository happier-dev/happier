import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';

import type { ExecutionRunState } from '../executionRunTypes';

export function createRetainedRunRestartState(
  directory: string,
  sessionId: string | null,
  retentionPolicy: ExecutionRunState['retentionPolicy'],
): ExecutionRunState {
  return {
    runId: 'restart-run', callId: 'restart-call', sidechainId: 'restart-side', sessionId, depth: 2,
    intent: 'agent', backendId: 'test.agent', backendTarget: { kind: 'builtInAgent', agentId: 'test.agent' },
    instructions: 'Continue the exact task', permissionMode: 'read_only', retentionPolicy,
    runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1,
    launch: { cwd: directory, modelId: 'admitted-model' },
    resumeHandle: retentionPolicy === 'resumable'
      ? { kind: 'provider_session.v1', backendTarget: readBackendTargetRefV2({ kind: 'builtInAgent', agentId: 'test.agent' }), providerSessionId: 'exact-thread' }
      : null,
    notifyParentOnCompletion: true,
    inputTurns: { occurrenceId: 'old-occurrence', current: { turnId: 'old-turn', inputIds: ['exact-input'], state: 'active' } },
  };
}
