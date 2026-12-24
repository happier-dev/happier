import { randomUUID } from 'node:crypto';
import type { ActionExecutorDeps } from '@happier-dev/protocol';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { confirmSessionAgentStartSelectionV1, SessionAgentStartSelectionV1Schema, type SessionAgentStartSelectionV1 } from '@happier-dev/protocol/sessions/agentStartSelectionV1';
import { resolveReceivedSessionRequester } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { CliSessionActionTransport } from '../../transport/cliActionTransport';
import { readSessionAgentStartSelection } from '../resolveCliActionCallerSession';
import type { CliActionDepsParams } from './types';

/** What the reviewed Session runs on, for this Account's own Review start on its own Session. */
export function createCliReviewSessionSetupReader(
  params: Pick<CliActionDepsParams, 'getCurrentAppliedChildSelection' | 'sessionId'>,
  { callSessionRpcForTransport, readTransportSessionOwnerMetadata, resolveTransportForSession, resumeInactiveSessionTransport }:
    Pick<CliSessionActionTransport, 'callSessionRpcForTransport' | 'readTransportSessionOwnerMetadata' | 'resolveTransportForSession' | 'resumeInactiveSessionTransport'>,
): NonNullable<ActionExecutorDeps['readReviewSessionSetup']> {
  return async ({ sessionId, agentTargetKeys }, context) => {
    // Another person's Review keeps the start their own admission gave it.
    if (resolveReceivedSessionRequester({ ...context,
      machineAdmission: context.machineAdmission ?? context.admittedHostWorkflowRequester }) !== null) return null;
    const { signal } = context;
    const transport = await resolveTransportForSession(sessionId, signal);
    if (!transport.ok || transport.rawSession.effectiveAccess?.level !== 'owner') return null;
    const { resolveBackendTargetFromSessionMetadata } = await import('@/session/backendTargets/resolveBackendTargetFromSessionMetadata');
    const backendTarget = resolveBackendTargetFromSessionMetadata(readTransportSessionOwnerMetadata(transport));
    const agentTargetKey = backendTarget ? buildBackendTargetKeyV2(backendTarget) : null;
    if (!agentTargetKey || !agentTargetKeys.includes(agentTargetKey)) return null;
    const settle = (selection: SessionAgentStartSelectionV1 | undefined) => ({ agentTargetKey,
      selection: confirmSessionAgentStartSelectionV1(selection, agentTargetKey) });
    if (transport.sessionId === params.sessionId && params.getCurrentAppliedChildSelection) {
      return settle(SessionAgentStartSelectionV1Schema.safeParse(await params.getCurrentAppliedChildSelection()).data);
    }
    // Only the Session's host knows what it runs on, so a stopped Session starts first, as for a Run in the Session.
    const resumed = await resumeInactiveSessionTransport({ transport, localId: `review.start:${randomUUID()}`,
      effectActionId: 'execution.run.start', executionAuthority: context.authority, signal, waitForReady: true });
    if (!resumed.ok) {
      const failureCause = 'failureCause' in resumed ? resumed.failureCause : undefined;
      return settle({ status: 'unavailable', ...(failureCause ? { failureCause } : {}) });
    }
    return settle((await readSessionAgentStartSelection({ transport, turnId: randomUUID(), callSessionRpcForTransport, signal }))?.selection);
  };
}
