import { canOpenRecordedDeploymentBackupV1, type DeploymentEnvironmentDestinationV1 } from '@happier-dev/deployments';
import * as React from 'react';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type {
  DeploymentReadControllerV1,
  DeploymentReadDemandV1,
  DeploymentReceiptFactsV1,
} from '@happier-dev/deployments';
import { hasNativeDeploymentCommitStartedV1, isDeploymentRollbackSourceEligibleV1, type DeploymentMachineResultV1, type DeploymentReceiptHeaderV1 } from '@happier-dev/deployments/contracts/v1';
import { deploymentInProgressStates } from '@happier-dev/protocol/deployments/deploymentStateV1';
import { DeploymentReceiptAcceptedResultV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptResultV1';
import { DeploymentExecutionFailureDetailsV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import type { DeploymentTeardownContentV1 } from '@happier-dev/protocol/deployments/deploymentTeardownContentV1';
import { readProjectSourceRepositoryIdentityV1, type ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { GITHUB_ACTIONS_PAGE_ID_V1 } from '@happier-dev/triage-protocol/ci/v1';
import { randomUUID } from '@/platform/randomUUID';
import { ROLLBACK_RESPONSE_UNAVAILABLE } from '@/sync/ops/actions/actionResult';
import type { UiActionOperation } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { isDeploymentActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { useActionOperation } from '@/sync/domains/actionOperations/useActionOperations';

import { usePageBackControl } from '@/components/ui/layout/usePageBackControl';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildPluginProjectPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { NavigationBackChromeProvider } from '@/components/ui/layout/NavigationBackChrome';
import {
  PageHeader,
  PageHeaderPlaceholder,
  type PageHeaderMetaFact,
} from '@/components/ui/layout/PageHeader';
import { PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { DeploymentNoticeRecoveryChoices } from '@/components/inbox/cards/AccountNoticeRecoveryChoices';
import { InvestigationOutcomeBanner } from '@/components/inbox/detail/InvestigationOutcomeBanner';
import { InvestigationAgentActionButtons } from '@/components/inbox/detail/InvestigationAgentActionButtons';
import { isDeploymentHomeSignInRefusedV1, type DeploymentFailureRecoveryDestinationV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { useInvestigateFailure } from '@/hooks/inbox/useInvestigateFailure';
import { useAccountNoticeInvestigation } from '@/hooks/inbox/AccountNoticeInvestigationProvider';
import { useInvestigationSessionResult } from '@/hooks/inbox/useInvestigationSessionResult';
import { OperationsOutcomeGroup } from '@/components/workflows/run/OperationsOutcomeGroup';
import { Item } from '@/components/ui/lists/Item';
import { WorkStatusGlyph } from '@/components/work/status/WorkStatusGlyph';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Typography } from '@/constants/Typography';
import { ItemList } from '@/components/ui/lists/ItemList';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { joinList } from '@/utils/text/joinList';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { KeyboardStickyFooter } from '@/components/ui/keyboardAvoidance/KeyboardStickyFooter';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { resolvePublicShareApplicationUrl } from '@/components/sessions/sharing/publicShareApplicationUrl';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { Modal } from '@/modal';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { FactStrip, type FactStripFact } from '@/components/ui/lists/FactStrip';
import { useMachineDisplayNamesById, useServerScopedMachine } from '@/sync/store/hooks';
import { t } from '@/text';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { selectSourceCheckoutWorkspaceRefs } from '@/sync/domains/workspaces/workspaceRefs';
import { DeploymentVersionComparison } from './DeploymentVersionComparison';
import { useOwnSourceCheckout } from './DeploymentSourceCheckoutRow';
import { DeploymentPendingRequest } from './DeploymentPendingRequest';
import { DeploymentVolumeRemovalFact } from './DeploymentVolumeRemovalFact';

import {
  readDeploymentPromotionTarget,
  deploymentDeployAvailability,
  readHostedDeploymentTarget,
  readHostedDeploymentSource,
  deploymentFailureTitle,
  deploymentHealthFact,
  deploymentEnvironmentHealthKind,
  deploymentMachineHealthLabel,
  deploymentOperationLabel,
  deploymentRevisionLabel,
  deploymentSettledReceiptState,
  deploymentStateLabel,
  deploymentStateNotice,
  deploymentWorkStatus,
  deploymentActorIsViewer,
  deploymentActorLabel,
  keptForRollbackValue,
  readDeploymentRefusalRecovery,
  deploymentReceiptAtMs,
  deploymentReceiptPageTitle,
  deploymentEnvironmentSubject,
  deploymentServerJoinKeepsRunning,
  deploymentServerJoinTitle,
  deploymentServerRemovalTitle,
  formatDeploymentClockTime,
  readDeploymentMachineOfflineSinceMs,
  readDeploymentMachineOnline,
  deploymentRemovalVolumes,
  deploymentRemovalSteps,
} from './deploymentPresentation';
import { useRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { useDeploymentActorPresentations } from './useDeploymentActorPresentations';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { describeReceipt, DeployOutcomeBanner, type DeploymentReviewHandle } from './DeploymentEnvironmentDetail';
import { hasDeploymentPressAttention, useDeploymentPress, type DeploymentRecoveryTarget } from './deploymentActionOutcome';
import { describeDeploymentCleanupWarnings } from './deploymentCleanupWarnings';
import { DeploymentMissingVolumesNotice } from './DeploymentMissingVolumesNotice';
import { useDeploymentCancellation } from './useDeploymentCancellation';
import type { createDeploymentActions } from './deploymentActions';
import { useDeploymentEnvironmentDomains, useDeploymentEnvironmentRecord, useDeploymentHistory, useDeploymentReceipt } from './useDeploymentReads';
import { DeploymentStepLogs } from './DeploymentStepLogs';
import { DeploymentLiveAddressActions } from './deploymentLiveAddress';
import { deploymentAddressExpected, deploymentLiveAddressDemand, formatDeploymentLiveAddress, resolveDeploymentLiveAddress, type DeploymentLiveAddress } from './deploymentLiveAddressFacts';
import { DomainStateLine } from './DeploymentDomainRow';
import { DeploymentUploadProvenance } from './DeploymentUploadProvenance';
import { showDeploymentPromotionSheet, type DeploymentPromotionDestination } from './DeploymentPromotionSheet';
import { useDeploymentPlatformTargets, useDeploymentPlatformTargetTitles } from './DeploymentPlatformTargetSheet';
import { readDeploymentRailpackRecovery } from './deploymentRailpackRecovery';
import { useDeploymentNoticeHeaders } from '@/hooks/inbox/useDeploymentNoticeHeaders';
import type { DeploymentReadLogs } from './useDeploymentStepLog';

/**
 * One immutable receipt (lab d3 `failed|success|unknown|live`): what happened to which version, the outcome it
 * left (the live address and its health, or what failed, what it left serving and the log's last lines), the
 * few facts that say how it is now, then the steps on each Machine in order. Everything historical comes from
 * the receipt's own facts; current health is the Environment's, joined beside it. An uncertain outcome says so
 * once and never offers a blind retry.
 */
/** The receipt draws the person's Investigate plus its own records; an unresolved placement opens the composer. */
const RECEIPT_AGENT_ACTIONS = { agentActions: 'withDefault' } as const;
const ATTEMPTS_ONLY = { attemptsOnly: true } as const;

export const DeploymentReceiptDetail = React.memo(
  function DeploymentReceiptDetail(
    props: Readonly<{
      controller: DeploymentReadControllerV1;
      environmentId: string;
      deploymentId: string;
      workspaceRef?: WorkspaceRefV1 | null;
      projectSource?: ProjectSourceV1 | null;
      environmentName: string | null;
      /** The Project's name, so a removal reads by what it removed ("Team Wiki Production removed"). */
      projectName?: string | null;
      demand: DeploymentReadDemandV1;
      accountId: string;
      /** The viewer's Account lifetime: who acted is named through the shared actor display owner under it. */
      lifetime?: ServerAccountScopeLifetime | null;
      onBack: () => void;
      /** Leaves the receipt for one of its Environment's pages (a recovery's next action: Variables, History, Logs). */
      onOpenEnvironmentTab?: (next: DeploymentEnvironmentDestinationV1) => void;
      /** The Action owner's rollback; absent while the Source's Account is not current. */
      rollback: ReturnType<typeof createDeploymentActions>['rollback'] | null;
      /** The Action owner's cancel, offered only while the receipt read says this receipt is cancellable. */
      cancel: ReturnType<typeof createDeploymentActions>['cancel'] | null;
      /** The Action owner's one read of the platform, for a platform deploy whose outcome is unknown. */
      observeReceipt?: ReturnType<typeof createDeploymentActions>['observeReceipt'] | null;
      /** The Action owner's Deploy, for "Deploy again" of a failed receipt's own commit. */
      deploy: ReturnType<typeof createDeploymentActions>['deploy'] | null;
      /** Resumes this teardown receipt through the same Action owner. */
      teardown?: ReturnType<typeof createDeploymentActions>['teardown'] | null;
      promote?: ReturnType<typeof createDeploymentActions>['promote'] | null;
      onOpenPromotionReceipt?: (environmentId: string, deploymentId: string) => void;
      onCreateProduction?: (onCreated: (environmentId: string) => void) => void;
      phone: boolean;
      /** This receipt's in-app path, for Copy link; null where it has no stable address. */
      linkPath: string | null;
      review: DeploymentReviewHandle;
      onOpenReceipt: (deploymentId: string) => void;
      serverId: string;
      /** The Action owner's per-step stage-log read; absent while the Source's Account is not current. */
      readLogs: DeploymentReadLogs | null;
      /** Opens the Environment where a failure's canonical next action points (RECOVERY-COPY); absent, it is not offered. */
      onOpenRecoveryDestination?: (destination: DeploymentFailureRecoveryDestinationV1, at?: DeploymentRecoveryTarget) => void;
    }>,
  ) {
    const [latestPress, setLatestPress] = React.useState<'rollback' | 'deploy' | 'cancel' | null>(null);
    // The version a press is rolling back to, said while it runs (R17-D7) instead of a bare spinner.
    const rollbackPress = useDeploymentPress(props.review, props.onOpenReceipt);
    const againPress = useDeploymentPress(props.review, props.onOpenReceipt);
    const checkPress = useDeploymentPress(props.review, props.onOpenReceipt);
    // The deploy Action answers only when the deploy ends; its receipt is in the history, by request key, once it starts.
    const [startedAgain, setStartedAgain] = React.useState<Readonly<{ requestKey: string; answer: AbortController }> | null>(null);
    const attempts = useDeploymentHistory(startedAgain ? props.controller : null, props.environmentId, props.demand, ATTEMPTS_ONLY);
    const startedAgainId = startedAgain
      ? attempts.result.items.find(attempt => attempt.requestKey === startedAgain.requestKey)?.id ?? null : null;
    const openStartedAgain = useEventCallback(props.onOpenReceipt);
    React.useEffect(() => {
      if (!startedAgain || !startedAgainId) return;
      // That receipt tells the rest, so the late answer navigates nowhere.
      startedAgain.answer.abort();
      setStartedAgain(null);
      openStartedAgain(startedAgainId);
    }, [openStartedAgain, startedAgain, startedAgainId]);
    const receipt = useDeploymentReceipt(
      props.controller,
      props.environmentId,
      props.deploymentId,
      props.demand,
    );
    const environmentValue = receipt.environmentSnapshot.value;
    const activeId = environmentValue?.runtimeTargetLink?.activeDeploymentId ?? null;
    const value = receipt.snapshot.value;
    const age = useRelativeTime(value ? deploymentReceiptAtMs(value.deployment) : 0);
    const opened = value?.content ? value : null;
    const promotionSource = useDeploymentEnvironmentRecord(
      props.controller, opened?.promotionSourceEnvironmentId ?? null, props.demand,
    ).snapshot.value;
    const runtime = environmentValue?.runtimeTargetLink;
    const platformRef = runtime?.source.kind === 'plugin' && opened?.deployment.targetLinkId === runtime.id
      ? runtime.source.contribution : null;
    const running = value?.deployment.state === 'running' || value?.deployment.state === 'queued';
    const platforms = useDeploymentPlatformTargets(platformRef && (running || props.promote || props.rollback)
      && props.demand.mounted && props.demand.visible ? props.lifetime ?? null : null);
    // The platform's own name, for what the receipt says built it and what a failure left on it (R9 D1, D2).
    const platformTitleOf = useDeploymentPlatformTargetTitles(props.lifetime ?? null,
      platformRef !== null && props.demand.mounted && props.demand.visible);
    const platformTitle = platformRef ? platformTitleOf({ contribution: platformRef }) : null;
    const platformTarget = platforms.state.status === 'ready' && platformRef
      ? platforms.state.targets.find(target => target.pluginId === platformRef.pluginId
        && target.targetId === platformRef.localId && target.targetKind === runtime?.targetKind)
      : undefined;
    const serving = value !== null && activeId === value.deployment.id
      && environmentValue?.runtimeTargetLink?.id === value.deployment.targetLinkId;
    // Native addresses belong to current Domains; a historical receipt never borrows them.
    // The live-address owner decides which serving receipts read current Domains, as it does for the Overview.
    const nativeAddressDemand = deploymentLiveAddressDemand(opened, serving);
    const domains = useDeploymentEnvironmentDomains(nativeAddressDemand ? props.controller : null,
      nativeAddressDemand ? props.environmentId : null, props.demand);
    const { press: cancelPress, canCancel, cancelRequested, awaitingCancelConfirmation, pressCancel } = useDeploymentCancellation({
      receipt: value, environment: environmentValue, cancel: props.cancel, review: props.review, onOpenReceipt: props.onOpenReceipt,
      onRequest: () => setLatestPress('cancel'),
    });
    // The line the failed step's log opens on, which the failure banner leads with (R10 D8); the log reads it once.
    const [logCause, setLogCause] = React.useState<string | null | undefined>(undefined);
    const pressed = latestPress === 'rollback' ? rollbackPress : latestPress === 'deploy' ? againPress : cancelPress;
    const pressAttention = latestPress !== null && hasDeploymentPressAttention(pressed.banner, latestPress);
    // Who acted is the receipt's captured actor through the one actor display owner; the requester is audit only.
    const receiptActors = React.useMemo(() => [opened?.facts.actor ?? null], [opened?.facts.actor]);
    const [actorPresentation] = useDeploymentActorPresentations({ actors: receiptActors,
      scope: props.lifetime?.scope ?? NO_ACTOR_SCOPE, accountLifetime: props.lifetime ?? null, active: props.lifetime != null });
    const operationAddress = opened && props.demand.visible && props.demand.focused
      ? { serverId: props.serverId, operationId: opened.deployment.actionOperationId } : null;
    const operationSummary = useActionOperation(operationAddress);
    const summary = operationSummary?.snapshot;
    const scopeMatches = summary && summary.scope.accountId === props.accountId
      && summary.scope.machineId === opened?.deployment.acceptedExecution?.controller.machineId;
    // Read the owner's full settlement only for this visible Receipt. The
    // Account list deliberately omits terminal payloads.
    const operation = useActionOperation(operationAddress, scopeMatches && summary
      && (summary.state === 'succeeded' || summary.state === 'failed')
      && isDeploymentActionIdV1(summary.actionId) && summary.scope.machineId && props.lifetime
      ? { machineId: summary.scope.machineId, actionId: summary.actionId, lifetime: props.lifetime }
      : undefined);
    const operationSettlement = React.useMemo(() => {
      if (!operation || !scopeMatches || !opened || !isDeploymentActionIdV1(operation.snapshot.actionId)) return null;
      const result = readActionOperationTerminalResultV1(operation.snapshot);
      if (!result) return null;
      const settlement = result.ok ? DeploymentReceiptAcceptedResultV1Schema.safeParse(result.result).data
        : DeploymentExecutionFailureDetailsV1Schema.safeParse(result.details).data;
      return settlement && 'deploymentId' in settlement && settlement.deploymentId === opened.deployment.id
        && settlement.environmentId === props.environmentId ? settlement : null;
    }, [opened, operation, props.environmentId, scopeMatches]);
    const warnings = operationSettlement?.nativeCleanupWarnings;
    const rollbackFailureCode = operationSettlement && 'rollbackFailureCode' in operationSettlement
      ? operationSettlement.rollbackFailureCode : undefined;
    const nativeCleanupWarnings = React.useMemo(
      () => [...(opened?.facts.failure?.nativeCleanupWarnings ?? []), ...(warnings ?? [])],
      [opened?.facts.failure?.nativeCleanupWarnings, warnings],
    );
    const controllerMachineId = platformRef ? environmentValue?.environment.controllerMachineId ?? null : null;
    const machineIds = React.useMemo(
      () => [...new Set([...(opened?.content.machines ?? []), ...(opened?.content.buildMachineId ? [opened.content.buildMachineId] : []),
        ...nativeCleanupWarnings.map(warning => warning.machineId), ...Object.keys(opened?.facts.servingMembers ?? {}),
        ...(controllerMachineId ? [controllerMachineId] : [])])],
      [controllerMachineId, opened?.content.machines, opened?.content.buildMachineId, nativeCleanupWarnings, opened?.facts.servingMembers],
    );
    const machineNames = useMachineDisplayNamesById(machineIds, { serverId: props.serverId });
    const { theme } = useUnistyles();
    const onBack = props.onBack;
    const backControl = usePageBackControl('project-deployments.receipt.back', onBack);
    const router = useRouter();
    // Promote reopens on the destination chosen last, after the person adds what it lacks.
    const promotionDestination = React.useRef<DeploymentPromotionDestination | null>(null);
    // A failed receipt is evidence: Investigate hands this exact receipt to configured Triage (D5),
    // through the Account's one investigation owner, never a page-local investigator.
    const failed = opened?.deployment.state === 'failed';
    // Start reading the receipt's notice headers as soon as a failed receipt settles so it overlaps
    // pending environment and history reads instead of waiting for recoveryLeads.
    const noticeHeaders = useDeploymentNoticeHeaders(
      props.controller?.scope ?? null,
      props.environmentId,
      value?.deployment.state === 'failed' && props.demand.mounted && props.demand.visible,
      props.deploymentId,
    );
    const investigateSubject = React.useMemo(() => failed ? { kind: 'deploymentReceipt' as const,
      serverId: props.serverId, environmentId: props.environmentId, deploymentId: props.deploymentId } : null,
    [failed, props.serverId, props.environmentId, props.deploymentId]);
    // The person's Investigate and this receipt's own records; an unresolved placement opens the composer.
    // The receipt's controller is evidence, not the viewer's execution placement.
    // The Account investigation owner uses the viewer's configured context.
    const investigationOptions = RECEIPT_AGENT_ACTIONS;
    const investigation = useInvestigateFailure(investigateSubject, investigationOptions);
    const investigationOwner = useAccountNoticeInvestigation();
    const showInvestigationOutcome = investigation.showOutcome;
    const persistedInvestigation = useInvestigationSessionResult(investigationOwner, investigateSubject, investigation.outcome);
    const outcomeInput = React.useMemo(() => persistedInvestigation && investigateSubject ? {
      subject: investigateSubject,
      finding: { kind: 'investigate' as const, ...persistedInvestigation },
      produced: persistedInvestigation.produced,
      subjectReceipt: value?.deployment ?? null,
      healthServerId: props.serverId,
      health: receipt.environmentSnapshot.value,
    } : null, [persistedInvestigation, investigateSubject, value?.deployment, props.serverId, receipt.environmentSnapshot.value]);
    // An in-progress or outcome-unknown deploy on one offline Machine shows the in-sheet offline state line (f-e6).
    const singleMachineId = (running || opened?.deployment.state === 'outcome_unknown') && opened?.content.machines.length === 1
      ? opened.content.machines[0]! : null;
    const singleMachineOnline = useServerScopedMachine(props.serverId, singleMachineId, readDeploymentMachineOnline);
    const singleMachineOfflineSinceMs = useServerScopedMachine(props.serverId, singleMachineId, readDeploymentMachineOfflineSinceMs);
    const { onOpenReceipt, onOpenPromotionReceipt } = props;
    // A remediation can land on another Environment of this Project; both open through this page's own receipt navigation.
    const openOutcomeReceipt = React.useMemo(() => ({ serverId: props.serverId,
      open: (environmentId: string, deploymentId: string) => {
        if (environmentId === props.environmentId) onOpenReceipt(deploymentId);
        else onOpenPromotionReceipt?.(environmentId, deploymentId);
      } }), [props.serverId, props.environmentId, onOpenReceipt, onOpenPromotionReceipt]);

    if (!value) {
      return (
        <ItemList testID="project-deployments.receipt.state">
          {receipt.snapshot.status === 'unavailable' ? (
            <SurfaceStateCard
              kind="error"
              title={t('projects.deployments.environmentErrorTitle')}
              diagnosticCode={receipt.snapshot.failure?.code ?? null}
              action={{
                label: t('common.retry'),
                onPress: () => {
                  void receipt.refresh();
                },
              }}
            />
          ) : (
            // A receipt still reading holds its own header's place (R18-D7), so opening the one a rollback starts
            // never passes through another page's words.
            <PageHeaderPlaceholder testID="project-deployments.receipt.state.header" alwaysShowTitle />
          )}
        </ItemList>
      );
    }
    // The running receipt's one action (lab d3 `live`): Cancel in the header, or spanning a phone's pinned bar.
    // Cancel leads only while the work runs; an unconfirmed receipt the server still lets you cancel keeps it in ⋯.
    const { phone } = props;
    const cancelLeads = canCancel && deploymentInProgressStates().includes(value.deployment.state);
    const cancelButton = cancelLeads || (!opened && canCancel) ? (
      <RoundButton
        testID="project-deployments.receipt.cancel"
        size="normal"
        display="secondary"
        style={phone ? styles.phoneAction : undefined}
        title={t('common.cancel')}
        leading={<Icon name="stop-circle" size={14} color={theme.colors.text.secondary} />}
        loading={cancelPress.running || cancelRequested}
        disabled={cancelPress.running || cancelRequested || cancelPress.reviewPending}
        onPress={pressCancel}
      />
    ) : null;
    const cancelNotice = cancelRequested && value.deployment.settledAtMs === undefined ? (
      <AttentionBanner
        testID="project-deployments.receipt.cancelRequested"
        tone="neutral"
        title={t('projects.deployments.receipt.cancelRequested')}
        description={awaitingCancelConfirmation ? t('projects.deployments.receipt.cancelAwaitingComputer') : undefined}
      />
    ) : null;
    if (!opened) {
      const { deployment } = value;
      const actor = deployment.requestedByAccountId === null ? t('projects.deployments.receipt.removedPerson') : null;
      return (
        <NavigationBackChromeProvider control={backControl}>
          <View style={styles.page}>
            <ItemList testID="project-deployments.receipt">
              <PageHeader
                testID="project-deployments.receipt.header"
                title={deploymentOperationLabel(deployment.operation)}
                alwaysShowTitle
                description={t('projects.deployments.receipt.detailsRemoved')}
                meta={[
                  { key: 'outcome', text: deploymentStateLabel(deployment.state) },
                  { key: 'when', text: describeReceipt(deployment, actor, age) },
                ]}
                actions={phone ? undefined : cancelButton}
                actionsPlacement="page"
              />
              {cancelNotice}
              {pressAttention && !phone ? (
                <DeployOutcomeBanner controller={cancelPress.banner} machine={null} copy="cancel" />
              ) : null}
            </ItemList>
            {phone && (cancelButton || pressAttention) ? (
              <KeyboardStickyFooter>
                <PagePinnedBar testID="project-deployments.receipt.bar" style={styles.bar}>
                  {pressAttention ? <DeployOutcomeBanner controller={cancelPress.banner} machine={null} copy="cancel" placement="inline" /> : null}
                  {cancelButton}
                </PagePinnedBar>
              </KeyboardStickyFooter>
            ) : null}
          </View>
        </NavigationBackChromeProvider>
      );
    }
    const { deployment, content, facts } = opened;
    const sourceLabel = facts.source ? deploymentRevisionLabel(facts.source) : null;
    // Where it ran is the facts owner's answer (placement), never re-read from the content here.
    const platform = facts.placement === 'platform';
    const folderSource = content.sourceIntent?.kind === 'folder';
    // The canonical remedy and next action for the recorded cause (RECOVERY-COPY); no page-local copy.
    const railpackRecovery = deployment.state === 'failed'
      ? readDeploymentRailpackRecovery(facts.failure?.code) : null;
    const recordedRecovery = deployment.state === 'failed' && facts.failure && !railpackRecovery
      ? readDeploymentRefusalRecovery(facts.failure.code, facts.failure,
        folderSource && (deployment.operation === 'rollback' || deployment.operation === 'promote') ? { retainedFolder: true } : undefined, undefined,
        { machine: machineNames[content.buildMachineId ?? content.machines[0] ?? ''] ?? undefined }) : null;
    const recovery = platform && facts.logs.length === 0 && recordedRecovery?.nextAction.destination === 'logs'
      ? null : recordedRecovery;
    const failureCause = facts.failure?.failureCause;
    const failureCode = failureCause?.errorCode ?? facts.failure?.code;
    const failureDetails = [failureCode, rollbackFailureCode].filter(code => code !== undefined);
    const homeStorageUnavailable = deployment.state === 'failed'
      && failureCause?.errorCode === 'database_connection_unavailable' && failureCause.httpStatus === 503;
    const nativeComposeCause = deployment.state === 'failed'
      && facts.failure?.nativeCompose
      && (facts.failure.code === 'native_build_failed' || Boolean(facts.failure.nativeCompose.stderrTail))
      ? readNativeComposeFailureCauseLine(facts.failure.nativeCompose, facts.failure.code)
      : null;
    const recordedCause = deployment.state !== 'failed' ? null
      : homeStorageUnavailable ? t('projects.deployments.receipt.homeStorageUnavailable')
      : railpackRecovery?.text
      ?? nativeComposeCause
      ?? (recovery && (('remedyIsCause' in recovery && recovery.remedyIsCause)
        || facts.failure?.nativeActivation || recovery.nextAction.destination === 'registryCredentials') ? recovery.remedy
      // A server that couldn't be added keeps its bare code under Details.
      : facts.failure ? resolveActionExecutionErrorMessage(facts.failure, recovery || facts.serverJoin ? '' : (failureCode ?? ''))
      : t('workflows.recovery.causeNotRecorded'));
    // One Machine reads as one list of steps; several Machines each get their own section, in rollout order.
    const perMachine = content.machineResults.length > 1;
    const readLogs = props.readLogs;
    // Wait for the failed step's log before showing a cause or remedy that it could replace.
    const causeInLog = deployment.state === 'failed' && recovery?.nextAction.destination === 'logs' && !nativeComposeCause
      && readLogs !== null && facts.steps.some(step =>
        (!perMachine || step.machineId === undefined) && step.state === 'failed' && (step.stageLogs?.length ?? 0) > 0);
    const causeFromLog = causeInLog ? logCause : null;
    const { deploy, teardown, promote, environmentId } = props;
    const mayDeploy = environmentValue?.environment.capabilities.deploy === true;
    const providerEnvironment = content.platform?.providerEnvironment.selection.kind;
    // A platform that names no kind (Railway) has no preview or custom environment to tell apart.
    const rollback = mayDeploy && (!platform || (platformTarget?.rollback
      && (providerEnvironment === undefined || providerEnvironment === 'production' || providerEnvironment === 'script'))) ? props.rollback : null;
    const openedReceipt = {
      ...value,
      deployment: { ...deployment, contentArtifactId: deployment.contentArtifactId ?? '' },
      content,
    };
    const promotionTarget = readDeploymentPromotionTarget(openedReceipt, environmentValue, platformTarget?.promote);
    // Source eligibility is shared with admission; the serving release needs no rollback.
    const retainedTarget = facts.retainedRollbackTarget;
    const { review } = props;
    const requestingRollback = rollbackPress.running;
    const reviewPending = rollbackPress.reviewPending;
    const recoveringRollback = rollbackPress.outcome?.kind === 'refused'
      && rollbackPress.outcome.code === ROLLBACK_RESPONSE_UNAVAILABLE;
    const rollbackPressKey = (deploymentId: string, restoreBackupId?: string) => JSON.stringify([deploymentId, restoreBackupId]);
    const rollbackDisabled = (deploymentId: string) => requestingRollback || reviewPending
      || (recoveringRollback && !rollbackPress.isLastPress(rollbackPressKey(deploymentId)));
    // The Action owner asks once before every rollback; none here.
    const hosted = readHostedDeploymentTarget(environmentValue);
    const rollBack = (deploymentId: string, restoreBackupId?: string) => {
      if (!rollback) return;
      const controlKey = rollbackPressKey(deploymentId, restoreBackupId);
      if (recoveringRollback) {
        if (rollbackPress.isLastPress(controlKey)) void rollbackPress.banner.retry();
        return;
      }
      setLatestPress('rollback');
      const operation: UiActionOperation = { actionRequestId: randomUUID(), rollbackResponseRecovery: {} };
      const reviewed = readHostedDeploymentTarget(environmentValue, undefined, { operation: 'vercel.rollback', priorDeploymentId: deploymentId }, {
        priorDeployment: deploymentId === retainedTarget?.deploymentId ? retainedTarget.hostedPrior : undefined,
      });
      void rollbackPress.press(() => rollback({ environmentId, deploymentId,
        ...(reviewed ?? (restoreBackupId === undefined ? {} : { restoreBackupId })) }, operation), { controlKey, ...(folderSource ? { request: { retainedFolder: true } } : {}) });
    };
    const failedNativePromotion = deployment.operation === 'promote' && deployment.state === 'failed' && !platform;
    const removedPromotionSource = failedNativePromotion && promotionSource?.environment.deletedAtMs != null;
    const removedSourceName = removedPromotionSource ? promotionSource.content?.name : undefined;
    // Promotion reopens the pinned version under its own source Environment. Ordinary Deploy admits the destination's definition.
    const retryPromotion = failedNativePromotion && promote && opened.promotionSourceEnvironmentId && deployment.promotedFromDeploymentId
      ? { promote, sourceEnvironmentId: opened.promotionSourceEnvironmentId, sourceDeploymentId: deployment.promotedFromDeploymentId }
      : null;
    const availability = environmentValue ? deploymentDeployAvailability(environmentValue) : null;
    const hostedSource = hosted ? readHostedDeploymentSource(content.sourceIntent) : null;
    const againSha = content.sourceIntent?.kind === 'repository' ? content.sourceIntent.sha : null;
    const againSourceIntent = content.sourceIntent && content.sourceIntent.kind !== 'repository'
      && content.sourceIntent.kind !== 'repositoryRef'
      ? content.sourceIntent : null;
    const releasePruned = facts.releasePruned === true;
    const prunedStoredDefinitionChanged = releasePruned && againSourceIntent?.kind === 'stored'
      && !!environmentValue?.content && !sameStrictJsonValue(againSourceIntent, environmentValue.content.definition);
    // After a failure, changed files or a changed Compose file are the repair to deploy; the failed copy would only conflict.
    const againSavedDefinition = deployment.state === 'failed' && againSourceIntent !== null
      && (againSourceIntent.kind === 'folder' || !sameStrictJsonValue(againSourceIntent, environmentValue?.content?.definition));
    const retryTeardown = deployment.operation === 'teardown'
      && (deployment.state === 'failed' || deployment.state === 'outcome_unknown')
      && teardown != null && content.teardown !== undefined;
    const { serverJoin, serverRemovalMachineIds } = facts;
    const join = serverJoin?.outcome === 'failed' ? serverJoin : undefined;
    // Adding it again is the same exact release, while the server still waits to join the one that serves.
    const joinLink = join?.sameRelease ? environmentValue?.runtimeTargetLink : undefined;
    const joinStillWaits = joinLink?.activeDeploymentId != null && joinLink.activeDeploymentId === facts.rollbackTarget?.deploymentId
      && joinLink.members.some(member => member.state === 'joining' && content.machines.includes(member.machineId));
    const againTarget = deployment.operation !== 'teardown' && (!join?.sameRelease || joinStillWaits) && !removedPromotionSource
      && (deployment.state === 'failed' || releasePruned)
      && (retryPromotion || (deploy && (hosted ? hostedSource !== null : againSha !== null || againSourceIntent !== null)))
      && availability?.kind === 'ready' ? availability.targetLinkId : null;
    const pressAgain = () => {
      if (retryTeardown && teardown && content.teardown) {
        const reason = content.teardown.reason;
        setLatestPress('deploy');
        void againPress.press(() => teardown({ environmentId, targetLinkId: deployment.targetLinkId,
          requestKey: deployment.requestKey, reason }, { confirmed: true }));
        return;
      }
      if (!againTarget) return;
      setLatestPress('deploy');
      const requestKey = randomUUID();
      const answer = new AbortController();
      if (!againPress.running) setStartedAgain({ requestKey, answer });
      const options = { signal: answer.signal };
      if (retryPromotion) {
        const { promote, sourceEnvironmentId, sourceDeploymentId } = retryPromotion;
        void againPress.press(() => promote({ environmentId, sourceEnvironmentId, sourceDeploymentId,
          artifact: 'image', requestKey }, options), options);
      } else if (deploy && hosted && hostedSource) {
        const reviewed = readHostedDeploymentTarget(environmentValue, againTarget, { operation: 'vercel.deploy', ...hostedSource }, { source: props.projectSource });
        void againPress.press(() => deploy({ environmentId, ...(reviewed ?? hosted), ...hostedSource, requestKey }), options);
      } else if (deploy && !hosted) {
        const placement = { environmentId, targetLinkId: againTarget, requestKey };
        const { sourceIntent } = content;
        // Only a platform builds a branch reference; a server joins an own-server release.
        if (join?.sameRelease && sourceIntent && sourceIntent.kind !== 'repositoryRef') {
          const services = 'services' in content && content.services ? { services: content.services } : {};
          void againPress.press(() => deploy({ ...placement, ...services, sourceIntent }), options);
          return;
        }
        if (prunedStoredDefinitionChanged) {
          void againPress.press(() => deploy(placement), options);
          return;
        }
        const current = { ...placement,
          ...('onFailure' in content ? { onFailure: content.onFailure } : {}),
          ...('services' in content && content.services ? { services: content.services } : {}) };
        const retry = { ...current, retryDeploymentId: deployment.id,
          ...(content.sourceMethod ? { sourceMethod: content.sourceMethod } : {}) };
        if (againSavedDefinition) void againPress.press(() => deploy(current), options);
        else if (againSha) void againPress.press(() => deploy({ ...retry, sha: againSha }), options);
        else if (againSourceIntent) void againPress.press(() => deploy({ ...retry, sourceIntent: againSourceIntent }), options);
      }
    };
    const knownMachineName = (machineId: string) => machineNames[machineId] ?? null;
    const machineName = (machineId: string) =>
      machineNames[machineId] ?? t('projects.deployments.aMachine');
    const images = 'images' in content ? content.images : NO_IMAGES;
    const currentHealth = serving ? environmentValue?.healthAggregate : undefined;
    const unchecked = serving && !(hosted && content.platform?.observation.state === 'succeeded')
      && deploymentEnvironmentHealthKind(currentHealth) === 'unchecked';
    const noticeState = unchecked ? 'running_unverified' : deploymentSettledReceiptState(deployment.state);
    const notice = deploymentStateNotice(noticeState, facts.failure);
    // Only the platform knows how its deploy ended. Checking reads it once and never deploys again.
    const observeReceipt = platform && deployment.state === 'outcome_unknown' ? props.observeReceipt ?? null : null;
    const checkStatus = () => {
      if (!observeReceipt) return;
      void checkPress.press(async () => {
        const result = await observeReceipt({ environmentId, deploymentId: deployment.id });
        if (result.ok) await receipt.refresh();
        return result;
      }, { openReceipt: false });
    };
    const checkOutcome = observeReceipt ? checkPress.outcome : null;
    const checkUnconfirmed = checkOutcome?.kind === 'refused' && isActionOutcomeUnknownErrorCodeV1(checkOutcome.code);
    const platformState = content.platform?.observation.state;
    const checkedLine = checkOutcome?.kind === 'receipt' && platformState && deploymentInProgressStates().includes(platformState)
      ? t('projects.deployments.receipt.checkStillRunning')
      : checkOutcome?.kind === 'receipt' || checkUnconfirmed ? t('projects.deployments.receipt.checkStillUnknown') : null;
    // Domains are read only while this receipt serves natively, so a historical one never borrows them.
    const live = resolveDeploymentLiveAddress({ ...openedReceipt, facts }, nativeAddressDemand ? domains.result.items : [], serving);
    const outcomeUrl = live?.url ?? null;
    const firstMachine = machineName(content.machines[0] ?? '');
    // A failed deploy's way back is the incumbent it recorded; the rollback Action decides admission at the press.
    const target = facts.rollbackTarget;
    const restored = facts.restoration.kind === 'succeeded';
    // A release started after this failed attempt serves now: the page is history, and going back from here would undo it.
    const laterReleaseServes = deployment.state === 'failed' && (facts.servingMembers
      ? Object.values(facts.servingMembers).some(({ version }) => version && version.requestedAtMs > deployment.requestedAtMs)
      : facts.servingVersion !== undefined && facts.servingVersion.requestedAtMs > deployment.requestedAtMs);
    // What each server runs is established: one restoration sentence for the whole Environment would contradict it.
    const establishedMembers = facts.servingMembers
      && Object.values(facts.servingMembers).some(({ version }) => version !== null) ? facts.servingMembers : null;
    const differingMembers = facts.servingVersion === undefined ? establishedMembers : null;
    const restorationSaidByMembers = establishedMembers !== null
      && (facts.restoration.kind === 'failed' || facts.restoration.kind === 'outcome_unknown');
    const migrationRan = content.steps.some(step => step.id === 'own-server-migration' && step.state !== 'skipped');
    const migrationPolicy = content.ownServer?.approvedInputBasis.ownServer?.migrationFailurePolicy;
    const backupCopy = content.ownServer?.preMigrationBackup;
    const backupLeftBehind = backupCopy !== undefined
      && !canOpenRecordedDeploymentBackupV1(backupCopy.configuration, environmentValue?.content?.backup);
    const backupId = backupLeftBehind ? undefined : backupCopy?.source.snapshot.snapshotId;
    const needsBackupChoice = migrationRan && (migrationPolicy === 'ask' || migrationPolicy === 'restoreBackupAndRollbackCode');
    // Restoring code does not restore migrated data, even when the incumbent is already serving again.
    const missingRollbackContent = facts.retainedRollbackContentMissing;
    const backupTarget = needsBackupChoice && backupId && deployment.state === 'failed' && !laterReleaseServes && rollback !== null
      && target?.deploymentId !== missingRollbackContent ? target : null;
    const missingRecoveryBackup = migrationRan && migrationPolicy === 'restoreBackupAndRollbackCode' && !backupCopy;
    const retryTarget = deployment.operation === 'rollback' && retainedTarget?.deploymentId === deployment.rollbackOfDeploymentId
      ? retainedTarget : null;
    // History can offer the recorded incumbent when observation proves the failed replacement displaced it.
    const codeTarget = !retryTarget && (!target || target.deploymentId !== activeId || retainedTarget?.deploymentId === target.deploymentId)
      && facts.failure?.code !== 'deployment_migration_failed'
      && (!migrationRan || missingRecoveryBackup || backupLeftBehind || migrationPolicy === 'rollbackCodeOnly' || migrationPolicy === 'ask')
      && deployment.state === 'failed' && !laterReleaseServes && rollback !== null && !restored ? retainedTarget : null;
    const rollbackTarget = backupTarget ?? codeTarget;
    const automaticRecovery = facts.automaticRecovery;
    const recoveryData = automaticRecovery?.data;
    const recoveryCode = automaticRecovery?.code;
    const recoveryDataLine = !automaticRecovery ? null
      : recoveryData === 'succeeded' ? t('projects.deployments.receipt.recoveryDataRestored')
        : recoveryData === 'failed' ? t('projects.deployments.receipt.recoveryDataFailed')
          : recoveryData === undefined ? t('projects.deployments.receipt.recoveryDataUnrecorded')
            : t('projects.deployments.receipt.recoveryDataStatus', { status: deploymentStateLabel(recoveryData === 'pending' ? 'queued' : recoveryData) });
    const recoveryCodeLine = recoveryCode === undefined ? null
      : recoveryCode === 'succeeded' || recoveryCode === 'running_unverified' ? t('projects.deployments.receipt.recoveryCodeRestored')
        : recoveryCode === 'skipped' ? t('projects.deployments.receipt.recoveryCodeSkipped')
          : recoveryCode === 'failed' ? t('projects.deployments.receipt.recoveryCodeFailed')
            : t('projects.deployments.receipt.recoveryCodeStatus', { status: deploymentStateLabel(recoveryCode) });
    const retryRollbackTo = deployment.state === 'failed' && !laterReleaseServes && rollback !== null
      && !rollbackTarget ? retryTarget : null;
    const rollbackUnavailable = rollback !== null && !laterReleaseServes && !rollbackTarget && !retryRollbackTo && missingRollbackContent
      ? readDeploymentRefusalRecovery('deployment_content_unavailable')?.remedy : null;
    // Deploy again leads the failure when nothing better does; a phone already holds it in its pinned bar.
    const bannerAgain = deployment.state === 'failed' && !rollbackTarget && !retryRollbackTo && againTarget !== null && !phone;
    const rollbackCodeAction = backupTarget && migrationPolicy === 'ask' && codeTarget ? {
      label: t('projects.deployments.rollbackCodeOnly'),
      testID: 'project-deployments.receipt.outcome.failed.rollbackCodeOnly',
      disabled: requestingRollback || reviewPending,
      onPress: () => rollBack(codeTarget.deploymentId),
    } : null;
    const stripFacts = receiptFacts({
      facts,
      // A succeeded receipt says its address in the outcome row; any other live one says it here.
      address: outcomeUrl && deployment.state !== 'succeeded' ? formatDeploymentLiveAddress(outcomeUrl) : null,
      // Only an address that is coming is "not available yet"; a database on a Machine has none to wait for.
      addressPending: outcomeUrl === null && !facts.publicAddressFailure
        && deploymentAddressExpected({ ...openedReceipt, facts }, nativeAddressDemand ? domains.result.items : [], serving),
      // A version running without a health check has its notice below say so; the facts don't repeat it.
      healthSaidByNotice: unchecked && notice !== null,
      serving,
      health: currentHealth,
      retainPolicy: environmentValue?.content?.retainPreviousDeployments,
      // The failure card names the version that serves again; a second "Previous version" beside it would disagree.
      restoredSaid: deployment.state === 'failed' && restored,
    });
    // A rollback is the failure's one filled way back (lab d3d `failed`); finding out why stays beside it, quiet.
    // Without one, Investigate leads and Deploy again stays quiet (K12-6).
    const recoveryLeads = rollbackTarget !== null || retryRollbackTo !== null;
    const bannerRollbackId = pressAttention ? null : rollbackTarget?.deploymentId ?? retryRollbackTo?.deploymentId ?? null;
    // A narrow banner stacks its ways forward; the split controls stack with them at the same width.
    // The cause's own fix leads when the receipt names one (R15-D7); Investigate is then the quiet way to find out more.
    const joinAgainLeads = join?.sameRelease === true && againTarget !== null;
    const investigateControl = ({ stacked }: Readonly<{ stacked: boolean }>) => (
      <InvestigationAgentActionButtons
        actions={investigation.actions ?? []}
        pending={investigation.pending}
        catalogOutcome={investigation.catalogOutcome}
        onRetry={investigation.retryCatalog}
        compact={phone || stacked}
        emphasis={recoveryLeads || joinAgainLeads || recoveryNext !== null ? 'secondary' : 'primary'}
        onLaunch={(mode, actionId) => { void investigation.launch(mode, actionId); }}
      />
    );
    const showLogs = deployment.state === 'failed' || deployment.state === 'outcome_unknown'
      || deployment.state === 'cancelled';
    // With a reader, the existing viewer opens operation references even when no steps were recorded.
    const logs = showLogs && !readLogs ? facts.logs.filter((log) => log.excerpt !== null) : [];
    const meta: PageHeaderMetaFact[] = [
      {
        key: 'when',
        text: describeReceipt(
          deployment,
          deploymentActorIsViewer(facts.actor, props.accountId) ? t('projects.deployments.byYou')
            : actorPresentation ? deploymentActorLabel(actorPresentation, facts.actor, props.accountId) : null,
          age,
        ),
      },
      ...(props.environmentName
        ? [
            {
              key: 'environment',
              text: props.environmentName,
              icon: 'hard-drives' as const,
            },
          ]
        : []),
    ];
    // A native removal records its settled steps as signed proofs, not deploy steps (R21-D4).
    const removalSteps = deployment.operation === 'teardown' && content.steps.length === 0
      ? deploymentRemovalSteps(content.teardown, machineName) : [];
    // A failure whose Environment serves again needs no rollback from its header: an older release is History's.
    const restoredAfterFailure = deployment.state === 'failed' && (restored || laterReleaseServes);
    // While the Machine is not answering a rollback could only wait for it, so it is not this page's lead.
    const machineUnreachable = singleMachineId !== null && singleMachineOnline === false;
    const canDeployExactImage = rollback !== null && !machineUnreachable && isDeploymentRollbackSourceEligibleV1(deployment.state)
      && content.sourceIntent?.kind === 'stored' && images.some(image => image.registryReference !== undefined)
      && serving;
    const rollbackButton = retainedTarget && rollback && retainedTarget.deploymentId !== bannerRollbackId && !restoredAfterFailure
      && !machineUnreachable ? (
      <RoundButton
        testID="project-deployments.receipt.rollback"
        display="inverted"
        title={t('projects.deployments.rollbackTo', { version: deploymentRevisionLabel(retainedTarget) })}
        loading={requestingRollback}
        disabled={rollbackDisabled(retainedTarget.deploymentId)}
        onPress={() => { rollBack(retainedTarget.deploymentId); }}
      />
    ) : null;
    const againLabel = join?.sameRelease ? t('projects.deployments.receipt.addServerAgain')
      : retryTeardown || homeStorageUnavailable ? t('common.retry') : t('projects.deployments.deployAgain');
    // A failed receipt's way forward beside Roll back (lab d3 `failed` header).
    const againButton = retryTeardown || (againTarget && deployment.state === 'failed') ? (
      <RoundButton
        testID="project-deployments.receipt.deployAgain"
        size="normal"
        display={joinAgainLeads ? 'default' : 'secondary'}
        style={phone ? styles.phoneAction : undefined}
        title={againLabel}
        leading={joinAgainLeads ? undefined : <Icon name="arrow-clockwise" size={14} color={theme.colors.text.secondary} />}
        loading={againPress.running}
        disabled={againPress.running || againPress.reviewPending}
        onPress={pressAgain}
      />
    ) : null;
    const pinned = cancelButton ?? againButton;
    const pressInPinnedBar = phone && (latestPress === 'cancel' ? cancelButton !== null
      : latestPress === 'deploy' && cancelButton === null && againButton !== null);
    const canMenuCancel = canCancel && !cancelLeads;
    const canMenuPromote = Boolean(environmentValue && promotionTarget && promote);
    const onPromoteMenu = () => {
      if (!environmentValue || !promotionTarget || !promote) return;
      showDeploymentPromotionSheet({
        controller: props.controller, lifetime: props.lifetime, serverId: props.serverId,
        target: promotionTarget, initialDestination: promotionDestination.current,
        ...(environmentValue.environment.protection === 'nonProduction'
          ? { production: { source: environmentValue.environment, create: props.onCreateProduction } } : {}),
        onChooseDestination: (chosen) => { promotionDestination.current = chosen; },
        sourceEnvironmentId: environmentId, sourceDeploymentId: deployment.id,
        name: props.environmentName ?? environmentValue.content?.name ?? environmentValue.environment.id, version: sourceLabel ?? deployment.id,
        sourceIsFolder: folderSource, promote, review: props.review,
        onOpenReceipt: (destinationId, deploymentId) => props.onOpenPromotionReceipt?.(destinationId, deploymentId),
      });
    };
    const withReceiptMenu = (children: (menu: React.ReactElement | undefined) => React.ReactNode) => (
      <ReceiptHeaderMenu
        serverId={props.serverId}
        clipboardScope={props.lifetime?.scope ?? props.controller?.scope}
        canCancel={canMenuCancel}
        onCancel={pressCancel}
        linkPath={props.linkPath}
        environmentName={props.environmentName}
        onOpenEnvironment={onBack}
        canPromote={canMenuPromote}
        promoteToProduction={environmentValue?.environment.protection === 'nonProduction'}
        onPromote={onPromoteMenu}
      >
        {children}
      </ReceiptHeaderMenu>
    );
    // A failed deploy's notice offers its recovery choices on this, its one page; when the failure card already leads
    // with the rollback they would repeat, the card's own button is that choice.
    // A notice that offers its own rollback replaces the header's: one Roll back per page (R14-D5).
    const noticeRecovery = !pressAttention && deployment.state === 'failed' && !join && !recoveryLeads && !restoredAfterFailure
      ? <DeploymentNoticeRecoveryChoices scope={props.controller?.scope ?? null} environmentId={environmentId}
          deploymentId={deployment.id} notices={noticeHeaders.items} testID="project-deployments.receipt.noticeRecovery" fallback={rollbackButton} onReview={review.request} /> : null;
    const headerRecovery = noticeRecovery ?? rollbackButton;
    const headerAgain = bannerAgain ? null : againButton;
    const headerActions = phone
      ? headerRecovery ?? undefined
      : headerRecovery || cancelButton || headerAgain ? (
          <>
            {headerRecovery}
            {cancelButton}
            {headerAgain}
          </>
        ) : undefined;
    // The canonical next action opens where the cause is fixed; it never retries anything.
    // A failed step's logs are on this page, right under the card: opening them here would point at itself (R14-D5).
    const recoveryNext = railpackRecovery && props.onOpenRecoveryDestination ? {
      label: t(railpackRecovery.kind === 'setup'
        ? 'projects.deployments.preparation.railpack.reviewSetup'
        : 'projects.deployments.preparation.railpack.editOverride'),
      testID: 'project-deployments.receipt.outcome.failed.recovery',
      onPress: () => {
        if (railpackRecovery.kind === 'setup') {
          const machineId = content.buildMachineId ?? content.machines[0];
          if (machineId) props.onOpenRecoveryDestination?.('buildMachineSetup', { machineId });
          else props.onOpenRecoveryDestination?.('buildMachineSetup');
          return;
        }
        props.onOpenRecoveryDestination?.('deploy');
      },
    } : recovery && props.onOpenRecoveryDestination && recovery.nextAction.destination !== 'logs'
      // Deploy again is this page's own button.
      && recovery.nextAction.destination !== 'deploy' ? {
      label: recovery.nextAction.label,
      testID: 'project-deployments.receipt.outcome.failed.recovery',
      // The build Machine's setup, or the one Machine the cause is fixed on.
      onPress: () => {
        const destination = recovery.nextAction.destination;
        const storedDefinition = environmentValue?.content?.definition.kind === 'stored';
        const at = recovery.nextAction.statefulService ? { statefulService: recovery.nextAction.statefulService }
          : destination === 'source' && storedDefinition ? { storedDefinition: true }
          : destination === 'buildMachineSetup' && content.buildMachineId ? { machineId: content.buildMachineId }
          : destination === 'machines' && content.machines.length === 1 ? { machineId: content.machines[0]! } : null;
        if (at) props.onOpenRecoveryDestination?.(destination, at);
        else props.onOpenRecoveryDestination?.(destination);
      },
    } : null;
    const againAction = bannerAgain ? {
      label: againLabel,
      icon: 'arrow-clockwise' as const,
      loading: againPress.running,
      disabled: againPress.running || againPress.reviewPending,
      onPress: pressAgain,
    } : null;
    const outcomeBanner = (
      press: ReturnType<typeof useDeploymentPress>,
      copy: 'deploy' | 'rollback' | 'cancel',
      placement?: 'inline',
    ) => press.outcome ? (
      <DeployOutcomeBanner
        controller={press.banner}
        machine={content.machines[0] ? firstMachine : null}
        copy={copy}
        placement={placement}
      />
    ) : null;
    // Each step's own masked log (DEP-43); receipts whose steps carry no refs keep the tail above.
    const stepLogs = {
      facts,
      running,
      followLog: !platform || platformTarget !== undefined && platformTarget.logFollow !== false,
      serverId: props.serverId,
      readLogs,
      fileStem: `deploy-${deployment.id}`,
    };
    const memberIds = perMachine ? new Set(content.machineResults.map(result => result.machineId)) : null;
    const stepsMachineName = removalSteps.length > 0 && serverRemovalMachineIds
      ? joinList(serverRemovalMachineIds.map(machineName))
      : content.machineResults[0] ? machineName(content.machineResults[0].machineId) : firstMachine;
    const sharedSteps = memberIds ? facts.steps.filter(step => step.machineId === undefined) : [];
    const sharedLogs = memberIds ? facts.logs.filter(({ reference }) =>
      reference.machineId === undefined || !memberIds.has(reference.machineId)) : [];
    return (
      <NavigationBackChromeProvider control={backControl}>
        <View style={styles.page}>
          <ItemList testID="project-deployments.receipt">
            {withReceiptMenu((menu) => <PageHeader
              testID="project-deployments.receipt.header"
              // A removed Environment may have left the Project's list: its own record still names it.
              title={serverJoin?.sameRelease ? deploymentServerJoinTitle(serverJoin, knownMachineName)
                : deploymentServerRemovalTitle(serverRemovalMachineIds, knownMachineName)
                  ?? deploymentReceiptPageTitle(deployment, sourceLabel,
                    deploymentEnvironmentSubject(props.projectName, props.environmentName ?? environmentValue?.content?.name))}
              alwaysShowTitle
              // The commit's own subject says what this version is; a stored definition has none.
              description={facts.commitSubject ?? undefined}
              descriptionLines={2}
              meta={meta}
              actions={headerActions}
              menu={menu}
              // A phone's lone ⋯ hangs from the title line (lab d3p); a wider Roll back still wraps beneath.
              actionsLayout={phone && !rollbackButton && !noticeRecovery ? 'hang' : undefined}
              actionsPlacement="page"
            />)}
            {cancelNotice}
            {!cancelNotice && !pressAttention && deploymentInProgressStates().includes(deployment.state)
              ? <DeploymentPendingRequest pending={environmentValue?.pendingDeployment} /> : null}
            {pressAttention && latestPress && !pressInPinnedBar ? outcomeBanner(pressed, latestPress) : null}
            {!pressAttention && releasePruned && againTarget && sourceLabel !== null ? (
              <AttentionBanner
                testID="project-deployments.receipt.pruned"
                tone="neutral"
                title={t('projects.deployments.receipt.prunedTitle')}
                description={prunedStoredDefinitionChanged ? t('projects.deployments.receipt.prunedChangedBody')
                  : t('projects.deployments.receipt.prunedBody', { sha: sourceLabel })}
                action={{
                  label: prunedStoredDefinitionChanged ? t('projects.deployments.deploy')
                    : t('projects.deployments.receipt.deployShaAgain', { sha: sourceLabel }),
                  icon: 'arrow-clockwise',
                  testID: 'project-deployments.receipt.pruned.deployAgain',
                  loading: againPress.running,
                  disabled: againPress.running || againPress.reviewPending,
                  onPress: pressAgain,
                }}
              />
            ) : null}
            {!pressAttention && deployment.state === 'failed' ? (
              <AttentionBanner
                testID="project-deployments.receipt.outcome.failed"
                tone="danger"
                iconName="x-circle"
                title={join ? deploymentServerJoinTitle(join, knownMachineName) : deploymentFailureTitle(facts.failure, deployment.operation)}
                // Cause, consequence and remedy each stand on their own line: a consequence can be a fragment without a
                // full stop ("… · Running, not verified"), which ran into the next sentence when joined by a space.
                description={[causeFromLog === null ? recordedCause : causeFromLog, ...(facts.failure?.validation?.issues.map(issue =>
                  issue.path.length ? `${issue.path.join('.')} · ${issue.code}` : issue.code) ?? []),
                  // What it left behind is over once a later release serves; the facts below name that one.
                  laterReleaseServes || restorationSaidByMembers ? null
                    : join ? deploymentServerJoinKeepsRunning(join, knownMachineName) : failureConsequence(facts, deployment, platform ? platformTitle : firstMachine,
                    Boolean(content.ownServer) && isDeploymentHomeSignInRefusedV1(failureCause) && !hasNativeDeploymentCommitStartedV1(content)),
                  // Without a recovery nothing put the data back; the version that kept serving meets it as the migration left it.
                  !laterReleaseServes && !automaticRecovery && facts.failure?.code === 'deployment_migration_failed'
                    ? t('projects.deployments.failureMigrationKeepsChanges') : null,
                  recoveryDataLine, recoveryCodeLine,
                  removedSourceName ? t('projects.deployments.receipt.promotionSourceRemoved', { name: removedSourceName }) : null,
                  removedPromotionSource ? t('projects.deployments.receipt.promoteOrDeployAnotherVersion')
                    : causeFromLog === null ? recovery?.remedy : null,
                  failureCode === 'broker_credential_replaced' ? t('projects.deployments.overviewStatus.pushKeyReplaced') : null, rollbackUnavailable,
                  missingRecoveryBackup && codeTarget ? t('projects.deployments.review.rollbackKeepsData', { machine: null }) : null]
                  .filter((line, index, lines) => Boolean(line) && lines.indexOf(line) === index).join('\n')}
                // The row's place is settled from first paint: the banner's own buttons are known then, beside the agent control.
                actionPlacement={rollbackTarget || retryRollbackTo || bannerAgain || recoveryNext ? 'below' : undefined}
                action={rollbackTarget ? {
                  label: backupTarget ? t('projects.deployments.restoreBackupAndCode')
                    : migrationRan && !missingRecoveryBackup ? t('projects.deployments.rollbackCodeOnly')
                      : t('projects.deployments.rollbackTo', { version: deploymentRevisionLabel(rollbackTarget) }),
                  icon: 'arrow-arc-left',
                  display: 'default',
                  loading: requestingRollback,
                  disabled: requestingRollback || reviewPending,
                  onPress: () => rollBack(rollbackTarget.deploymentId, backupTarget ? backupId : undefined),
                } : retryRollbackTo ? {
                  // A failed rollback's way forward is the same rollback again, to the release it was restoring.
                  label: t('projects.deployments.rollbackTo', { version: deploymentRevisionLabel(retryRollbackTo) }),
                  icon: 'arrow-arc-left',
                  display: 'default',
                  loading: requestingRollback,
                  disabled: requestingRollback || reviewPending,
                  onPress: () => rollBack(retryRollbackTo.deploymentId),
                } : recoveryNext && !(joinAgainLeads && againAction) ? { ...recoveryNext, display: 'default' }
                  : againAction && joinAgainLeads ? { ...againAction, display: 'default' } : againAction}
                // Recovery leads when there is one; finding out why is the way forward beside it.
                control={investigateControl}
                secondaryAction={automaticRecovery ? {
                  label: t('projects.deployments.receipt.recoveryReceipt'),
                  testID: 'project-deployments.receipt.outcome.failed.recoveryReceipt',
                  onPress: () => props.onOpenReceipt(automaticRecovery.deploymentId),
                } : null}
                // One way forward leads (lab envFail: Investigate, then the cause's fix, then a quiet Deploy again):
                // beside a rollback the cause's fix stays quiet; beside the cause's fix, Deploy again does.
                moreActions={rollbackTarget || retryRollbackTo ? [rollbackCodeAction, recoveryNext].filter(action => action !== null)
                  : recoveryNext && againAction ? joinAgainLeads ? [recoveryNext] : [{ ...againAction, testID: 'project-deployments.receipt.outcome.failed.deployAgain' }]
                  : undefined}
                details={failureDetails.length ? failureDetails : undefined}
              />
            ) : deployment.state === 'succeeded' && deployment.operation === 'teardown' && content.teardown?.machines.length ? (
              // A removal leads with what it stopped, what it did to each volume and what stays (R20-D4).
              <RemovalOutcome teardown={content.teardown} machineName={machineName} />
            ) : deployment.state === 'succeeded' && deployment.operation !== 'teardown' ? (
              // A removal's title already says it removed; what happened to its data follows, never a "Deployed" card.
              <SucceededOutcome
                serverId={props.serverId}
                accountId={props.accountId}
                facts={facts}
                live={live}
                machine={serverJoin ? serverJoin.machineIds.map(machineName).join(', ') : firstMachine}
                serving={serving || serverJoin?.sameRelease === true && activeId === facts.rollbackTarget?.deploymentId}
                platform={platform}
                onOpenDomains={props.onOpenRecoveryDestination ? () => props.onOpenRecoveryDestination?.('domains') : undefined}
              />
            ) : null}
            <DeploymentMissingVolumesNotice testID="project-deployments.receipt.missingVolumes"
              value={{ deployment, machineResults: content.machineResults }} machineName={machineName}
              onOpenBackups={environmentValue?.content?.backup && props.onOpenEnvironmentTab
                ? () => props.onOpenEnvironmentTab?.({ tab: 'settings', section: 'backups' }) : undefined} />
            {nativeCleanupWarnings.length ? (
              <AttentionBanner
                testID="project-deployments.receipt.cleanupWarning"
                tone="warning"
                title={t('projects.deployments.receipt.cleanupWarningTitle')}
                description={describeDeploymentCleanupWarnings(nativeCleanupWarnings, machineName)}
                details={[...new Set(nativeCleanupWarnings.map(warning => `${machineName(warning.machineId)} · ${warning.code}`))]}
              />
            ) : null}
            {showInvestigationOutcome && investigation.outcome ? <InvestigationOutcomeBanner outcome={investigation.outcome} serverId={props.serverId}
              testID="project-deployments.receipt.investigate" onChoosePlacement={investigation.investigateWithPlacement} pending={investigation.pending} /> : null}
            {requestingRollback && !pressAttention ? (
              <AttentionBanner
                testID="project-deployments.receipt.requestingRollback"
                tone="neutral"
                title={t('projects.deployments.receipt.requestingRollback')}
              />
            ) : null}
            {!pressAttention && !requestingRollback && machineUnreachable && singleMachineId ? (
              <ItemGroup header="none" testID="project-deployments.receipt.machineOffline">
                <View style={styles.machineOfflineLine}>
                  <StatusDot color={theme.colors.text.tertiary} size={6} />
                  <Text variant="body" style={styles.machineOfflineText}>
                    {t('projects.deployments.receipt.machineOfflineWaiting', { machine: machineName(singleMachineId) })}
                  </Text>
                  {singleMachineOfflineSinceMs !== null ? (
                    <Text variant="meta" style={styles.machineOfflineSince} testID="project-deployments.receipt.machineOffline.since">
                      {t('projects.deployments.receipt.sinceTime', { time: formatDeploymentClockTime(singleMachineOfflineSinceMs) })}
                    </Text>
                  ) : null}
                </View>
              </ItemGroup>
            ) : null}
            {!pressAttention && checkOutcome && !checkUnconfirmed ? (
              <DeployOutcomeBanner controller={checkPress.banner} machine={null} copy="check"
                controllerMachine={controllerMachineId ? knownMachineName(controllerMachineId) : null} />
            ) : null}
            {!pressAttention && !requestingRollback && notice && !(machineUnreachable && noticeState === 'outcome_unknown') ? (
              <AttentionBanner
                testID={`project-deployments.receipt.notice.${noticeState}`}
                tone={notice.tone}
                title={deploymentStateLabel(noticeState)}
                description={checkedLine ? `${checkedLine}\n${notice.text}` : notice.text}
                {...(observeReceipt ? { action: {
                  label: t('projects.deployments.receipt.checkStatus'),
                  icon: 'arrow-clockwise' as const,
                  loading: checkPress.running,
                  disabled: checkPress.running || checkPress.reviewPending,
                  onPress: checkStatus,
                } } : {})}
                // An own server's unknown outcome is settled by looking at what runs: the Machine's Services say it.
                {...(deployment.state === 'outcome_unknown' && content.machines.length === 1 ? { action: {
                  label: t('projects.deployments.openMachineServices'),
                  onPress: () => router.push(machinePageHref({ door: 'rail',
                    target: { machineId: content.machines[0]!, serverId: props.serverId }, tab: { id: 'services' } }) as never),
                } } : {})}
                // Every Environment gets a check from Settings, without a file or a new deploy: Overview's Health opens the same place.
                {...(unchecked && environmentValue?.environment.capabilities.manage
                  && props.onOpenEnvironmentTab ? { action: {
                  label: t('projects.deployments.monitoring.addACheck'),
                  onPress: () => props.onOpenEnvironmentTab?.({ tab: 'settings', section: 'checks-alerts' }),
                } } : {})}
              />
            ) : null}
            {/* The agent's finding follows what failed: it is the answer the page exists for, read before the record. */}
            {outcomeInput ? <OperationsOutcomeGroup input={outcomeInput} testID="project-deployments.receipt.outcome" openReceipt={openOutcomeReceipt} /> : null}
            <DeploymentVolumeRemovalFact phase="receipt" volumeRemoval={content.platform?.observation.volumeRemoval}
              serverId={props.serverId} accountId={props.accountId} testID="project-deployments.receipt.volumeRemoval" />
            {/* After a partly failed rollout, one row per server (lab r7 `rolling/failed`), above the log. */}
            {differingMembers ? (
              <ItemGroup testID="project-deployments.receipt.servers" title={t('projects.deployments.servingNow')}>
                {Object.entries(differingMembers).map(([machineId, member]) => {
                  const row = servingMemberRow(member, content.machineResults.find(result => result.machineId === machineId),
                    deployment.requestedAtMs, join);
                  return (
                    <Item
                      key={machineId}
                      testID={`project-deployments.receipt.server.${machineId}`}
                      leftElement={<WorkStatusGlyph status={deploymentWorkStatus(row.state)} testIDSuffix="deployment-server" />}
                      title={machineName(machineId)}
                      subtitle={row.facts}
                      subtitleStyle={row.state === 'failed' ? styles.failedServer : undefined}
                      subtitleLines={0}
                      detail={row.version ?? t('projects.deployments.stateUnknownShort')}
                      detailStyle={row.version ? styles.mono : undefined}
                      mode="info"
                    />
                  );
                })}
              </ItemGroup>
            ) : null}
            {stripFacts.length > 0 ? (
              <ItemGroup surface="none" testID="project-deployments.receipt.facts">
                <BareSectionContent>
                  <View style={styles.facts}>
                    <FactStrip facts={stripFacts} />
                  </View>
                </BareSectionContent>
              </ItemGroup>
            ) : null}
            {/* What happened comes first (lab d3d): the log and steps, then the record of what was deployed. */}
            {logs.map((log) => (
              <ItemGroup
                key={`${log.reference.machineId}:${log.reference.installationId}`}
                testID="project-deployments.receipt.log"
                title={t('projects.deployments.logTitle')}
                description={platform || log.reference.machineId === undefined ? undefined : log.excerpt!.truncated
                  ? t('projects.deployments.logTail', { machine: machineName(log.reference.machineId) })
                  : t('projects.deployments.logWhole', { machine: machineName(log.reference.machineId) })}
                surface="none"
              >
                <CodeBlockView code={log.excerpt!.text} showHeaderRow={false} wrap showCopyButton />
              </ItemGroup>
            ))}
            {perMachine && (sharedSteps.length > 0 || sharedLogs.length > 0) ? (
              <DeploymentStepLogs
                {...stepLogs}
                facts={{ ...facts, logs: sharedLogs }}
                machineId={undefined}
                testID="project-deployments.receipt.steps"
                title={t('projects.deployments.steps')}
                machineName={content.buildMachineId ? machineName(content.buildMachineId) : firstMachine}
                machineNames={machineNames}
                steps={sharedSteps}
                onCause={setLogCause}
              />
            ) : null}
            {perMachine ? (
              content.machineResults.map((result) => (
                <DeploymentStepLogs
                  key={result.machineId}
                  testID={`project-deployments.receipt.machine.${result.machineId}`}
                  title={t('projects.deployments.stepsOn', { machine: machineName(result.machineId) })}
                  machineName={machineName(result.machineId)}
                  machineNames={machineNames}
                  outcome={machineOutcome(result, serverJoin) ?? undefined}
                  machineId={result.machineId}
                  steps={result.steps}
                  {...stepLogs}
                />
              ))
            ) : (
              <DeploymentStepLogs
                testID="project-deployments.receipt.steps"
                title={t('projects.deployments.steps')}
                // The outcome above already says what this Machine was left with; the steps only name where they ran.
                machineName={stepsMachineName}
                machineNames={machineNames}
                machineId={content.steps.length > 0 || removalSteps.length > 0 ? undefined : content.machineResults[0]?.machineId}
                steps={removalSteps.length > 0 ? removalSteps : facts.steps}
                {...stepLogs}
                onCause={setLogCause}
              />
            )}
            <DeploymentUploadProvenance testID="project-deployments.receipt.upload"
              receipt={opened} serverId={props.serverId} platformTitle={platformTitle} />
            {content.ownServer?.railpackBuilds?.length ? <ItemGroup testID="project-deployments.receipt.railpack"
              title={t('projects.deployments.preparation.railpack.buildPlan')}>
              {content.ownServer.railpackBuilds.map(build => <React.Fragment key={`${build.service}:${build.platform}`}>
                <Item mode="info" title={`${build.service} · ${build.platform}`}
                  subtitle={`Railpack ${build.railpackVersion} · ${build.frontend}`} detail={build.manifestDigest} />
                <Item mode="info" title={t('projects.deployments.preparation.railpack.root')} detail={build.root} />
                {build.framework ? <Item mode="info" title={t('projects.deployments.preparation.framework')} detail={build.framework} /> : null}
                <Item mode="info" title={t('projects.deployments.preparation.railpack.start')} detail={build.start} />
                <Item mode="info" title={t('projects.deployments.preparation.listeningPort')} detail={String(build.port)} />
                {build.plan.steps.map((step, index) => <Item key={`${step.name}:${index}`} mode="info" title={step.name}
                  subtitle={step.secretNames.length > 0 ? step.secretNames.join(', ') : undefined} />)}
              </React.Fragment>)}
            </ItemGroup> : null}
            {content.sourceIntent ? <DeploymentVersionComparison source={content.sourceIntent}
              revision={facts.source}
              current={environmentValue?.content?.definition ?? null} workspaceRef={props.workspaceRef}
              serverId={props.serverId} accountId={props.accountId} demand={props.demand} /> : null}
            {facts.source?.kind === 'repository'
              && (content.sourceIntent?.kind === 'repository' || content.sourceIntent?.kind === 'repositoryRef')
              && props.projectSource && readProjectSourceRepositoryIdentityV1(props.projectSource.repository)?.kind === 'github'
              ? <ReceiptForgeCi sha={facts.source.sha} projectSourceId={content.sourceIntent.projectSourceId}
                  sourceRevision={content.sourceIntent.sourceRevision} projectSource={props.projectSource}
                  checkout={props.workspaceRef} serverId={props.serverId} /> : null}
            {content.buildMachineId !== undefined && deployment.operation !== 'teardown' ? <ItemGroup testID="project-deployments.receipt.storage"
              title={t('projects.deployments.editors.runtimeData')} description={t('projects.deployments.editors.runtimeDataDescription')}>
              <Item title={t('projects.deployments.review.engineNative')} subtitle={t('projects.deployments.editors.survival')} showChevron={false} />
              {content.ownServer?.sources?.flatMap(source => source.sharedBinds?.map(bind => <Item
                key={`${source.machineId}:${source.installationId}:${source.deploymentId}:${bind.relativePath}`}
                title={bind.relativePath} detail={bind.services.join(', ')} showChevron={false} />) ?? [])}
            </ItemGroup> : null}
            {images.length > 0 ? (
              // The exact images this release ran (lab `rollback/image`): what a rollback to it starts again.
              <ItemGroup
                testID="project-deployments.receipt.images"
                title={t('projects.deployments.receipt.imagesTitle')}
                description={canDeployExactImage && images.some(image => image.requestedReference !== undefined)
                  ? t('projects.deployments.overviewStatus.catalogImageBody')
                  : t('projects.deployments.receipt.imagesDescription')}
                action={canDeployExactImage ? <RoundButton
                  testID="project-deployments.receipt.deployReleaseAgain"
                  title={t('projects.deployments.receipt.deployReleaseAgain')}
                  display="secondary"
                  loading={requestingRollback && rollbackPress.isLastPress(rollbackPressKey(deployment.id))}
                  disabled={rollbackDisabled(deployment.id)}
                  onPress={() => rollBack(deployment.id)}
                /> : undefined}
              >
                {images.map((image) => (
                  <Item
                    key={`${image.service}:${image.platform}`}
                    testID={`project-deployments.receipt.image.${image.service}.${image.platform}`}
                    title={image.service}
                    // Each reference is one mono line with a tail ellipsis at every width, never a wrap at its hyphen
                    // (UI-FIDELITY-R4 R4-13).
                    subtitle={image.requestedReference
                      ? <>{image.requestedReference}{image.registryReference ?? image.configDigest}</>
                      : image.registryReference ?? image.configDigest}
                    subtitleStyle={styles.mono}
                    subtitleLines={1}
                    detail={image.platform}
                    showChevron={false}
                  />
                ))}
              </ItemGroup>
            ) : null}
          </ItemList>
          {phone && pinned ? (
            <KeyboardStickyFooter>
              <PagePinnedBar testID="project-deployments.receipt.bar" style={styles.bar}>
                {pressAttention && latestPress && pressInPinnedBar ? outcomeBanner(pressed, latestPress, 'inline') : null}
                {pinned}
              </PagePinnedBar>
            </KeyboardStickyFooter>
          ) : null}
        </View>
      </NavigationBackChromeProvider>
    );
  },
);

function ReceiptForgeCi({ sha, projectSourceId, sourceRevision, projectSource, checkout, serverId }: Readonly<{
  sha: string;
  projectSourceId: string;
  sourceRevision: number;
  projectSource: ProjectSourceV1;
  checkout?: WorkspaceRefV1 | null;
  serverId: string;
}>) {
  const router = useRouter();
  const ownCheckout = useOwnSourceCheckout(projectSourceId, serverId);
  const linkedCheckout = checkout && selectSourceCheckoutWorkspaceRefs([checkout], projectSourceId, serverId)[0];
  const workspaceRefId = linkedCheckout?.id ?? ownCheckout?.id;
  const sameSource = projectSource.id === projectSourceId && projectSource.revision === sourceRevision;
  const route = sameSource && workspaceRefId ? buildPluginProjectPageRoutePath({
    workspaceRefId, serverId, pluginId: GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId, localId: GITHUB_ACTIONS_PAGE_ID_V1,
    subPath: `commits/${sha}/${projectSourceId}/${sourceRevision}`,
  }) : null;
  return (
    <ItemGroup>
      <Item
        testID={route ? 'project-deployments.receipt.forgeCi.open' : 'project-deployments.receipt.forgeCi.unavailable'}
        title={t('projects.deployments.receipt.forgeCi')}
        subtitle={sameSource ? (route ? undefined : t('projects.deployments.receipt.forgeCiNeedsCheckout'))
          : t('projects.deployments.receipt.forgeCiSourceChanged')}
        onPress={route ? () => router.push(route as never) : undefined}
        showChevron={route !== null}
      />
    </ItemGroup>
  );
}

/** Gives the header its ⋯ as the shared menu element itself, which is what a phone's bar can fold into its own ⋯. */
function ReceiptHeaderMenu(props: Readonly<{
  children: (menu: React.ReactElement | undefined) => React.ReactNode;
  clipboardScope: ServerAccountScope | undefined;
  serverId: string;
  canCancel: boolean;
  onCancel: () => void;
  linkPath: string | null;
  environmentName: string | null;
  onOpenEnvironment: () => void;
  canPromote: boolean;
  promoteToProduction: boolean;
  onPromote: () => void;
}>) {
  const [menuOpen, setMenuOpen] = React.useState(false);
  const writeClipboard = useClipboardWrite(props.clipboardScope, { enabled: menuOpen });
  const onCancel = useEventCallback(props.onCancel);
  const onOpenEnvironment = useEventCallback(props.onOpenEnvironment);
  const onPromote = useEventCallback(props.onPromote);
  const onCopyLink = useEventCallback(() => {
    if (!props.linkPath) return;
    void (async (path: string) => {
      const url = resolvePublicShareApplicationUrl(path, props.serverId);
      if (!url || !await writeClipboard(url)) {
        Modal.alert(t('common.error'), t('shareSheet.copyLinkFailed'));
        return;
      }
      announceAccessibilityMessage(t('shareSheet.linkCopied'));
    })(props.linkPath);
  });
  const actions = React.useMemo(
    () => buildReceiptMenuActions({
      onCancel: props.canCancel ? onCancel : undefined,
      linkPath: props.linkPath,
      onCopyLink: props.linkPath ? onCopyLink : undefined,
      environmentName: props.environmentName,
      onOpenEnvironment,
      // A non-Production Environment promotes only to its Production: the item says so, as the sheet's title does.
      promoteToProduction: props.promoteToProduction,
      onPromote: props.canPromote ? onPromote : undefined,
    }),
    [props.canCancel, props.linkPath, props.environmentName, props.promoteToProduction, props.canPromote, onCancel, onCopyLink, onOpenEnvironment, onPromote],
  );
  return props.children(React.useMemo(() => actions.length === 0 ? undefined : (
    <PageHeaderMenu
      triggerTestID="project-deployments.receipt.menu"
      accessibilityLabel={t('common.more')}
      actions={actions}
      onOpenChange={setMenuOpen}
    />
  ), [actions]));
}

/** The receipt header's ⋯ (lab d3): its link, and the Environment it belongs to. */
function buildReceiptMenuActions(props: Readonly<{
  linkPath: string | null;
  onCopyLink?: () => void;
  environmentName: string | null;
  onOpenEnvironment: () => void;
  onPromote?: () => void;
  promoteToProduction?: boolean;
  onCancel?: () => void;
}>): readonly PageHeaderMenuAction[] {
  return [
    ...(props.onCancel ? [{ id: 'cancel', testID: 'project-deployments.receipt.menu.cancel', title: t('common.cancel'),
      icon: 'stop-circle' as const, onSelect: props.onCancel }] : []),
    ...(props.onPromote ? [{ id: 'promote', testID: 'project-deployments.receipt.promote',
      title: t(props.promoteToProduction ? 'projects.deployments.menuDeployProduction' : 'projects.deployments.promotion.open'),
      icon: 'arrow-up-right' as const, onSelect: props.onPromote }] : []),
    ...(props.linkPath && props.onCopyLink ? [{
      id: 'copy',
      testID: 'project-deployments.receipt.menu.copy',
      title: t('shareSheet.copyLink'),
      icon: 'link' as const,
      onSelect: props.onCopyLink,
    }] : []),
    ...(props.environmentName ? [{
      id: 'environment',
      testID: 'project-deployments.receipt.menu.environment',
      title: t('projects.deployments.menuOpenEnvironment', { name: props.environmentName }),
      icon: 'hard-drives' as const,
      onSelect: props.onOpenEnvironment,
    }] : []),
  ];
}

/**
 * A successful deploy's outcome is the thing itself (lab d3 `success`): the address it recorded, or the Machine
 * it serves on, with the health it had when it settled and the downtime it took.
 */
/** A finished removal in the person's terms: where it stopped, each volume deleted or kept by name, what stays. */
function RemovalOutcome(props: Readonly<{
  teardown: DeploymentTeardownContentV1;
  machineName: (machineId: string) => string;
}>) {
  const { deleted, kept } = deploymentRemovalVolumes(props.teardown, props.machineName);
  const machines = [...new Set(props.teardown.machines.map(member => props.machineName(member.machineId)))].join(', ');
  return (
    <ItemGroup testID="project-deployments.receipt.outcome.removed">
      <Item
        testID="project-deployments.receipt.outcome.removed.row"
        leftElement={<WorkStatusGlyph status={deploymentWorkStatus('succeeded')} testIDSuffix="deployment-outcome" />}
        title={t('projects.deployments.removedOutcomeStoppedOn', { machine: machines })}
        subtitle={[
          deleted.length ? t('projects.deployments.removedOutcomeDeleted', { names: deleted.join(', '), count: deleted.length }) : null,
          kept.length ? t('projects.deployments.removedOutcomeKept', { names: kept.join(', ') }) : null,
          t('projects.deployments.removedOutcomeStays'),
        ].filter(Boolean).join('\n')}
        subtitleLines={0}
        mode="info"
      />
    </ItemGroup>
  );
}

const SucceededOutcome = React.memo(function SucceededOutcome(props: Readonly<{
  facts: DeploymentReceiptFactsV1;
  live: DeploymentLiveAddress | null;
  machine: string;
  serving: boolean;
  platform: boolean;
  onOpenDomains?: () => void;
  serverId: string;
  accountId: string;
}>) {
  const url = props.live?.url ?? null;
  const attention = props.live?.attention ?? null;
  const address = url ? formatDeploymentLiveAddress(url) : null;
  const publicAddressFailure = props.facts.publicAddressFailure;
  const needsDomain = props.platform && props.serving && !props.live && !publicAddressFailure && props.facts.urls?.length === 0;
  const openDomains = needsDomain ? props.onOpenDomains : undefined;
  const members = props.facts.health.members;
  const parts: string[] = [];
  if (members.length > 0 && members.every((member) => member.health === 'healthy')) parts.push(t('projects.deployments.receiptHealthPassed'));
  else if (members.some((member) => member.health === 'unhealthy')) parts.push(t('projects.deployments.receiptHealthFailed'));
  if (props.facts.downtime === 'stopThenStart') parts.push(t('projects.deployments.downtimeBrief'));
  return (
    // The outcome is its own card (lab d3 `success` hero), like the failure notice in the same place.
    <ItemGroup testID="project-deployments.receipt.outcome.succeeded">
      <Item
        testID="project-deployments.receipt.outcome.succeeded.row"
        leftElement={<WorkStatusGlyph status={deploymentWorkStatus('succeeded')} testIDSuffix="deployment-outcome" />}
        title={address
          ? t('projects.deployments.liveAt', { address })
          // A platform release has no Machine to name: it simply deployed (the facts owner says where it ran).
          : props.facts.placement === 'platform'
            ? publicAddressFailure ? t('projects.deployments.receipt.publicAddressFailed') : t('projects.deployments.stateSucceeded')
            : props.serving
              ? t('projects.deployments.servingOn', { machine: props.machine })
              : t('projects.deployments.ranOn', { machine: props.machine })}
        // A Domain that needs a look says so first, as the Domains tab does; Open then steps back.
        onPress={openDomains}
        subtitle={publicAddressFailure ? t('projects.deployments.receipt.publicAddressHttpError', {
          address: formatDeploymentLiveAddress(publicAddressFailure.url), status: publicAddressFailure.httpStatus,
        }) : needsDomain ? t('projects.deployments.receipt.platformDomainRequired')
          : attention ? <DomainStateLine state={attention} route={parts.join(' · ') || null} />
          : parts.length > 0 ? parts.join(' · ') : undefined}
        rightElement={url ? (
          <DeploymentLiveAddressActions url={url} serverId={props.serverId} accountId={props.accountId}
            testIDPrefix="project-deployments.receipt.outcome" openEmphasis={attention ? 'secondary' : 'primary'} />
        ) : undefined}
        // Copy and Open move under the address when the row is too narrow for both, as the deploy card puts them, so a
        // phone's long host does not wrap to three lines beside them (R10 D12).
        accessoryLayout="adaptive"
        mode={openDomains ? undefined : 'info'}
      />
    </ItemGroup>
  );
});

/**
 * What the failure left, in one sentence: whether the incumbent is back (named by its own identity; there is no
 * ordinal), that nothing served before (the receipt admitted no incumbent), or that nothing changed where it runs when
 * it failed before the roll-out. Silent when the receipt recorded none of it.
 */
function failureConsequence(
  facts: DeploymentReceiptFactsV1,
  deployment: Pick<DeploymentReceiptHeaderV1, 'predecessorDeploymentId'>,
  /** Where it runs: the Machine's name, or the platform's; null when that name is not known. */
  place: string | null,
  /** The Home refused the sign-in before any computer began to replace the version. */
  refusedBeforeStart: boolean,
): string | null {
  const sha = facts.rollbackTarget ? deploymentRevisionLabel(facts.rollbackTarget.revision) : null;
  if (facts.restoration.kind === 'failed') {
    return sha ? t('projects.deployments.failureRestoreFailed', { sha }) : t('projects.deployments.restoreFailed');
  }
  if (facts.restoration.kind === 'outcome_unknown') return t('projects.deployments.failureRestoreUnknown');
  if (facts.restoration.kind === 'succeeded') {
    if (sha && facts.health.members.every(member => member.incumbentStopped === false)) {
      return t('projects.deployments.failureKeptServing', { sha });
    }
    // What serves now is the Environment's Health to say; the card says only which version came back.
    return sha ? t('projects.deployments.failureRestored', { sha }) : t('projects.deployments.restoredPrevious');
  }
  // The Home admitted it with nothing serving: whichever phase it failed in, there was nothing to keep (R9 D2).
  if (!deployment.predecessorDeploymentId) return t('projects.deployments.failureFirstDeploy');
  if (sha && (refusedBeforeStart || facts.failure?.code === 'deployment_migration_failed')) return t('projects.deployments.failureKeptServing', { sha });
  const phase = facts.failure?.phase;
  if (phase === 'source' || phase === 'build' || phase === 'admission') {
    return place ? t('projects.deployments.failureNothingChanged', { machine: place }) : null;
  }
  // It failed after the roll-out and nothing restored the incumbent: say so, so the way back reads as needed.
  if (sha && (phase === 'activate' || phase === 'observe')) return t('projects.deployments.failureNotRestored', { sha });
  return null;
}

/**
 * The receipt's few facts beside its outcome (the Environment overview's `fc-facts`): current health and address
 * while it serves, the version it replaced and what the Environment keeps for rollback. A missing
 * address stays explicit when neither the receipt nor its current native Domain supplies one.
 */
function receiptFacts(input: Readonly<{
  facts: DeploymentReceiptFactsV1;
  address: string | null;
  addressPending: boolean;
  healthSaidByNotice: boolean;
  serving: boolean;
  health: Parameters<typeof deploymentHealthFact>[0];
  /** How many earlier releases the Environment keeps; unknown until its read answers. */
  retainPolicy: number | undefined;
  restoredSaid: boolean;
}>): FactStripFact[] {
  const list: FactStripFact[] = [];
  if (input.serving) {
    if (!input.healthSaidByNotice) list.push({ key: 'health', testID: 'project-deployments.receipt.facts.health',
      label: t('projects.deployments.factHealthNow'), ...deploymentHealthFact(input.health) });
    if (input.address || input.addressPending) {
      list.push({ key: 'address', label: t('projects.deployments.factAddress'),
        value: input.address ?? t('projects.deployments.factNotAvailable') });
    }
  }
  const target = input.facts.previousVersion;
  const servingVersion = input.facts.servingVersion;
  if (servingVersion?.revision && !input.restoredSaid) {
    list.push({ key: 'serving-version', label: t('projects.deployments.servingNow'),
      value: deploymentRevisionLabel(servingVersion.revision) });
  } else if (target !== undefined && !input.restoredSaid) {
    list.push({ key: 'previous', testID: 'project-deployments.receipt.facts.previous',
      label: t('projects.deployments.factPrevious'),
      value: target ? deploymentRevisionLabel(target.revision) : t('projects.deployments.factFirstDeploy') });
  }
  if (input.facts.retainedPreviousCount !== null) {
    list.push({ key: 'kept', label: t('projects.deployments.keptForRollback'),
      value: keptForRollbackValue(input.facts.retainedPreviousCount, input.retainPolicy) });
  }
  return list;
}

type ServingMember = NonNullable<DeploymentReceiptFactsV1['servingMembers']>[string];

/** One server of a partly failed rollout: what this attempt did to it, unless a later release replaced that, and its health. */
function servingMemberRow(member: ServingMember, result: DeploymentMachineResultV1 | undefined, requestedAtMs: number,
  join: DeploymentReceiptFactsV1['serverJoin']) {
  const attempt = member.version && member.version.requestedAtMs > requestedAtMs ? undefined : result;
  const failed = attempt !== undefined && (attempt.activation === 'failed' || attempt.health === 'unhealthy'
    || attempt.restoration === 'failed' || attempt.restoration === 'unreachable');
  return {
    state: failed || member.health === 'unhealthy' ? 'failed' as const : !member.version ? 'outcome_unknown' as const
      : member.health === 'healthy' ? 'succeeded' as const : 'running_unverified' as const,
    facts: [failed ? t('projects.deployments.stateFailed') : null, join ? null : restorationLabel(attempt?.restoration),
      deploymentMachineHealthLabel(member)].filter(Boolean).join(' · '),
    version: member.version?.revision ? deploymentRevisionLabel(member.version.revision) : null,
  };
}

/** What happened on one Machine, once there is something to say: restored, else its known health. */
function machineOutcome(result: DeploymentMachineResultV1, join: DeploymentReceiptFactsV1['serverJoin']): string | null {
  if (join?.outcome === 'failed' && join.machineIds.includes(result.machineId)) return t('projects.deployments.stateFailed');
  return (join ? null : restorationLabel(result.restoration))
    ?? (result.health === 'unknown' ? null : deploymentMachineHealthLabel(result));
}

function restorationLabel(
  restoration:
    | 'succeeded'
    | 'failed'
    | 'unreachable'
    | 'outcome_unknown'
    | undefined,
): string | null {
  if (restoration === 'succeeded')
    return t('projects.deployments.restoredPrevious');
  if (restoration === 'failed' || restoration === 'unreachable')
    return t('projects.deployments.restoreFailed');
  if (restoration === 'outcome_unknown')
    return t('projects.deployments.stateUnknown');
  return null;
}

function readNativeComposeFailureCauseLine(
  nativeCompose: NonNullable<NonNullable<DeploymentReceiptFactsV1['failure']>['nativeCompose']>,
  code: string,
): string | null {
  const raw = nativeCompose.stderrTail?.trim() ?? '';
  if (!raw) {
    return code === 'native_build_failed' ? `Build exited with code ${nativeCompose.exitStatus}.` : null;
  }
  const lines = raw.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  if (!lines.length) {
    return code === 'native_build_failed' ? `Build exited with code ${nativeCompose.exitStatus}.` : null;
  }
  const isBoilerplate = (line: string) =>
    /^-{3,}$/u.test(line)
    || /^\d+\s*\|\s*/u.test(line)
    || /^Dockerfile(?:\.[^:\s]*)?:\d+$/u.test(line)
    || /^>\s*\[/u.test(line);
  const stepOutput = [...lines].reverse().find(line => /^(?:#\d+\s+)?\d+(?:\.\d+)?\s+\S/u.test(line));
  const errorLine = [...lines].reverse().find(line => /^(?:#\d+\s+)?ERROR:\s*\S/iu.test(line));
  const fallbackLine = [...lines].reverse().find(line => !isBoilerplate(line)) ?? lines.at(-1)!;
  const chosen = (stepOutput ?? errorLine ?? fallbackLine)
    .replace(/^(?:#\d+\s+)?\d+(?:\.\d+)?\s+/u, '')
    .trim();
  if (!chosen) {
    return code === 'native_build_failed' ? `Build exited with code ${nativeCompose.exitStatus}.` : null;
  }
  const concise = chosen.length > 240 ? `${chosen.slice(0, 239)}…` : chosen;
  return /\bexit\s+(?:code|status)\b/iu.test(concise)
    ? concise
    : `${concise} (exit code ${nativeCompose.exitStatus})`;
}

const NO_IMAGES: readonly never[] = Object.freeze([]);

const styles = StyleSheet.create((theme) => ({
  mono: Typography.mono(),
  failedServer: { color: theme.colors.state.danger.textForeground },
  page: { flex: 1, minHeight: 0 },
  phoneAction: { flexGrow: 1 },
  bar: { gap: theme.space.s12 },
  // The section stands the words on its text edge; the strip keeps a step of air before the log.
  facts: { paddingBottom: theme.space.s8 },
  machineOfflineLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s12,
  },
  machineOfflineText: {
    color: theme.colors.text.secondary,
    flex: 1,
    minWidth: 0,
  },
  machineOfflineSince: {
    color: theme.colors.text.tertiary,
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
}));

/** Read nothing without a lifetime: the actor owner is inactive then, so this scope is never queried. */
const NO_ACTOR_SCOPE: ServerAccountScope = Object.freeze({ serverId: '', accountId: '' });
