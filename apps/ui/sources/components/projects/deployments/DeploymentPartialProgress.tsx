import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { presentActionFailureOutcome, type ApprovalFailureDiagnostics } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { t } from '@/text';
import type { DeploymentFailureRecoveryDestinationV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import type { DeploymentPartialResult } from './deploymentActionOutcome';
import { deploymentStateLabel, readDeploymentRefusalRecovery } from './deploymentPresentation';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { buildProjectOpenRoute } from '../activation/projectOpenRoute.mjs';
import { useNavigateToProjectOpen } from '../activation/projectOpenPresentation';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';

/**
 * A producer's acknowledged effects beside the one failed step; no step is inferred or retried. What exists is named
 * by its name (never an id); a step the person canceled themselves is said quietly, not as a failure.
 */
export function DeploymentPartialProgress(props: Readonly<{
  progress: DeploymentPartialResult;
  failure: ApprovalFailureDiagnostics;
  testID: string;
  /** The saved Environment's name, as the person gave it. */
  environmentTitle?: string;
  machine?: string;
  onOpenRecovery?: (destination: DeploymentFailureRecoveryDestinationV1) => void;
}>) {
  const { progress, testID } = props;
  const navigateToProjectOpen = useNavigateToProjectOpen();
  const outcome = presentActionFailureOutcome(props.failure, 'deployment');
  const recovery = readDeploymentRefusalRecovery(props.failure.errorCode, props.failure.details, undefined, undefined,
    { failureCause: props.failure.failureCause, machine: props.machine });
  const registry = recovery?.nextAction.destination === 'registryCredentials' ? recovery : null;
  const openProject = recovery?.nextAction.openProject;
  // The person's own Cancel on the deploy's review: nothing failed, the Environment is saved and deploys when they say.
  if (progress.phase === 'deploy' && isActionApprovalDeclinedErrorCode(props.failure.errorCode)) {
    // The same unboxed stop line as every other stop (R5 E7), with a calm stop glyph: it is said, never boxed like a field.
    return <View testID={testID}>
      <SurfaceStateCard testID={`${testID}.canceled`} size="line" kind="empty" iconName="stop-circle"
        title={t('projects.deployments.deployCanceledTitle')}
        reason={t('projects.deployments.deployCanceledBody', { name: props.environmentTitle ?? t('projects.deployments.newEnvironment') })} />
    </View>;
  }
  // One hand-off anatomy for every stop (R3 D4): the shared state line says what stopped, what to do and what exists
  // (the Environment by its name), with its one next step and the technical cause behind Details. What else the
  // producer made (a branch, a pull request, saved variables) stays listed under it.
  const saved = progress.environmentId
    ? t('projects.deployments.deployEnvironmentSaved', { name: props.environmentTitle ?? t('projects.deployments.newEnvironment') }) : null;
  const remedy = registry?.remedy ?? outcome.reason ?? null;
  const made = [
    progress.deployment && 'deploymentId' in progress.deployment ? <Item key="deployment"
      title={deploymentStateLabel(progress.deployment.state)} showChevron={false} /> : null,
    progress.repositoryChange && 'worktree' in progress.repositoryChange && progress.repositoryChange.worktree ? <Item key="worktree"
      title={progress.repositoryChange.worktree.branchName} subtitle={progress.repositoryChange.worktree.path} mode="info" /> : null,
    progress.repositoryChange?.headCommit ? <Item key="commit" title={progress.repositoryChange.headCommit} mode="info" /> : null,
    progress.repositoryChange?.pullRequest ? <Item key="pull" title={progress.repositoryChange.pullRequest.url}
      onPress={() => { void requestOpenExternalUrl(progress.repositoryChange!.pullRequest!.url); }} /> : null,
    ...progress.savedSecrets.map(secret => <Item key={`${secret.phase}:${secret.name}`}
      title={secret.name} subtitle={t('projects.deployments.variablesTitle')} showChevron={false} />),
  ].filter(Boolean);
  const nextStep = recovery && openProject ? { label: recovery.nextAction.label, testID: `${testID}.failed.action`,
    onPress: () => navigateToProjectOpen(buildProjectOpenRoute(openProject, 'clone')) }
    : registry && props.onOpenRecovery ? { label: registry.nextAction.label, testID: `${testID}.recovery`,
      onPress: () => props.onOpenRecovery?.(registry.nextAction.destination) } : undefined;
  // One stop look (R5 E7): the shared state line stands unboxed, as name taken and Git access do; only what the producer
  // made is a sheet of rows under it.
  return <View testID={testID} style={styles.stop}>
    <SurfaceStateCard testID={`${testID}.failed`} size="line" kind="error"
      title={t(progress.phase === 'domains' ? 'projects.deployments.domainChangeFailedTitle'
        : progress.phase === 'deploy' ? 'projects.deployments.deployFailedTitle'
        : progress.phase === 'environment' ? 'projects.deployments.createFailedTitle'
        : 'projects.deployments.settingChangeFailedTitle')}
      reason={[remedy, saved].filter(Boolean).join(' ') || undefined}
      diagnosticCode={props.failure.errorCode ?? null}
      diagnosticDetail={outcome.technicalDetails.map(line => `${line.label}: ${line.value}`).join('\n') || null}
      {...(nextStep ? { action: nextStep } : {})} />
    {made.length > 0 ? <ItemGroup header="none">{made}</ItemGroup> : null}
  </View>;
}

const styles = StyleSheet.create((theme) => ({
  stop: { gap: theme.space.s12 },
}));
