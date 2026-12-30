import { describeScmSshFailure } from '@/scm/operations/userFacingErrors';
import { t } from '@/text';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readProjectOpenRefusalGuidanceV1, type OpenProjectResultV1 } from '@happier-dev/protocol/projects/openProjectV1';
import type { MachineAvailabilityDiagnosticV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { isInstallationKeyRefusalV1 } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { resolveMachineAvailabilityReasonCopy, resolveMachineCustodyRefusalCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { resolveWorkspaceSyncErrorTranslationKey } from '@/sync/domains/sessionHandoff/workspaceSyncPresentation';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';

type ProjectOpenRefusalPresentation = Readonly<{ title: string; description?: string; details: readonly string[] }>;

/**
 * The refusal in the person's terms: what went wrong, then what to do next. Codes stay behind Details:
 * the refusal code, then the failed step's own code or error class, its native reason, and target phase when supplied.
 */
export function projectOpenRefusalPresentation(code: string, gitRef: string | null,
    remediation?: Extract<OpenProjectResultV1, { kind: 'refused' }>['remediation'],
    /** The repository being opened, as the Source row shows it; null when none is known. */
    repository?: string | null,
    failureCause?: ActionFailureCauseV1,
    /** The subfolder this Open asked for; null when it asked for the whole repository. */
    subfolder?: string | null,
    unavailableMachine?: Readonly<{ reason: MachineAvailabilityDiagnosticV1['reason']; name: string }>, message?: string, sshUrl?: string): ProjectOpenRefusalPresentation {
    const failed = failureCause?.errorCode ?? failureCause?.errorClass;
    const nativeReason = failureCause && 'nativeErrorReason' in failureCause ? failureCause.nativeErrorReason : undefined;
    const targetPhase = failureCause?.phase;
    const details = [code];
    if (failed && failed !== code) details.push(failed);
    if (nativeReason && !details.includes(nativeReason)) details.push(nativeReason);
    if (targetPhase === 'projects.open.target_profile' || targetPhase === 'projects.open.target_currentness') {
        details.push(targetPhase);
    }
    const shown = (title: string, description?: string): ProjectOpenRefusalPresentation =>
        ({ title, ...(description ? { description } : {}), details });
    if (targetPhase === 'projects.open.target_profile') return shown(t('newApp.machineHomeMismatch'));
    if (targetPhase === 'projects.open.target_currentness') {
        return shown(t('projects.open.targetMismatch'), t('projects.open.targetMismatchHint'));
    }
    if (message) return shown(message);
    if (code === 'invalid_materialization') {
        const guidance = readProjectOpenRefusalGuidanceV1(code);
        if (guidance) return shown(guidance);
    }
    if (code === PAIRING_CONTENT_RELINK_REQUIRED) return shown(t('errors.ownMachineKeysOutdated'));
    if (isInstallationKeyRefusalV1(code)) return shown(t('deploymentRecovery.remedy.installation_key_unbound'));
    const ssh = describeScmSshFailure(nativeReason, sshUrl);
    if (ssh?.title) return shown(ssh.title, ssh.description);
    if (code === 'REMOTE_AUTH_REQUIRED') return shown(
        repository ? t('projects.open.gitDenied', { repository }) : t('errors.authenticationFailed'),
        ssh?.description ?? remediation?.label ?? t('projects.open.gitDeniedHint'));
    if (code === 'github_account_access_required') return shown(
        repository ? t('projects.open.gitDenied', { repository }) : t('errors.authenticationFailed'),
        t('projects.open.githubAccountNeeded'));
    if (code === 'REMOTE_RATE_LIMITED') return shown(t('projects.open.githubRateLimited'),
        remediation?.action === 'connect_github' ? t('projects.open.githubConnectHint') : undefined);
    if (code === 'REMOTE_NOT_FOUND') return shown(t('projects.open.repositoryNotFound'));
    if (code === 'REMOTE_NETWORK_FAILED') return shown(t('errors.networkError'), t('diagnosis.findings.noOnlineMachines.steps.checkNetwork'));
    if (code === 'NOT_REPOSITORY') return shown(t('files.sourceControlOperations.preflightReasons.notRepository'));
    if (code === 'FEATURE_UNSUPPORTED') return shown(t('projects.open.cloneUnsupported'), t('projects.open.cloneUnsupportedHint'));
    if (code === 'BACKEND_UNAVAILABLE') return shown(t('projects.open.hostingProviderUnavailable'), t('projects.open.hostingProviderUnavailableHint'));
    if (code === 'target_mismatch') return shown(t('projects.open.targetMismatch'), t('projects.open.targetMismatchHint'));
    if (code === 'machine_access_denied') return shown(t('projects.open.accessDenied'), t('projects.open.accessDeniedHint'));
    const custodyCopy = resolveMachineCustodyRefusalCopy(code, failureCause);
    if (custodyCopy) return shown(custodyCopy, t('projects.open.accessDeniedHint'));
    if (code.startsWith('requester_') || code === 'session_requester_unavailable' || code === 'machine_admission_unavailable')
        return shown(t('projects.open.accessUnconfirmed'), t('projects.open.accessUnconfirmedHint'));
    if (code === 'invalid_input') return shown(t('projects.open.requestUnreadable'), t('projects.open.requestUnreadableHint'));
    if (code === 'git_selection_unavailable') {
        const syncCopy = resolveWorkspaceSyncErrorTranslationKey(code);
        if (syncCopy) return shown(t(syncCopy));
    }
    if (code === RPC_ERROR_CODES.UPDATE_REQUIRED) return shown(t('errors.machineActionUnsupported'));
    // The Machines owner's observed reason (offline, stopped, suspended): its one sentence already says when to retry.
    const availabilityCopy = resolveMachineAvailabilityReasonCopy(unavailableMachine?.reason ?? code, unavailableMachine?.name);
    if (availabilityCopy) return shown(availabilityCopy);
    if (code.includes('unreachable') || code.includes('offline'))
        return shown(t('workspaceSync.start.blocked.targetMachineOffline'), t('projects.open.machineOfflineHint'));
    if (gitRef && code.includes('ref')) return shown(t('projects.open.refMissing', { ref: gitRef }), t('projects.open.refMissingHint'));
    // A clone never takes over a folder already at its destination; the hint names the two ways on.
    if (code === 'destination_exists') return shown(t('projects.open.destinationExists'), t('projects.open.destinationExistsHint'));
    if (code === 'repository_subfolder_missing') return shown(t('projects.open.subfolderMissing'),
        t('projects.open.subfolderMissingHint', { subfolder: subfolder?.trim() || t('projects.open.subfolderInRepository') }));
    if (code === 'invalid_directory' || code === 'INVALID_PATH') return shown(t('projects.open.folderUnusable'), t('projects.open.folderUnusableHint'));
    // These two sentences already say what to do next.
    if (code.includes('folder') || code.includes('path')) return shown(t('projects.open.invalidFolder'));
    if (code.includes('source') && code.includes('changed')) return shown(t('projects.open.sourceChanged'));
    if (code.includes('source')) return shown(t('projects.open.sourceUnavailable'), t('projects.open.sourceUnavailableHint'));
    // Unclassified: say it failed, never that the Machine can't do it.
    return shown(t('projects.open.failed'), t('projects.open.failedHint'));
}

type ProjectOpenRefusal = Extract<OpenProjectResultV1, { kind: 'refused' }>;

/**
 * A member's first Keep updated or Copy on a Machine that keeps each person's work separate is refused with the
 * daemon's proposed private folder (`destinationReview`). It is a review, not an error: read here, before the
 * refusal is mapped to a display error, and offered only for the Home and Machine this Open chose. The person
 * puts it in the Use section's own folder field and confirms with Open project; nothing is created before that.
 */
export function readProjectOpenPrivateDestinationReview(result: ProjectOpenRefusal,
    draft: Readonly<{ serverId: string; machineId: string | null; machineHomeDir?: string | null }>):
    (ProjectOpenRefusalPresentation & Readonly<{ destination: string }>) | null {
    const review = result.code === 'workspace_private_checkout_review_required' ? result.destinationReview : undefined;
    if (!review || review.machineId !== draft.machineId
        || !areServerProfileIdentifiersEquivalent(review.serverId, draft.serverId)) return null;
    const destination = `${review.destinationParentPath.replace(/[\\/]+$/u, '')}/${review.destinationDirectoryName}`;
    return {
        destination,
        title: t('projects.open.privateDestinationTitle'),
        description: t('projects.open.privateDestinationReview', { folder: formatPathRelativeToHome(destination, draft.machineHomeDir) }),
        details: [result.code],
    };
}
