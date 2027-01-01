import { readDeploymentFailureRecoverySentencesV1, readDeploymentFailureRecoveryV1, readDeploymentRefusalRecoveryV1,
  type DeploymentFailureRecoveryPresentationV1, type DeploymentRecoverySentenceV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';

import { t } from '@/text';
import { readOtherMachineOwner } from '@/components/machines/setup/machineSignInScope';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storageStore';
import { describeSavedContentAuthorshipRefusal, resolveMachineShareRefusalCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';

type RecoveryArgs = Parameters<typeof readDeploymentFailureRecoveryV1>;

/** The Protocol's recovery owner chooses the sentence; here it is said in the person's language. */
export function readDeploymentFailureRecoveryText(...args: RecoveryArgs): DeploymentFailureRecoveryPresentationV1 {
  return say(readDeploymentFailureRecoveryV1(...args), args);
}

/** Null when that owner has no recovery for the code, so the caller keeps its own sentence. */
export function readDeploymentRefusalRecoveryText(
  errorCode: RecoveryArgs[0], details?: RecoveryArgs[1], request?: RecoveryArgs[2], cause?: RecoveryArgs[3],
  context?: { machine?: string | null },
): DeploymentFailureRecoveryPresentationV1 | null {
  const args: RecoveryArgs = [errorCode, details, request, cause];
  const shareRefusal = resolveMachineShareRefusalCopy(errorCode, cause);
  if (shareRefusal) return { requiredFact: shareRefusal.code, remedy: shareRefusal.message, remedyIsCause: true,
    nextAction: { kind: 'navigate', destination: 'machines', label: t('settingsPlugins.targetSelection.chooseMachine') } };
  const recovery = readDeploymentRefusalRecoveryV1(...args);
  const authorship = describeSavedContentAuthorshipRefusal(errorCode, details);
  if (authorship) return { ...readDeploymentFailureRecoveryV1(...args), remedy: authorship };
  const said = recovery && say(recovery, args, context);
  const guestRemedy = said && errorCode === 'installation_key_unbound' ? describeKeyRefusalForGuest(details) : null;
  return guestRemedy ? { ...said!, remedy: guestRemedy } : said;
}

/** On somebody else's computer the person can't update, restart or pair it: only its owner can. */
function describeKeyRefusalForGuest(details: unknown): string | null {
  const machineId = details && typeof details === 'object' && 'machineId' in details ? details.machineId : null;
  const owner = typeof machineId === 'string'
    ? readOtherMachineOwner(resolveServerScopedMachine(storage.getState(), null, machineId)) : null;
  return owner === null ? null : t('deploymentRecovery.installationKeyUnboundGuest', { owner: owner || null });
}

function say(recovery: DeploymentFailureRecoveryPresentationV1, args: RecoveryArgs,
  context?: { machine?: string | null }): DeploymentFailureRecoveryPresentationV1 {
  if (args[0] === 'machine_offline' && recovery.nextAction.machineId) {
    return { ...recovery, remedy: t('machineDetailPage.offlineBannerTitle', { machine: recovery.nextAction.machineId }),
      nextAction: { ...recovery.nextAction, label: t('deploymentRecovery.action.machine_unavailable') } };
  }
  const { remedy, action } = readDeploymentFailureRecoverySentencesV1(...args);
  if (context && action?.id === 'deployment_image_rate_limited') {
    const cause = args[3];
    const registry = cause && 'nativeErrorReason' in cause && cause.nativeErrorReason === 'docker_hub'
      ? 'Docker Hub' : t('projects.deployments.settingsSections.registryGenericName');
    return { ...recovery, remedy: t('projects.deployments.settingsSections.registryRateLimited', {
      registry, machine: context.machine ?? t('machine.thisMachineInSentence'),
    }), nextAction: { ...recovery.nextAction, label: t('projects.deployments.settingsSections.registryTitle') } };
  }
  return { ...recovery,
    // Without an identity the text was written elsewhere (a provider, an older Machine): it is the detail, shown as it is.
    remedy: describeSavedContentAuthorshipRefusal(args[0], args[1]) ?? (remedy ? remedyText(remedy) : recovery.remedy),
    nextAction: action ? { ...recovery.nextAction, label: t(`deploymentRecovery.action.${action.id}`) } : recovery.nextAction };
}

function remedyText(sentence: DeploymentRecoverySentenceV1): string {
  if (!sentence.values) return t(`deploymentRecovery.remedy.${sentence.id}`);
  switch (sentence.id) {
    case 'docker_socket_access_denied_at': return t('deploymentRecovery.remedy.docker_socket_access_denied_at', sentence.values);
    case 'clone_provider_unsupported': return t('deploymentRecovery.remedy.clone_provider_unsupported', sentence.values);
    case 'source_file_missing': return t('deploymentRecovery.remedy.source_file_missing', sentence.values);
    case 'source_file_unreadable': return t('deploymentRecovery.remedy.source_file_unreadable', sentence.values);
    case 'image_not_found': return t('deploymentRecovery.remedy.image_not_found', sentence.values);
    case 'image_pull_denied': return t('deploymentRecovery.remedy.image_pull_denied', sentence.values);
    case 'image_network_unavailable': return t('deploymentRecovery.remedy.image_network_unavailable', sentence.values);
    case 'image_command_failed': return t('deploymentRecovery.remedy.image_command_failed', sentence.values);
    case 'service_exited': return t('deploymentRecovery.remedy.service_exited', sentence.values);
    case 'service_exited_variable_missing': return t('deploymentRecovery.remedy.service_exited_variable_missing', sentence.values);
    case 'backup_service_not_running': return t('deploymentRecovery.remedy.backup_service_not_running', sentence.values);
    case 'service_not_stopped_named': return t('deploymentRecovery.remedy.service_not_stopped_named', sentence.values);
    case 'folder_source_on_machine': return t('deploymentRecovery.remedy.folder_source_on_machine', sentence.values);
    case 'installation_key_unbound_on': return t('deploymentRecovery.remedy.installation_key_unbound_on', sentence.values);
    case 'secret_recipient_review_required_of': return t('deploymentRecovery.remedy.secret_recipient_review_required_of', sentence.values);
    case 'environment_repository_changed': return t('deploymentRecovery.remedy.environment_repository_changed', sentence.values);
    case 'domain_admin_access_on_machine': return t('deploymentRecovery.remedy.domain_admin_access_on_machine', sentence.values);
  }
}
