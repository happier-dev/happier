import { DEPLOYMENT_PLATFORM_KEY_REFUSED } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import * as React from 'react';
import { isRecord } from '@happier-dev/protocol/common/records';

import { SurfaceStateCard, type SurfaceStateAction } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { requestOpenExternalUrl as openExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { type DeploymentFailureRecoveryDestinationV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { readDeploymentRefusalRecovery } from './deploymentPresentation';

import type { PlatformInspectOutcome } from './platformTargetLink';

/** The sheet presents the plugin's settled inspection; it never decides prerequisites. */
export function DeploymentPlatformInspectState({ platform, outcome, refusal, repositoryAccessGrantUrl, onOpenRecovery, saved, checkAgain }: Readonly<{
  /** The platform's name: Git access is granted to its own Git app, so the line names it (R3 D5). */
  platform: string;
  outcome: PlatformInspectOutcome | null;
  /** Create can need Git access before any provider resource exists. */
  refusal?: Readonly<{ code: string; details?: unknown }>;
  /** Optional grant link from draft Inspect when access cannot be observed yet. */
  repositoryAccessGrantUrl?: string;
  /** Opens a refusal's next step through the page's one recovery router. */
  onOpenRecovery?: (destination: DeploymentFailureRecoveryDestinationV1) => void;
  /** After Create saved the Environment: what exists, by its name ("Staging is saved."), said after the way on (R4 D4). */
  saved?: string | null;
  checkAgain?: SurfaceStateAction;
}>) {
  const inspectRefusal = outcome?.kind === 'refused' ? { code: outcome.code, details: outcome.failure?.details } : null;
  const keyRefusal = (refusal ?? inspectRefusal)?.code === DEPLOYMENT_PLATFORM_KEY_REFUSED;
  const gitRefusal = [inspectRefusal, refusal].find(failure => failure?.code === 'needsGitAccess');
  const grantDetails = gitRefusal?.details;
  const grantUrl = isRecord(grantDetails) && typeof grantDetails.grantUrl === 'string' ? grantDetails.grantUrl
    : outcome?.kind === 'needsGitAccess' ? outcome.grantUrl : repositoryAccessGrantUrl;
  const grantAction = grantUrl ? {
    label: t('projects.deployments.platformLink.grant'),
    onPress: () => { void openExternalUrl(grantUrl); },
  } : undefined;
  if (outcome?.kind === 'ready' && !keyRefusal) return (
    <SurfaceStateCard testID="project-deployments.platform.ready" size="line" kind="success"
      title={t('projects.deployments.platformLink.ready')} />
  );
  if (!keyRefusal && (outcome?.kind === 'needsGitAccess' || gitRefusal)) return (
    <SurfaceStateCard testID="project-deployments.platform.needsGitAccess" size="line" kind="warning"
      title={t('projects.deployments.platformLink.needsGit', { platform })}
      reason={[t('projects.deployments.platformLink.needsGitBody'), saved].filter(Boolean).join(' ')}
      secondaryAction={checkAgain}
      diagnosticCode={gitRefusal?.code} action={grantAction} />
  );
  if (repositoryAccessGrantUrl && !keyRefusal) return (
    <SurfaceStateCard testID="project-deployments.platform.repositoryAccessUnobservable" size="line" kind="warning"
      title={t('projects.deployments.platformLink.repositoryAccessUnobservable', { platform })}
      reason={t('projects.deployments.platformLink.repositoryAccessUnobservableBody', { platform })}
      action={grantAction} />
  );
  const refusedDetails = outcome?.kind === 'refused' ? outcome.failure?.details : undefined;
  if (outcome?.kind === 'refused' && isRecord(refusedDetails)
    && typeof refusedDetails.branch === 'string' && typeof refusedDetails.checkedBranch === 'string') return (
    <SurfaceStateCard testID="project-deployments.platform.refused" size="line" kind="error"
      title={t('projects.deployments.platformLink.refused')}
      reason={t('projects.deployments.platformLink.brokerPilot.branchDiffers', {
        branch: refusedDetails.branch, checkedBranch: refusedDetails.checkedBranch })}
      diagnosticCode={outcome.code} />
  );
  // A refusal the shared recovery owner knows says its remedy and offers its next step.
  const settledRefusal = keyRefusal ? refusal ?? inspectRefusal : inspectRefusal;
  const refusedOutcome = settledRefusal === inspectRefusal && outcome?.kind === 'refused' ? outcome : null;
  const recovery = settledRefusal && readDeploymentRefusalRecovery(settledRefusal.code, settledRefusal.details,
    refusedOutcome?.request, refusedOutcome?.failure?.failureCause?.errorCode, { failureCause: refusedOutcome?.failure?.failureCause });
  if (settledRefusal && recovery) return (
    <SurfaceStateCard testID="project-deployments.platform.refused" size="line"
      kind={refusedOutcome?.reason === 'repository' ? 'warning' : 'error'}
      title={refusedOutcome?.reason === 'repository'
        ? t('projects.deployments.platformLink.repositoryRequired')
        : t('projects.deployments.platformLink.refused')}
      reason={recovery.remedy}
      diagnosticCode={settledRefusal.code}
      {...(onOpenRecovery ? { action: { label: recovery.nextAction.label, testID: 'project-deployments.platform.refused.next',
        onPress: () => onOpenRecovery(recovery.nextAction.destination) } } : {})} />
  );
  if (outcome?.kind === 'refused') return (
    <SurfaceStateCard testID="project-deployments.platform.refused" size="line"
      kind={outcome.reason === 'repository' ? 'warning' : 'error'}
      title={outcome.reason === 'repository'
        ? t('projects.deployments.platformLink.repositoryRequired')
        : t('projects.deployments.platformLink.refused')}
      reason={outcome.reason === 'repository'
        ? t('projects.deployments.platformLink.repositoryRequiredBody')
        : outcome.reason === 'permission'
          ? t('projects.deployments.platformLink.managersOnly')
          : t('projects.deployments.platformLink.refusedRemedy')}
      diagnosticCode={outcome.code} />
  );
  if (refusal) return (
    <SurfaceStateCard testID="project-deployments.platform.refused" size="line" kind="error"
      title={t('projects.deployments.platformLink.refused')} diagnosticCode={refusal.code} />
  );
  return null;
}
