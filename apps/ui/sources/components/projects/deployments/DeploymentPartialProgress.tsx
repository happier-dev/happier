import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { DEPLOYMENT_TARGET_LINK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { readPlatformResourceName } from '@happier-dev/deployments';
import type { DeploymentStepV1 } from '@happier-dev/deployments/contracts/v1';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FactStrip, type FactStripFact } from '@/components/ui/lists/FactStrip';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { presentActionFailureOutcome, type ApprovalFailureDiagnostics } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { t } from '@/text';
import type { DeploymentFailureRecoveryDestinationV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import type { DeploymentPartialResult } from './deploymentActionOutcome';
import { deploymentStateLabel, readDeploymentRefusalRecovery } from './deploymentPresentation';
import { DeploymentStepStrip } from './DeploymentStepStrip';
import { DEPLOYMENT_LOG_ERROR_LINE } from './DeploymentStepLogs';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { GROUPED_SURFACE_RADIUS_PX, PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';

/**
 * A producer's acknowledged effects beside the one failed step; no step is inferred or retried. What exists is named
 * by its name (never an id); a step the person canceled themselves is said quietly, not as a failure.
 */
export function DeploymentPartialProgress(props: Readonly<{
  progress: DeploymentPartialResult;
  failure: ApprovalFailureDiagnostics;
  /** The host's own words for a cause it offers the way on from. */
  remedy?: string;
  testID: string;
  /** The saved Environment's name, as the person gave it. */
  environmentTitle?: string;
  /** The app's name for the f-e12 partial platform sheet title and lead ("Couldn't deploy storefront"). */
  appName?: string | null;
  /** Platform name (e.g. "Vercel") when the platform created the project before its first build failed (f-e12). */
  platformTitle?: string | null;
  /** Step strip for the partial platform sheet (f-e12). */
  steps?: readonly DeploymentStepV1[];
  /** Log lines shown in the partial sheet's inset log band (f-e12). */
  logLines?: readonly string[];
  /** Starting 1-based line number for the inset log band gutter (defaults to 1). */
  logLineStart?: number;
  /** Three facts for the partial platform sheet (Created on {platform} / Saved in Happier / Stays until) (f-e12). */
  partialFacts?: Readonly<{
    createdOnPlatform?: string;
    savedInHappier?: string;
    staysUntil?: string;
  }>;
  /** Optional footer actions for the partial platform sheet (f-e12). */
  onClose?: () => void;
  onOpenEnvironment?: () => void;
  /** Hosted inside ModalCardFrame: omit the duplicate inner title/lead header and footer. */
  framedInModal?: boolean;
  machine?: string;
  onOpenRecovery?: (destination: DeploymentFailureRecoveryDestinationV1) => void;
}>) {
  const { progress, testID } = props;
  const outcome = presentActionFailureOutcome(props.failure, 'deployment');
  const recovery = readDeploymentRefusalRecovery(props.failure.errorCode, props.failure.details, undefined, undefined,
    { failureCause: props.failure.failureCause, machine: props.machine });
  const registry = recovery?.nextAction.destination === 'registryCredentials' ? recovery : null;
  // The person's own Cancel on the deploy's review: nothing failed, the Environment is saved and deploys when they say.
  if (progress.phase === 'deploy' && isActionApprovalDeclinedErrorCode(props.failure.errorCode)) {
    // The same unboxed stop line as every other stop (R5 E7), with a calm stop glyph: it is said, never boxed like a field.
    const canceledBody = t('projects.deployments.deployCanceledBody', { name: props.environmentTitle ?? t('projects.deployments.newEnvironment') });
    return <View testID={testID}>
      <SurfaceStateCard testID={`${testID}.canceled`} size="line" kind="empty" iconName="stop-circle"
        {...(props.framedInModal ? { title: canceledBody } : { title: t('projects.deployments.deployCanceledTitle'), reason: canceledBody })} />
    </View>;
  }
  // Partial platform deploy sheet (f-e12): platform created the project, then its first build failed.
  if (props.platformTitle) {
    const appLabel = props.appName ?? props.environmentTitle ?? t('projects.deployments.newEnvironment');
    const lineStart = props.logLineStart ?? 1;
    const lastLineNumber = lineStart + Math.max(0, (props.logLines?.length ?? 1) - 1);
    const digits = String(lastLineNumber).length;
    const framed = props.framedInModal === true;
    const facts: FactStripFact[] = [
      {
        key: 'createdOnPlatform',
        testID: `${testID}.facts.createdOnPlatform`,
        label: t('projects.deployments.receipt.partialCreatedOn', { platform: props.platformTitle }),
        value: props.partialFacts?.createdOnPlatform ?? appLabel,
      },
      {
        key: 'savedInHappier',
        testID: `${testID}.facts.savedInHappier`,
        label: t('projects.deployments.receipt.partialSavedInHappier'),
        value: props.partialFacts?.savedInHappier ?? (props.environmentTitle ? `${appLabel} · ${props.environmentTitle}` : appLabel),
      },
      {
        key: 'staysUntil',
        testID: `${testID}.facts.staysUntil`,
        label: t('projects.deployments.receipt.partialStaysUntil'),
        value: props.partialFacts?.staysUntil ?? t('projects.deployments.receipt.partialStaysUntilValue'),
      },
    ];
    const logContent = props.logLines && props.logLines.length > 0 ? (
      <View style={framed ? styles.partialLogFramed : styles.partialLog} testID={`${testID}.log`}>
        {props.logLines.map((line, index) => {
          const lineNumber = lineStart + index;
          const isError = DEPLOYMENT_LOG_ERROR_LINE.test(line);
          return (
            <View key={`${lineNumber}`} style={styles.partialLogRow}>
              <Text variant="meta" style={[styles.partialLogGutter, { minWidth: digits * 8 }]}>
                {String(lineNumber)}
              </Text>
              <Text
                variant="meta"
                numberOfLines={1}
                ellipsizeMode="tail"
                style={[styles.partialLogLine, isError ? styles.partialLogError : null]}
                testID={isError ? `${testID}.log.error.${index + 1}` : undefined}
              >
                {line}
              </Text>
            </View>
          );
        })}
      </View>
    ) : null;
    return (
      <View testID={testID} style={styles.partialSheet}>
        {framed ? null : (
          <View style={styles.partialHead}>
            <Text variant="heading" style={styles.partialTitle} testID={`${testID}.title`}>
              {t('projects.deployments.receipt.couldntDeployApp', { app: appLabel })}
            </Text>
            <Text variant="meta" style={styles.partialLead} testID={`${testID}.lead`}>
              {t('projects.deployments.receipt.platformCreatedBuildFailed', { platform: props.platformTitle, app: appLabel })}
            </Text>
          </View>
        )}
        {framed ? (
          <View style={styles.partialCard}>
            {props.steps && props.steps.length > 0 ? (
              <View style={styles.partialCardSteps}>
                <DeploymentStepStrip variant="full" steps={props.steps} testID={`${testID}.steps`} />
              </View>
            ) : null}
            {logContent}
          </View>
        ) : (
          <>
            {props.steps && props.steps.length > 0 ? (
              <DeploymentStepStrip variant="full" steps={props.steps} testID={`${testID}.steps`} />
            ) : null}
            {logContent}
          </>
        )}
        <View style={framed ? styles.partialFactsFramed : styles.partialFacts} testID={`${testID}.facts`}>
          <FactStrip facts={facts} layout="columns" />
        </View>
        {framed ? null : (
          <View style={styles.partialFooter} testID={`${testID}.footer`}>
            <Text variant="meta" style={styles.partialFooterHint}>
              {t('projects.deployments.receipt.partialFixThenDeployAgain')}
            </Text>
            {props.onClose || props.onOpenEnvironment ? (
              <View style={styles.partialFooterActions}>
                {props.onClose ? (
                  <RoundButton
                    testID={`${testID}.close`}
                    size="small"
                    display="secondary"
                    title={t('common.close')}
                    onPress={props.onClose}
                  />
                ) : null}
                {props.onOpenEnvironment ? (
                  <RoundButton
                    testID={`${testID}.openEnvironment`}
                    size="small"
                    title={t('projects.deployments.openEnvironment')}
                    onPress={props.onOpenEnvironment}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        )}
      </View>
    );
  }
  // One hand-off anatomy for every stop (R3 D4): the shared state line says what stopped, what to do and what exists
  // (the Environment by its name), with its one next step and the technical cause behind Details. What else the
  // producer made (a branch, a pull request, saved variables) stays listed under it.
  const saved = progress.environmentId
    ? t('projects.deployments.deployEnvironmentSaved', { name: props.environmentTitle ?? t('projects.deployments.newEnvironment') }) : null;
  const adoption = progress.dataAdoption !== undefined;
  const link = progress.continuation?.actionId === DEPLOYMENT_TARGET_LINK_ACTION_ID_V1
    && progress.continuation.input.role === 'data' ? progress.continuation.input : undefined;
  const databaseName = readPlatformResourceName(link?.provider, link?.title);
  const providerConsole = link?.provider.data?.providerConsole;
  const adoptionProject = progress.dataAdoption?.receipt.projectName;
  const remedy = adoption ? [t('projects.deployments.managedData.adoptionBody'), progress.remedy].filter(Boolean).join(' ')
    : props.remedy ?? registry?.remedy ?? outcome.reason ?? null;
  const skippedRestores = progress.unattemptedRestores?.length
    ? t('projects.deployments.copy.restoreSkipped', { names: progress.unattemptedRestores.join(', ') }) : null;
  const made = [
    adoptionProject ? <Item key="adoption-project" title={adoptionProject} mode="info" /> : null,
    providerConsole ? <Item key="database-provider" testID={`${testID}.providerConsole`} title={providerConsole.label}
      onPress={() => { void requestOpenExternalUrl(providerConsole.url); }} /> : null,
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
  const nextStep = registry && props.onOpenRecovery ? { label: registry.nextAction.label, testID: `${testID}.recovery`,
      onPress: () => props.onOpenRecovery?.(registry.nextAction.destination) } : undefined;
  // One stop look (R5 E7): the shared state line stands unboxed, as name taken and Git access do; only what the producer
  // made is a sheet of rows under it.
  const stopped = databaseName ? t('projects.deployments.managedData.copyDatabaseUnconnected', { name: databaseName })
    : t(adoption ? 'projects.deployments.managedData.adoptionTitle' : progress.phase === 'domains' ? 'projects.deployments.domainChangeFailedTitle'
    : progress.phase === 'deploy' ? 'projects.deployments.deployFailedTitle'
    : progress.phase === 'environment' ? 'projects.deployments.createFailedTitle'
    : 'projects.deployments.settingChangeFailedTitle');
  const reason = [remedy, saved, skippedRestores].filter(Boolean).join(' ') || undefined;
  // The sheet's title already says the deploy failed: the line gives its reason only. Another failed step names itself.
  const told = props.framedInModal && progress.phase === 'deploy' && reason ? { title: reason } : { title: stopped, reason };
  return <View testID={testID} style={styles.stop}>
    {adoption ? <SurfaceStateCard size="line" kind="empty" {...told} /> : <SurfaceStateCard testID={`${testID}.failed`} size="line" kind="error" {...told}
      diagnosticCode={props.failure.errorCode ?? null}
      diagnosticDetail={outcome.technicalDetails.map(line => `${line.label}: ${line.value}`).join('\n') || null}
      {...(nextStep ? { action: nextStep } : {})} />}
    {made.length > 0 ? <ItemGroup header="none">{made}</ItemGroup> : null}
  </View>;
}

const styles = StyleSheet.create((theme) => ({
  stop: { gap: theme.space.s12 },
  partialSheet: { gap: theme.space.s16 },
  partialHead: { gap: theme.space.s4 },
  partialTitle: { color: theme.colors.text.primary },
  partialLead: { color: theme.colors.text.secondary },
  partialCard: {
    borderWidth: 1,
    borderColor: theme.colors.border.subtle,
    borderRadius: GROUPED_SURFACE_RADIUS_PX,
    overflow: 'hidden',
  },
  partialCardSteps: {
    padding: PAGE_LIST_METRICS.cardPaddingPx,
  },
  partialLog: {
    backgroundColor: theme.colors.surface.inset,
    borderRadius: theme.borderRadius.md,
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s10,
    gap: theme.space.s2,
  },
  partialLogFramed: {
    backgroundColor: theme.colors.surface.inset,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.subtle,
    paddingHorizontal: theme.space.s20,
    paddingVertical: theme.space.s10,
    gap: 0,
  },
  partialLogRow: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8 },
  partialLogGutter: {
    ...Typography.mono(),
    lineHeight: 18,
    color: theme.colors.text.tertiary,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  partialLogLine: { ...Typography.mono(), lineHeight: 18, color: theme.colors.text.primary, flex: 1, minWidth: 0 },
  partialLogError: { color: theme.colors.state.danger.textForeground },
  partialFacts: {
    paddingTop: theme.space.s12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.subtle,
  },
  partialFactsFramed: {
    minWidth: 0,
  },
  partialFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s12,
    paddingTop: theme.space.s12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.subtle,
    flexWrap: 'wrap',
  },
  partialFooterHint: { color: theme.colors.text.secondary, flex: 1, minWidth: 0 },
  partialFooterActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, flexShrink: 0 },
}));
