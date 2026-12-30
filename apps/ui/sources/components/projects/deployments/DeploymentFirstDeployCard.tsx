import * as React from 'react';
import { ActivityIndicator, View, type StyleProp, type ViewStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { DeploymentStepV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentReadControllerV1, DeploymentReadDemandV1 } from '@happier-dev/deployments';
import {
  isDeploymentDomainAttachedV1,
  projectDeploymentDomainDnsReadinessV1,
  projectOpenedDeploymentHistoryEntryV1,
  readOpenedDeploymentHistoryReceiptFactsV1,
} from '@happier-dev/deployments';
import type { HappierNodeOutlet } from '@happier-dev/plugin-ui/presentation';
import { readDeploymentDomainServingUrlV1 } from '@happier-dev/protocol/deployments/deploymentDomainContentV1';
import { readDeploymentFailureRecoverySentencesV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';

import { t } from '@/text';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { readHomeSentenceName } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { presentActionFailureOutcome } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useServerScopedMachine, useServerScopedMachineLabel } from '@/sync/store/hooks';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';

import {
  DeploymentServingReceipt,
  type DeploymentCardRun,
} from './DeploymentServingReceipt';
import { normalizeCancelledSteps } from './DeploymentStepStrip';
import { DeploymentReceiptLogBand, DeploymentStepLogs } from './DeploymentStepLogs';
import type { DeploymentReadLogs } from './useDeploymentStepLog';
import { DeploymentLiveAddressActions } from './deploymentLiveAddress';
import {
  formatDeploymentLiveAddress,
  resolveDeploymentLiveAddress,
} from './deploymentLiveAddressFacts';
import {
  deploymentActorIsViewer,
  deploymentCardRunWords,
  deploymentEnvironmentHealthKind,
  deploymentRevisionLabel,
  deploymentStateLabel,
  deploymentStateNotice,
  formatDeploymentClockTime,
  readDeploymentRefusalRecovery,
  readDeploymentMachineOfflineSinceMs,
  readDeploymentMachineOnline,
} from './deploymentPresentation';
import { useDeploymentPresentationDemand } from './useDeploymentPresentationDemand';
import { useDeploymentProjectRoute } from './useDeploymentProject';
import { useDeploymentCancellation } from './useDeploymentCancellation';
import { useDeploymentReceiptBuilderName } from './DeploymentUploadProvenance';
import { domainOperands, type createDeploymentActions } from './deploymentActions';
import { useDeploymentChangePress } from './deploymentActionOutcome';
import { DeployOutcomeBanner } from './DeploymentEnvironmentDetail';
import { DeploymentTabState } from './DeploymentTabState';
import {
  useDeploymentEnvironment,
  useDeploymentEnvironmentDomains,
  useDeploymentHistory,
  useDeploymentReceiptWithContext,
  useReceiptRead,
} from './useDeploymentReads';

const NO_STEPS: readonly DeploymentStepV1[] = [];
const isDeploymentAttemptGoing = (state: string) => state === 'queued' || state === 'running';
const NO_MACHINE_NAMES: Readonly<Record<string, string>> = {};
const RUN_LOG_LINES = 6;
const ATTEMPTS_ONLY = { attemptsOnly: true } as const;
const NO_APPROVAL = () => {};
const NO_OPEN = () => {};

/** Where the first deploy stands: still going, failed, canceled, unconfirmed, or serving at its address. */
export type DeploymentFirstDeployPhase = 'deploying' | 'failed' | 'cancelled' | 'unconfirmed' | 'live';

/**
 * What the card shows serving: a live deploy's own receipt, or, after the person's Cancel of a redeploy, the earlier
 * deploy that still serves (the Environment's active deployment is not the canceled one). A canceled first deploy
 * serves nothing (R6 D12, R8 D2).
 */
export function firstDeployCardServes(input: Readonly<{
  phase: DeploymentFirstDeployPhase; latestId: string | null; activeId: string | null; activeReceipt: boolean;
}>): boolean {
  if (input.phase === 'live') return true;
  return input.phase === 'cancelled' && input.activeReceipt && input.activeId !== null && input.activeId !== input.latestId;
}

/**
 * Deploy an app's hand-off (lab deploy-target-step-1129 dt8/dt10): once Setup's press has created and deployed, the
 * dialog hosts the Environment's own deploy card, the card that becomes the app (`DeploymentServingReceipt`): its step
 * tracks and live log while the deploy runs, then the address it went live at with Open and Copy. It reads the same
 * Environment, History and receipt owners as the Environment page, and its words come from the same owner
 * (`deploymentCardRunWords`), so the card the person watches here is the one their page shows.
 */
type FirstDeployCardProps = Readonly<{
  serverId: string;
  environmentId: string;
  accountId: string;
  phone: boolean;
  platformTitle: string | null;
  /**
   * What Setup named (lab dt10): the app the card is about ("Deploying storefront"), who builds it (the platform, or the
   * Machine that builds an upload or runs it), the branch it deploys, and the Environment's name for a canceled deploy.
   */
  subject: Readonly<{ appName: string | null; builder: Readonly<{ name: string; machine: boolean }> | null;
    what: string | null; environmentTitle: string }>;
  onOpenEnvironment: () => void;
  onPhase: (phase: DeploymentFirstDeployPhase, liveAddress: string | null) => void;
  /** The exact attempt returned by Deploy, including a settled refusal. */
  deploymentId?: string;
  /**
   * The host just pressed Deploy on an Environment that already has deploys (Use <Environment>): the settled attempt History
   * first answered with is the earlier deploy, not this one. The host holds it (`undefined` until read) across remounts.
   */
  earlier?: Readonly<{ id: string | null | undefined; onRead: (id: string | null) => void }>;
  /** The running deploy's Stop, as the receipt offers it (lab dt10 "Cancel"); approvals go to the host. */
  onApprovalRequested?: (artifactId: string) => void;
  /**
   * The host's Deploy call has not answered yet. Until it does, an unconfirmed receipt can still settle (a Cancel on its
   * way), so the card keeps showing the run (R6-LIVE D-2).
   */
  answering?: boolean;
  /**
   * The host's Deploy call ended without a usable answer (the connection dropped while the computer prepared it). With no
   * attempt recorded the card says so and offers the Environment, never an endless run; a recorded attempt takes over.
   */
  answerLost?: boolean;
  /** Optional .rcard .cap4 caption band (machine offline f-e6, provider build f-e7, Happier Cloud f-e8 AO seam). */
  runCaption?: DeploymentCardRun['caption'];
  /** Optional handler for f-e15 "Add an address" on a live machine without an address; defaults to onOpenEnvironment. */
  onAddAddress?: () => void;
  /** Starting 1-based line number for the log band gutter (defaults to 1). */
  logLineStart?: number;
  /** Hosted inside ModalCardFrame: suppress duplicate inner title/lead header and serving chrome. */
  framedInModal?: boolean;
  footerLogOutlet?: HappierNodeOutlet;
  /** Framed, the sheet's head says what the card's own run header would (lab f-e1, f-e3, f-e9), so the card draws none. */
  onFramedHead?: (head: DeploymentFirstDeployFramedHead | null) => void;
}>;

/**
 * A framed card's way on for its sheet's footer (lab f-e1, f-e3, f-e9): while it deploys, Close leaves it running beside
 * Cancel deploy; a deploy that needs a look leads to its Environment; one that ended needs nothing more.
 */
export function deploymentFirstDeployFooter(phase: DeploymentFirstDeployPhase, canRetry = false): Readonly<{
  primary: 'close' | 'openEnvironment' | 'retry' | 'done'; secondary: 'cancelDeploy' | 'openEnvironment' | 'close';
}> {
  switch (phase) {
    case 'deploying': return { primary: 'close', secondary: 'cancelDeploy' };
    case 'failed': if (canRetry) return { primary: 'retry', secondary: 'openEnvironment' };
      return { primary: 'openEnvironment', secondary: 'close' };
    case 'unconfirmed': return { primary: 'openEnvironment', secondary: 'close' };
    case 'cancelled':
    case 'live': return { primary: 'done', secondary: 'openEnvironment' };
  }
}

/**
 * What a flow sheet says for a framed card: its run's title, its lead as the subtitle (lab f-e1, f-e3, f-e9), and the
 * Cancel its footer carries.
 */
export type DeploymentFirstDeployFramedHead = Readonly<{
  /** "Deploying storefront", "Couldn’t deploy", "Deploy canceled". */
  title: string;
  /** Running, who builds what ("vps-ams deploys main at b81e0d4"); settled, what happened. */
  lead: string | null;
  /** The running deploy's Cancel: busy from its press until the deploy settles. Null once nothing runs. */
  cancel: Readonly<{ busy: boolean; disabled: boolean; press: () => void }> | null;
  canRetry?: true;
}>;

export function DeploymentFirstDeployCard(props: FirstDeployCardProps & Readonly<{ projectSourceId: string }>) {
  const presentation = useDeploymentPresentationDemand(true);
  const { controller, demand, actions } = useDeploymentProjectRoute(props.serverId, props.projectSourceId, presentation);
  return <DeploymentFirstDeployCardView {...props} controller={controller} demand={demand} readLogs={actions?.readLogs ?? null}
    cancel={actions?.cancel ?? null} verifyDomain={actions?.verifyDomain} />;
}

/** The card over its reads; a specimen mounts it over the fixture read controller. */
export function DeploymentFirstDeployCardView(props: FirstDeployCardProps & Readonly<{
  controller: DeploymentReadControllerV1 | null;
  demand: DeploymentReadDemandV1;
  readLogs: DeploymentReadLogs | null;
  cancel?: ReturnType<typeof createDeploymentActions>['cancel'] | null;
  verifyDomain?: ReturnType<typeof createDeploymentActions>['verifyDomain'];
}>) {
  const { theme } = useUnistyles();
  const { controller, demand, readLogs, verifyDomain } = props;
  const environment = useDeploymentEnvironment(
    controller,
    props.environmentId,
    demand,
  );
  const history = useDeploymentHistory(
    controller,
    props.environmentId,
    demand,
    ATTEMPTS_ONLY,
  );
  const detail = environment.snapshot.value;
  const runtime = detail?.runtimeTargetLink ?? null;
  const singleHostMachineId = runtime?.source.kind === 'host' && runtime.machines.length === 1 ? runtime.machines[0]! : null;
  const machineOnline = useServerScopedMachine(props.serverId, singleHostMachineId, readDeploymentMachineOnline);
  const machineOfflineSinceMs = useServerScopedMachine(props.serverId, singleHostMachineId, readDeploymentMachineOfflineSinceMs);
  const machineLabel = useServerScopedMachineLabel(props.serverId, singleHostMachineId);
  const activeId = runtime?.activeDeploymentId ?? null;
  const receipt = useReceiptRead(
    controller,
    props.environmentId,
    activeId,
    demand,
  );
  const active = useDeploymentReceiptWithContext(receipt, environment, history);
  const activeValue = active.snapshot.value;
  const activeReceipt = activeValue?.content ? activeValue : null;
  const [openLogId, setOpenLogId] = React.useState<string | null>(null);
  const activeReceiptId = activeReceipt?.deployment.id ?? null;
  const toggleReceiptLog = React.useCallback(() => {
    setOpenLogId(id => id === activeReceiptId ? null : activeReceiptId);
  }, [activeReceiptId]);
  const domains = useDeploymentEnvironmentDomains(
    controller,
    props.environmentId,
    demand,
  );
  const review = { pendingId: null, request: props.onApprovalRequested ?? NO_APPROVAL, open: NO_OPEN };
  const domainCheck = useDeploymentChangePress(review, () => { void domains.refresh(); });
  // A redeploy's card watches the deploy its press admits (R10 D3): an attempt that had already settled when History first
  // answered after the press (the deploy before it) is not it, so the hand-off holds its queued card instead of flashing
  // that deploy's receipt. The host keeps that first answer, so a remounted card never takes the new deploy for it.
  const first = history.result.items[0] ?? null;
  const historyRead = history.result.status === 'ready' || history.result.status === 'empty';
  const { earlier, deploymentId } = props;
  const earlierId = earlier ? earlier.id : null;
  const firstSettledId = first && !isDeploymentAttemptGoing(first.state) ? first.id : null;
  React.useEffect(() => {
    if (!deploymentId && earlier && earlier.id === undefined && historyRead) earlier.onRead(firstSettledId);
  }, [deploymentId, earlier, historyRead, firstSettledId]);
  const historyAttempt = deploymentId
    ? history.result.items.find(item => item.id === deploymentId) ?? null
    : earlierId !== undefined && first !== null && first.id !== earlierId ? first : null;
  const runningRead = useReceiptRead(controller, props.environmentId,
    historyAttempt && !isDeploymentAttemptGoing(historyAttempt.state) ? null : deploymentId ?? historyAttempt?.id ?? null,
    demand);
  const runningReceipt = runningRead.snapshot.value;
  const latest = React.useMemo(() => {
    if (!deploymentId || runningReceipt?.deployment.id !== deploymentId
      || (historyAttempt && historyAttempt.revision >= runningReceipt.deployment.revision)) return historyAttempt;
    return runningReceipt.content !== null
      ? projectOpenedDeploymentHistoryEntryV1(runningReceipt, deploymentStateLabel(runningReceipt.deployment.state))
      : { ...runningReceipt.deployment, source: null, failure: null, steps: [] };
  }, [deploymentId, historyAttempt, runningReceipt]);
  const failedRead = deploymentId && !props.answerLost && latest === null && runningRead.snapshot.status === 'unavailable'
    && (history.result.status === 'unavailable' || history.result.status === 'denied') ? history.result : null;
  const running = latest === null || isDeploymentAttemptGoing(latest.state);
  // The latest attempt decides the phase: still going, failed, canceled, or settled (then the serving receipt names the
  // address). A canceled first deploy serves nothing, so it never reads as Serving now (R6 D12).
  // Offline mid-run stays in the in-sheet running card with the offline state line instead of the outcome-unknown banner (f-e6).
  const offlineMidRun = !props.platformTitle && machineOnline === false
    && (latest === null || isDeploymentAttemptGoing(latest.state) || latest.state === 'outcome_unknown');
  const phase: DeploymentFirstDeployPhase =
    latest?.state === 'failed' ? 'failed' : latest?.state === 'cancelled' ? 'cancelled'
      : latest === null && props.answerLost ? 'unconfirmed'
      : offlineMidRun ? 'deploying'
      : latest?.state === 'outcome_unknown' ? props.answering ? 'deploying' : 'unconfirmed' : running ? 'deploying' : 'live';
  // A canceled redeploy leaves the earlier deploy serving: it keeps its receipt and address (R8 D2).
  const serving = firstDeployCardServes({ phase, latestId: latest?.id ?? null, activeId, activeReceipt: activeReceipt !== null });
  const liveAddress =
    serving && activeReceipt
      ? resolveDeploymentLiveAddress(activeReceipt, domains.result.items, true)
      : null;
  const liveUrl = liveAddress?.url ?? null;
  const { onPhase } = props;
  const admitted = latest !== null;
  React.useEffect(() => {
    if (admitted || phase === 'unconfirmed') onPhase(phase, liveUrl ? formatDeploymentLiveAddress(liveUrl) : null);
  }, [onPhase, admitted, phase, liveUrl]);
  const cancellation = useDeploymentCancellation({
    receipt: runningReceipt?.content ? runningReceipt : null, environment: detail,
    cancel: props.cancel ?? null,
    // The wizard has no approval inbox of its own: a Stop that needs approval goes to the host's request.
    review,
    onOpenReceipt: props.onOpenEnvironment,
  });
  const cancel = cancellation.canCancel && !cancellation.cancelRequested ? {
    label: t('common.cancel'),
    testID: 'newApp.deploy.live.cancel',
    onPress: cancellation.pressCancel,
  } : null;
  const { subject } = props;
  // Who builds it is the running receipt's own record once the upload says where it was built (R10 D2: Vercel builds a
  // Vercel upload); before that, a redeploy's serving upload says where this platform builds; else what Setup named.
  const builtReceipt = runningReceipt?.content?.platform?.observation.uploadProvenance ? runningReceipt
    : activeReceipt?.content.platform?.observation.uploadProvenance ? activeReceipt : null;
  const recordedBuilder = useDeploymentReceiptBuilderName(builtReceipt, props.serverId, props.platformTitle);
  // A platform release is built, never run, by whoever built it: "NLDW6 builds main", "Vercel builds main".
  const builder = recordedBuilder ? { name: recordedBuilder.name, machine: false } : subject.builder;
  const servingMachineName = machineLabel ?? subject.builder?.name ?? t('projects.deployments.aMachine');
  const platformObs = runningReceipt?.content?.platform?.observation;
  const isProviderBuild = Boolean(
    phase === 'deploying'
    && props.platformTitle
    && platformObs?.providerDeploymentId
    && platformObs.uploadProvenance?.build.location !== 'controller',
  );
  const derivedRunCaption = ((): DeploymentCardRun['caption'] => {
    if (phase === 'cancelled' && !serving) {
      return props.framedInModal ? null : { text: t('projects.deployments.nothingChanged') };
    }
    if (phase !== 'deploying') return null;
    if (isProviderBuild && props.platformTitle) {
      const providerUrl = platformObs?.urls?.[0] ?? null;
      return {
        // Only a platform that reads the repository itself deploys again on a push.
        text: subject.what && runningReceipt?.content?.sourceMethod !== 'upload'
          ? t('projects.deployments.receipt.providerBuildCaption', { platform: props.platformTitle, branch: subject.what })
          : t('newApp.deploy.liveProviderBuildCaption', { platform: props.platformTitle }),
        ...(providerUrl ? {
          trailing: (
            <TextLinkButton
              testID="newApp.deploy.live.openProvider"
              tone="quiet"
              size="meta"
              label={t('projects.deployments.receipt.openOnPlatform', { platform: props.platformTitle })}
              onPress={() => {
                void requestOpenExternalUrl(providerUrl, {
                  serverId: props.serverId,
                  expectedAccountId: props.accountId,
                });
              }}
            />
          ),
        } : {}),
      };
    }
    // No Machine controls this Environment: the Home itself sends its platform deploys (f-e8).
    if (props.platformTitle && detail?.environment.controllerMachineId === null) {
      return { text: t('newApp.deploy.liveHomeCaption', { home: readHomeSentenceName(props.serverId) }) };
    }
    if (!runningReceipt?.content?.platform && machineOnline === false) {
      return {
        leading: <StatusDot color={theme.colors.text.tertiary} size={6} />,
        text: t('projects.deployments.receipt.machineOfflineWaiting', { machine: servingMachineName }),
        ...(machineOfflineSinceMs !== null ? {
          trailing: (
            <Text variant="meta" style={{ color: theme.colors.text.tertiary }} testID="newApp.deploy.live.offlineSince">
              {t('projects.deployments.receipt.sinceTime', { time: formatDeploymentClockTime(machineOfflineSinceMs) })}
            </Text>
          ),
        } : {}),
      };
    }
    return null;
  })();
  const effectiveRunCaption = props.runCaption ?? derivedRunCaption;
  const framed = props.framedInModal === true;
  const failure = latest?.failure;
  const interruptedBuild = phase === 'failed' && failure?.phase === 'build'
    && readDeploymentFailureRecoverySentencesV1(failure.code, failure).action?.id === 'preparation_connection_lost';
  const latestFacts = latest ? readOpenedDeploymentHistoryReceiptFactsV1(latest) : null;
  const run = ((): DeploymentCardRun | null => {
    if (phase === 'live' || !controller) return null;
    if (phase === 'cancelled' && serving) return null;
    const kind = phase === 'deploying' ? 'running' : phase;
    const words = kind === 'cancelled'
      ? {
          title: t('projects.deployments.deployCanceledLine'),
          // The Environment is what stays, as every other stop names it.
          lead: t('projects.deployments.deployCanceledBody', { name: subject.environmentTitle }),
        }
      : kind === 'unconfirmed'
        ? { title: deploymentStateLabel('outcome_unknown'), lead: deploymentStateNotice('outcome_unknown', latest?.failure ?? null)?.text ?? null }
        : deploymentCardRunWords(latest, kind, latest?.failure ?? null);
    // Running, the card is about the app Setup named, and its facts line says who builds which branch at which commit
    // (lab dt10: "Deploying storefront" / "Cloudflare builds main at 7f3e2b1"); History's revision title is the fallback.
    const version = latest?.source ? deploymentRevisionLabel(latest.source) : null;
    const runningWords = kind === 'running' ? {
      title: subject.appName ? t('newApp.deploy.liveDeploying', { name: subject.appName }) : words.title,
      lead: builder && subject.what ? t(builder.machine ? 'newApp.deploy.liveMachineDeploys' : 'newApp.deploy.livePlatformBuilds',
        { builder: builder.name, what: subject.what, version }) : words.lead,
    } : kind === 'failed' && framed && subject.appName && latest?.operation === 'deploy' ? {
      title: t('projects.deployments.receipt.couldntDeployApp', { app: subject.appName }), lead: words.lead,
    } : words;
    // The history attempt carries its steps once recorded; until then the running receipt's own steps (a Machine build's
    // Clone and Build) show, or the 4-step platform strip for a provider-side build (f-e7).
    const runningSteps = runningReceipt?.content?.steps;
    const providerBuildSteps: readonly DeploymentStepV1[] = isProviderBuild && props.platformTitle
      ? [
          { id: 'push', label: t('projects.deployments.receipt.platformStepPush'), state: 'succeeded' },
          { id: 'build', label: t('projects.deployments.receipt.platformStepBuildOn', { platform: props.platformTitle }), state: 'running' },
          { id: 'promote', label: t('projects.deployments.receipt.platformStepPromote'), state: 'pending' },
          { id: 'route', label: t('projects.deployments.receipt.platformStepRoute'), state: 'pending' },
        ]
      : NO_STEPS;
    const rawSteps = latest?.steps?.length
      ? latest.steps
      : kind === 'running' && runningSteps?.length
        ? runningSteps
        : kind === 'running' && providerBuildSteps.length
          ? providerBuildSteps
          : NO_STEPS;
    const steps = kind === 'cancelled' ? normalizeCancelledSteps(rawSteps) : rawSteps;
    const band = (placement: StyleProp<ViewStyle>) =>
      latest ? (
        <DeploymentReceiptLogBand
          testID="newApp.deploy.live.log"
          serverId={props.serverId}
          controller={controller}
          environmentId={props.environmentId}
          deploymentId={latest.id}
          demand={demand}
          running={kind === 'running'}
          facts={latestFacts}
          readLogs={readLogs}
          lines={RUN_LOG_LINES}
          logLineStart={props.logLineStart}
          style={placement}
        />
      ) : null;
    return {
      kind,
      title: runningWords.title,
      lead: interruptedBuild && runningWords.lead ? `${runningWords.lead} ${t('projects.deployments.nothingChanged')}` : runningWords.lead,
      steps,
      startedAtMs: kind === 'running' ? (latest?.startedAtMs ?? null) : null,
      ...(kind === 'cancelled' ? { dimmed: true } : {}),
      ...(effectiveRunCaption ? { caption: effectiveRunCaption } : {}),
      band,
      action: kind === 'running' && !framed ? cancel : null,
    };
  })();
  // A canceled redeploy leaves the earlier deploy serving: the head (or, unframed, the line) says both.
  const servingVersion = phase === 'cancelled' && serving
    ? history.result.items.find(item => item.id === activeId)?.source : undefined;
  const stillServing = servingVersion ? t('projects.deployments.deployCanceledServing', { version: deploymentRevisionLabel(servingVersion) }) : null;
  // Framed, the run's header is the sheet's head (UI-FIDELITY-R4 R4-3) and its Cancel the footer's (R6-LIVE N1); the card
  // keeps its steps and log.
  const canceledServing = phase === 'cancelled' && serving;
  const headTitle = !framed ? null : failedRead ? subject.appName ?? subject.environmentTitle
    : run ? run.title : canceledServing ? t('projects.deployments.deployCanceledLine') : null;
  const headLead = !framed || failedRead ? null : run ? run.lead ?? null : canceledServing ? stillServing : null;
  const { onFramedHead } = props;
  const canceling = cancellation.press.running || cancellation.cancelRequested;
  // A deploy that can no longer stop isn't offered the press again; another refusal can be tried again.
  const tooLate = cancellation.cancelRefusal?.code === 'deployment_cancel_too_late';
  const cancelDisabled = !canceling && (!cancellation.canCancel || cancellation.press.reviewPending || tooLate);
  const offersCancel = phase === 'deploying' && !failedRead;
  const pressCancel = useEventCallback(cancellation.pressCancel);
  React.useEffect(() => {
    onFramedHead?.(headTitle === null ? null : { title: headTitle, lead: headLead,
      ...(interruptedBuild ? { canRetry: true as const } : {}),
      cancel: offersCancel ? { busy: canceling, disabled: cancelDisabled, press: pressCancel } : null });
  }, [onFramedHead, headTitle, headLead, interruptedBuild, offersCancel, canceling, cancelDisabled, pressCancel]);
  if (failedRead) {
    return <DeploymentTabState
      result={failedRead.status === 'unavailable' ? {
        ...failedRead,
        retry: async () => { await Promise.all([failedRead.retry(), runningRead.refresh()]); },
      } : failedRead}
      testID="newApp.deploy.live.read"
      errorTitle={t('projects.deployments.historyErrorTitle')}
      emptyTitle={t('projects.deployments.historyEmpty')}
    />;
  }
  if (phase === 'unconfirmed' && !framed) {
    // Happier lost the deploy's outcome (a Cancel the provider never confirmed): said as its receipt says it, never as
    // Serving now (R6 D12).
    return <SurfaceStateCard testID="newApp.deploy.live.unconfirmed" size="line" kind="warning"
      title={deploymentStateLabel('outcome_unknown')}
      reason={deploymentStateNotice('outcome_unknown', latest?.failure ?? null)?.text} />;
  }
  // The person's own Cancel says canceled. A first deploy leaves nothing serving and keeps the dimmed step strip and
  // stop log inside the card (f-e3); a redeploy leaves the earlier deploy serving under the stop line (R5 E7, R8 D2).
  const cancelledLine = canceledServing ? (
    <SurfaceStateCard testID="newApp.deploy.live.cancelled" size="line" kind="empty" iconName="stop-circle"
      title={t('projects.deployments.deployCanceledLine')} reason={stillServing} />
  ) : null;
  const healthWarming = Boolean(
    serving
    && liveUrl
    && detail?.healthAggregate
    && (
      deploymentEnvironmentHealthKind(detail.healthAggregate) === 'unknown'
      || (detail.healthAggregate.status === 'degraded' && detail.healthAggregate.down === 0 && detail.healthAggregate.unknown > 0)
    ),
  );
  const pendingDomain = serving && activeReceipt
    ? domains.result.items.find((item) => {
        if (!isDeploymentDomainAttachedV1(item.domain, { runtimeTargetLinkId: activeReceipt.deployment.targetLinkId })) return false;
        const domainUrl = readDeploymentDomainServingUrlV1(item.content);
        if (!domainUrl || domainUrl === liveUrl) return false;
        const dns = projectDeploymentDomainDnsReadinessV1(item.domain.dnsHealth);
        return dns.state === 'missing' || item.domain.state === 'pending' || item.domain.state === 'applying';
      }) ?? null
    : null;
  const pendingAddress = ((): React.ComponentProps<typeof DeploymentServingReceipt>['pendingAddress'] => {
    if (!pendingDomain) return null;
    const pendingUrl = readDeploymentDomainServingUrlV1(pendingDomain.content);
    if (!pendingUrl) return null;
    return {
      text: formatDeploymentLiveAddress(pendingUrl),
      status: t('projects.deployments.receipt.dnsPending'),
      hint: t('newApp.deploy.liveDnsCnameHint'),
      action: detail && verifyDomain ? {
        label: t('projects.deployments.domainCheckAgain'),
        testID: 'newApp.deploy.live.checkAgain',
        loading: domainCheck.running,
        onPress: () => {
          void domainCheck.press(() => verifyDomain(domainOperands(detail.environment.id, detail.environment.revision, pendingDomain.domain)));
        },
      } : null,
    };
  })();
  const cardAddress = ((): React.ComponentProps<typeof DeploymentServingReceipt>['address'] => {
    if (liveUrl) {
      return {
        text: formatDeploymentLiveAddress(liveUrl),
        ...(healthWarming ? {
          leading: <ActivityIndicator size="small" color={theme.colors.text.primary} testID="newApp.deploy.live.warmingSpinner" />,
          statusNote: t('newApp.deploy.liveAnswersSoon'),
        } : {}),
        attention: null,
        actions: (
          <DeploymentLiveAddressActions
            url={liveUrl}
            serverId={props.serverId}
            accountId={props.accountId}
            testIDPrefix="newApp.deploy.live"
            openEmphasis="secondary"
          />
        ),
      };
    }
    return null;
  })();
  const receiptCard = (
    <DeploymentServingReceipt
      receipt={activeReceipt}
      still={false}
      address={cardAddress}
      noAddress={serving && !activeReceipt?.content.platform ? {
        machine: servingMachineName,
        healthy: deploymentEnvironmentHealthKind(detail?.healthAggregate) === 'up',
        onAddAddress: props.onAddAddress ?? props.onOpenEnvironment,
        testIDPrefix: 'newApp.deploy.live',
      } : null}
      pendingAddress={pendingAddress}
      byYou={
        activeReceipt
          ? deploymentActorIsViewer(activeReceipt.facts.actor, props.accountId)
          : true
      }
      phone={props.phone}
      run={run}
      platformTitle={props.platformTitle}
      serverId={props.serverId}
      framedInModal={props.framedInModal}
      footerLogOutlet={props.footerLogOutlet}
      onOpenReceipt={props.onOpenEnvironment}
      logDisclosure={serving && activeReceipt?.facts.logs.length ? {
        expanded: openLogId === activeReceipt.deployment.id,
        onPress: toggleReceiptLog,
        content: <DeploymentStepLogs key={activeReceipt.deployment.id} testID="newApp.deploy.live.receiptLog"
          title={t('projects.deployments.deployLog')} machineName={subject.builder?.name ?? '—'}
          machineNames={NO_MACHINE_NAMES} machineId={undefined} steps={NO_STEPS} facts={activeReceipt.facts}
          running={false} serverId={props.serverId} readLogs={readLogs} fileStem={activeReceipt.deployment.id} />,
      } : undefined}
    />
  );
  const domainOutcome = domainCheck.outcome ? (
    <DeployOutcomeBanner controller={domainCheck.banner} machine={singleHostMachineId ? servingMachineName : null} copy="domain" />
  ) : null;
  if (framed) {
    // A refused or late Cancel is said where the deploy goes on, with the reason its owner recorded (R6-LIVE D-1).
    const { cancelRefusal } = cancellation;
    const refusedWhy = cancelRefusal ? readDeploymentRefusalRecovery(cancelRefusal.code, cancelRefusal.failure?.details, undefined,
      undefined, { failureCause: cancelRefusal.failure?.failureCause })?.remedy
      ?? (cancelRefusal.failure ? presentActionFailureOutcome(cancelRefusal.failure, 'deployment').reason : null) : null;
    // A run that stopped before it recorded a step or a log has nothing to box: the head says it all.
    const empty = run !== null && run.kind !== 'running' && run.steps.length === 0 && !latestFacts?.logs.length;
    // One host in every phase, so the steps and the log stay mounted while the deploy goes from running to its end.
    return (
      <View testID={phase === 'cancelled' ? 'newApp.deploy.live.cancelled' : phase === 'unconfirmed' ? 'newApp.deploy.live.unconfirmed' : undefined}
        style={{ gap: theme.space.s12 }}>
        {empty ? null : receiptCard}
        {domainOutcome}
        {phase === 'deploying' && cancelRefusal ? (
          <SurfaceStateCard testID="newApp.deploy.live.cancelRefused" size="line" kind="error" accessibilitySemantics="alert"
            title={t('projects.deployments.cancelFailedTitle')} reason={refusedWhy} diagnosticCode={cancelRefusal.code} />
        ) : null}
      </View>
    );
  }
  if (phase === 'cancelled' && !serving) {
    return <View testID="newApp.deploy.live.cancelled">{receiptCard}</View>;
  }
  // The hand-off unboxes a canceled card (its stop line); the receipt that still serves keeps a sheet of its own.
  return (
    <>
      {cancelledLine ? <>{cancelledLine}<ItemGroup header="none">{receiptCard}</ItemGroup></> : receiptCard}
      {domainOutcome}
    </>
  );
}
