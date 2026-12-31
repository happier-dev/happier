import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import type { SessionAgentUpdateNoticeV1, SessionSpawnNewActionResultV1, SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { SessionSpawnLaunchErrorV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnLaunchErrorV1';
import { GEMINI_ACP_CREDENTIALS_UNAVAILABLE, REQUESTER_AGENT_CREDENTIAL_REQUIRED } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { AgentInstallJobFailureCodeSchema, AgentInstallUnavailableReasonSchema } from '@happier-dev/protocol/daemon/agent-install-jobs';

import { AgentInstallJobRpcError } from '@/agents/machineAgents/installJobs/api';
import { presentAgentInstallJobFailure, presentAgentInstallJobRpcFailure } from '@/agents/machineAgents/installJobs/presentAgentInstallJobFailure';
import { formatRequesterMachineName, type RequesterDisclosureModel } from '@/components/machines/managed/requesterDisclosureNotice';
import { isMachineAgentStartRefusalCode, type MachineAgentStartRefusalCode } from './machineAgentStartRefusalCode';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { Modal } from '@/modal';
import { t } from '@/text';

export { isMachineAgentStartRefusalCode, type MachineAgentStartRefusalCode };

function machineAgentStartRefusalTitle(code: MachineAgentStartRefusalCode, names: { agent: string; machine: string }): string {
  switch (code) {
    case SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING: return t('machineAgents.spawnCliMissing', names);
    case SPAWN_SESSION_ERROR_CODES.AGENT_CLI_NOT_READY: return t('machineAgents.spawnCliNotReady', names);
    case SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT: return t('machineAgents.spawnSignedOut', names);
    case GEMINI_ACP_CREDENTIALS_UNAVAILABLE: return t(`session.startFailure.cause.${code}`);
  }
}

function machineAgentSetupOwnerCopy(owner: string | null): string {
  return owner ? t('machineAgents.setupOwner', { owner }) : t('machineAgents.setupMachineOwner');
}

/** What a signed-out Agent needs next: the person signs in, or asks the owner of a shared Machine to. */
function machineAgentSignInRecovery(agent: string, shared: boolean): string {
  return shared ? t('machineAgents.sharedSignInRecovery', { agent }) : t('machineAgents.signInOrSwitchMachine', { agent });
}

function machineAgentCredentialRecovery(
  code: MachineAgentStartRefusalCode,
  failureCause: SessionSpawnLaunchErrorV1['failureCause'],
  names: { agent: string; machine: string },
): string | null {
  return code === SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT && failureCause?.code === REQUESTER_AGENT_CREDENTIAL_REQUIRED
    ? t('machineAgents.requesterCredentialRequired', names)
    : null;
}

/** What the computer's installer said, from the refused start: its reason when it began no install, its failure code otherwise. */
export function readMachineAgentInstallFailureCode(refusal: SessionSpawnNewResultV1 | SessionSpawnNewActionResultV1 | undefined): string | undefined {
  const cause = refusal && 'failureCause' in refusal ? refusal.failureCause : undefined;
  return (cause?.errorCode === 'install_unavailable' ? cause.nativeErrorReason : undefined) ?? cause?.errorCode ?? undefined;
}

/** The start installs a missing Agent; when that failed or never began, the installer's own reason. */
function machineAgentInstallFailure(errorCode: string | undefined): string | null {
  const code = AgentInstallJobFailureCodeSchema.safeParse(errorCode);
  if (!code.success) {
    const reason = AgentInstallUnavailableReasonSchema.safeParse(errorCode).data;
    if (!reason && errorCode !== 'member_install_unavailable') return null;
    const refused = presentAgentInstallJobRpcFailure(new AgentInstallJobRpcError(
      errorCode === 'member_install_unavailable' ? errorCode : 'install_unavailable', undefined, reason));
    return `${refused.title}. ${refused.body}`;
  }
  const { title, body } = presentAgentInstallJobFailure({ kind: 'failed', code: code.data, stepId: '', message: '' });
  return `${title}. ${body}`;
}

export function describeInlineMachineAgentStartRefusal(
  refusal: Readonly<{
    code: MachineAgentStartRefusalCode;
    failureCause?: SessionSpawnLaunchErrorV1['failureCause'];
    installFailureCode?: string;
    agentTitle: string;
    machineName: string;
    requesterMachine?: Pick<RequesterDisclosureModel, 'owner' | 'machine'>;
  }>,
): string {
  const { code, requesterMachine, agentTitle: agent } = refusal;
  const machine = requesterMachine
    ? formatRequesterMachineName(requesterMachine.owner, requesterMachine.machine)
    : refusal.machineName;
  const names = { agent, machine };
  const requesterRecovery = machineAgentCredentialRecovery(code, refusal.failureCause, names);
  if (requesterRecovery) return requesterRecovery;
  const title = machineAgentStartRefusalTitle(code, names);
  if (code === SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT) {
    return `${title} ${machineAgentSignInRecovery(agent, requesterMachine !== undefined)}`;
  }
  const installFailure = machineAgentInstallFailure(refusal.installFailureCode);
  if (installFailure) return `${title} ${installFailure}`;
  return requesterMachine ? `${title} ${machineAgentSetupOwnerCopy(requesterMachine.owner)}` : title;
}

/** A successful launch used the installed version while its optional update needs attention. */
export function presentMachineAgentUpdateNotice(
  notice: Readonly<{ status: SessionAgentUpdateNoticeV1['status']; agentTitle: string; machineName: string; requestId: string }>,
): void {
  publishPresentationNotice({
    key: `machine-agent-update:${notice.requestId}`,
    severity: 'warning',
    message: [
      notice.status === 'pending'
        ? t('machineAgents.updatePendingNotice', { agent: notice.agentTitle })
        : t('machineAgents.updateFailedNotice', { agent: notice.agentTitle }),
      t('machineAgents.sessionStartedWithInstalledVersion', { machine: notice.machineName }),
      t('session.startFailure.requestId', { id: notice.requestId }),
    ].join('\n'),
  });
}

/**
 * A Machine refused to start an Agent that needs setup or sign-in: say which, keep the draft, and
 * lead to that Machine's Agents page (lab agent-setup ST). This is Machine recovery; Home Account recovery
 * is a different identity and a different destination.
 *
 * `setupTarget` is null where the person cannot go to the Machine, which leaves the alert informational.
 * Returns false for any other code, so the caller keeps its own failure presentation.
 */
export function presentMachineAgentStartRefusal(
  refusal: Readonly<{
    code: unknown;
    failureCause?: SessionSpawnLaunchErrorV1['failureCause'];
    installFailureCode?: string;
    /** Opens this Agent on the page it leads to. */
    agentId?: string | null;
    agentTitle: string;
    machineName: string;
    /** Present when setup requires the Machine owner's help; null is an unnamed owner. */
    setupOwnerName?: string | null;
    setupTarget: Readonly<{ machineId: string; serverId: string }> | null;
    openSetup: (href: ReturnType<typeof machinePageHref>) => void;
  }>,
): boolean {
  if (!isMachineAgentStartRefusalCode(refusal.code)) return false;
  const needsSetup = refusal.code !== SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT;
  const names = { agent: refusal.agentTitle, machine: refusal.machineName };
  const requesterRecovery = machineAgentCredentialRecovery(refusal.code, refusal.failureCause, names);
  const installFailure = machineAgentInstallFailure(refusal.installFailureCode);
  const { setupTarget } = refusal;
  Modal.alert(
    requesterRecovery ?? machineAgentStartRefusalTitle(refusal.code, names),
    [...(installFailure ? [installFailure] : []),
      ...(needsSetup || requesterRecovery ? [] : [machineAgentSignInRecovery(refusal.agentTitle, refusal.setupOwnerName !== undefined)]),
      t('machineAgents.draftKept'), ...(needsSetup && refusal.setupOwnerName !== undefined
      ? [machineAgentSetupOwnerCopy(refusal.setupOwnerName)]
      : [])].join('\n\n'),
    [
      { text: t('machineAgents.actionCancel'), style: 'cancel' },
      ...(setupTarget
        ? [
            {
              text: requesterRecovery ? t('machineAgents.chooseAccountOrKey') : needsSetup
                ? t('machineAgents.setUp')
                : t('machineAgents.actionSignIn'),
              onPress: () =>
                refusal.openSetup(machinePageHref({ door: 'rail', target: setupTarget, page: 'agents',
                  ...(refusal.agentId ? { agentId: refusal.agentId } : {}) })),
            },
          ]
        : []),
    ],
  );
  return true;
}
