import { randomUUID } from 'node:crypto';
import type { ActionExecutorDeps } from '@happier-dev/protocol';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { roleNamesOwnEngineV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import type { AccountRoleOverridesReadV1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { confirmSessionAgentStartSelectionV1, readRolesOnSessionSetupV1, type SessionAgentStartSelectionV1 } from '@happier-dev/protocol/sessions/agentStartSelectionV1';
import { resolveReceivedSessionRequester } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { RoleSourceReader } from '@/session/roles/roleSources';
import { projectSessionResumeActionFailure, type CliSessionActionTransport } from '../../transport/cliActionTransport';
import { readSessionAgentStartSelection } from '../resolveCliActionCallerSession';
import { projectSessionAgentStartSelection } from '../agentStartSelectionRpc';
import type { CliActionDepsParams } from './types';

/** What the reviewed Session runs on, for this Account's own Review start on its own Session. */
export function createCliReviewSessionSetupReader(
  params: Pick<CliActionDepsParams, 'getCurrentAppliedChildSelection' | 'sessionId'>,
  { callSessionRpcForTransport, readTransportSessionOwnerMetadata, resolveTransportForSession, resumeInactiveSessionTransport,
    readRoleSources, readReadyAccountRoleOverrides }:
    Pick<CliSessionActionTransport, 'callSessionRpcForTransport' | 'readTransportSessionOwnerMetadata' | 'resolveTransportForSession' | 'resumeInactiveSessionTransport'>
    & Readonly<{ readRoleSources: RoleSourceReader; readReadyAccountRoleOverrides: (signal?: AbortSignal) => Promise<AccountRoleOverridesReadV1> }>,
): NonNullable<ActionExecutorDeps['readReviewSessionSetup']> {
  return async ({ sessionId, reviewers }, context) => {
    // Another person's Review keeps the start their own admission gave it.
    if (resolveReceivedSessionRequester({ ...context,
      machineAdmission: context.machineAdmission ?? context.admittedHostWorkflowRequester }) !== null) return null;
    const { signal } = context;
    const transport = await resolveTransportForSession(sessionId, signal);
    if (!transport.ok || transport.rawSession.effectiveAccess?.level !== 'owner') return null;
    const { resolveBackendTargetFromSessionMetadata } = await import('@/session/backendTargets/resolveBackendTargetFromSessionMetadata');
    const metadata = readTransportSessionOwnerMetadata(transport);
    const backendTarget = resolveBackendTargetFromSessionMetadata(metadata);
    const agentTargetKey = backendTarget ? buildBackendTargetKeyV2(backendTarget) : null;
    const roleIds = agentTargetKey && await readRolesOnSessionSetupV1(reviewers, agentTargetKey, async roles => {
      const [roleSourceInventory, overrides] = await Promise.all([readRoleSources(signal, { roleIds: roles }), readReadyAccountRoleOverrides(signal)]);
      return roleId => overrides.status !== 'ready' || roleNamesOwnEngineV1({ roleId, roleSourceInventory, settingsOverrides: overrides.overrides,
        sessionRoles: readSessionRolesV1(metadata) ?? undefined });
    });
    if (!agentTargetKey || !roleIds) return null;
    const settle = (selection: SessionAgentStartSelectionV1 | undefined) => ({ agentTargetKey, roleIds,
      selection: confirmSessionAgentStartSelectionV1(selection, agentTargetKey) });
    if (transport.sessionId === params.sessionId && params.getCurrentAppliedChildSelection) {
      return settle(projectSessionAgentStartSelection(await params.getCurrentAppliedChildSelection()));
    }
    // Only the Session's host knows what it runs on, so a stopped Session starts first, as for a Run in the Session.
    const resumed = await resumeInactiveSessionTransport({ transport, localId: `review.start:${randomUUID()}`,
      effectActionId: 'execution.run.start', executionAuthority: context.authority, signal, waitForReady: true });
    if (!resumed.ok) {
      const failureCause = resumed.failureCause
        ?? projectActionFailureCauseV1(projectSessionResumeActionFailure(resumed));
      return settle({ status: 'unavailable', failureCause });
    }
    return settle((await readSessionAgentStartSelection({ transport, turnId: randomUUID(), callSessionRpcForTransport, signal }))?.selection);
  };
}
