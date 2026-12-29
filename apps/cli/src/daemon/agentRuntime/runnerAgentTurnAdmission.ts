import { isUnapprovedWorkForAnotherPersonV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { openSessionGitIdentityV1 } from '@happier-dev/protocol/scm/sessionGitIdentityV1';

import { decodeBase64 } from '@/api/encryption';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { writeGitTurnIdentity } from '@/scm/gitTurnIdentity';
import { isHostAgentIsolationPolicyUnread, type HostAgentIsolationLaunchSnapshot } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import {
  AgentSessionRunnerBindingV1Schema,
} from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import {
  TURN_ADMISSION_TEAM_CREDENTIAL_BINDING_NOT_CURRENT,
  type AgentRuntimeDaemonServiceRequestV1,
  type AgentRuntimeDaemonServiceResponseV1,
} from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';

/**
 * Whether a Session runtime's brokered Team endpoint is a current binding of
 * this daemon. The endpoint is a loopback listener of the daemon process that
 * opened it, pinned to the resource revision it opened at.
 */
export type RunnerSessionBrokeredTeamEndpoint = 'not_brokered' | 'current' | 'not_current';

export type RunnerAgentNewTurnAdmissionDecision =
  | Readonly<{ status: 'admitted' }>
  | Readonly<{
      status: 'denied';
      reason: 'retained_agent_binding_invalid' | typeof TURN_ADMISSION_TEAM_CREDENTIAL_BINDING_NOT_CURRENT;
    }>;

export function evaluateRunnerAgentNewTurnAdmission(
  input: Readonly<{
    retainedAgent: unknown;
    brokeredTeamEndpoint?: RunnerSessionBrokeredTeamEndpoint;
  }>,
): RunnerAgentNewTurnAdmissionDecision {
  try {
    AgentSessionRunnerBindingV1Schema.parse(input.retainedAgent);
  } catch {
    return Object.freeze({
      status: 'denied',
      reason: 'retained_agent_binding_invalid',
    });
  }

  // No effect yet: a runtime whose Agent would dial a dead or pinned-stale
  // broker endpoint is refused before input reaches it; reopening it opens a
  // fresh binding through Home admission.
  if (input.brokeredTeamEndpoint === 'not_current') {
    return Object.freeze({ status: 'denied', reason: TURN_ADMISSION_TEAM_CREDENTIAL_BINDING_NOT_CURRENT });
  }

  // A retained Session is admitted by its exact daemon-service authority and
  // tracked runner/turn witness before privileged work reaches this decision.
  // Its direct immutable binding is the structural G maximum; the desired H
  // Agent and its declarations are neither G authority nor evidence that G
  // was revoked.
  // Operation-specific services continue to intersect that maximum with their
  // live trust, resource, account, HostAccess and executable owners.
  return Object.freeze({ status: 'admitted' });
}

export async function authorizeRunnerAgentNewTurn(
  input: Readonly<{
    retainedAgent: unknown;
    brokeredTeamEndpoint?: RunnerSessionBrokeredTeamEndpoint;
  }>,
): Promise<RunnerAgentNewTurnAdmissionDecision> {
  return evaluateRunnerAgentNewTurnAdmission(input);
}

/** The name another person's message brought. Whose message, which one and which Session comes from the admitted turn. */
async function openTurnGitIdentity(input: Readonly<{ sealed?: string; accountId?: string; messageId: string;
  session: Readonly<{ sessionId: string; readHomeId: () => Promise<string | null> }> }>) {
  const { sealed, accountId, messageId, session } = input;
  if (!sealed || !accountId) return null;
  const installation = readInstallationIdentityIfExistsSync();
  const homeId = installation && await session.readHomeId().catch(() => null);
  return installation && homeId ? openSessionGitIdentityV1({ sealed, accountId, messageId, sessionId: session.sessionId, homeId,
    installationPrivateKey: decodeBase64(installation.privateKey, 'base64url') }) : null;
}

/** The private service publishes the same retained-Agent decision with its exact input witness. */
export async function authorizeRunnerAgentTurnAdmission(input: Readonly<{
  retainedAgent: unknown;
  brokeredTeamEndpoint?: RunnerSessionBrokeredTeamEndpoint;
  readDirectCredentialWithdrawal?: () => Promise<'team' | 'personal' | null>;
  witness: Extract<AgentRuntimeDaemonServiceRequestV1['operation'], { kind: 'turn.admission.authorize' }>['witness'];
  sealedGitIdentityV1?: string;
  /** Said by the Session's own process: nobody sent a message for this turn now. */
  keepsGitName?: boolean;
  /** The Session whose Agent gets the turn, and whose Session it is. A Run has its own name from its launch. */
  session?: Readonly<{ sessionId: string; accountId: string | null; agentIsolation?: HostAgentIsolationLaunchSnapshot;
    readHomeId: () => Promise<string | null> }>;
}>): Promise<AgentRuntimeDaemonServiceResponseV1> {
  const decision = await authorizeRunnerAgentNewTurn({ retainedAgent: input.retainedAgent,
    ...(input.brokeredTeamEndpoint ? { brokeredTeamEndpoint: input.brokeredTeamEndpoint } : {}) });
  if (decision.status === 'admitted') {
    const credentialScope = await input.readDirectCredentialWithdrawal?.();
    if (credentialScope) return { ok: true, result: { kind: 'turn.admission', status: 'denied', reason: 'access_removed', credentialScope } };
  }
  if (decision.status === 'admitted' && input.session && !input.keepsGitName) {
    const isolation = input.session.agentIsolation;
    const requester = input.witness.actionRequestAttributionV1?.requester?.accountId;
    // Before the message reaches the Agent, so no command of this turn can still carry the last person's name.
    await writeGitTurnIdentity(input.session.sessionId, isUnapprovedWorkForAnotherPersonV1({
      runtimeAccountId: input.session.accountId ?? undefined, actionRequestAttributionV1: input.witness.actionRequestAttributionV1,
    }) ? { accountId: requester, person: await openTurnGitIdentity({ sealed: input.sealedGitIdentityV1, accountId: requester,
      messageId: input.witness.inputId, session: input.session }) } : 'own', {
      // Until this computer's own record is read after a restart, nothing says it has separate system users.
      isolated: isolation?.enabled === true && !isHostAgentIsolationPolicyUnread(isolation) });
  }
  return { ok: true, result: decision.status === 'admitted'
    ? { kind: 'turn.admission', status: 'admitted', witness: input.witness }
    : { kind: 'turn.admission', status: 'denied', reason: decision.reason } };
}
