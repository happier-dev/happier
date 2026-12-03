import * as React from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import type { DeploymentStepV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentReadControllerV1, DeploymentReadDemandV1 } from '@happier-dev/deployments';
import { readOpenedDeploymentHistoryReceiptFactsV1 } from '@happier-dev/deployments';

import { t } from '@/text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';

import {
  DeploymentServingReceipt,
  type DeploymentCardRun,
} from './DeploymentServingReceipt';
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
  deploymentRevisionLabel,
  deploymentStateLabel,
  deploymentStateNotice,
} from './deploymentPresentation';
import { useDeploymentPresentationDemand } from './useDeploymentPresentationDemand';
import { useDeploymentProjectRoute } from './useDeploymentProject';
import { useDeploymentCancellation } from './useDeploymentCancellation';
import { useDeploymentReceiptBuilderName } from './DeploymentUploadProvenance';
import type { createDeploymentActions } from './deploymentActions';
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
  /**
   * The host just pressed Deploy on an Environment that already has deploys (Use <Environment>): the settled attempt History
   * first answered with is the earlier deploy, not this one. The host holds it (`undefined` until read) across remounts.
   */
  earlier?: Readonly<{ id: string | null | undefined; onRead: (id: string | null) => void }>;
  /** The running deploy's Stop, as the receipt offers it (lab dt10 "Cancel"); approvals go to the host. */
  onApprovalRequested?: (artifactId: string) => void;
  /** Optional .rcard .cap4 caption band (machine offline f-e6, provider build f-e7, Happier Cloud f-e8 AO seam). */
  runCaption?: DeploymentCardRun['caption'];
}>;

export function DeploymentFirstDeployCard(props: FirstDeployCardProps & Readonly<{ projectSourceId: string }>) {
  const presentation = useDeploymentPresentationDemand(true);
  const { controller, demand, actions } = useDeploymentProjectRoute(props.serverId, props.projectSourceId, presentation);
  return <DeploymentFirstDeployCardView {...props} controller={controller} demand={demand} readLogs={actions?.readLogs ?? null}
    cancel={actions?.cancel ?? null} />;
}

/** The card over its reads; a specimen mounts it over the fixture read controller. */
export function DeploymentFirstDeployCardView(props: FirstDeployCardProps & Readonly<{
  controller: DeploymentReadControllerV1 | null;
  demand: DeploymentReadDemandV1;
  readLogs: DeploymentReadLogs | null;
  cancel?: ReturnType<typeof createDeploymentActions>['cancel'] | null;
}>) {
  const { controller, demand, readLogs } = props;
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
  const activeId = detail?.runtimeTargetLink?.activeDeploymentId ?? null;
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
  const domains = useDeploymentEnvironmentDomains(
    controller,
    props.environmentId,
    demand,
  );
  // A redeploy's card watches the deploy its press admits (R10 D3): an attempt that had already settled when History first
  // answered after the press (the deploy before it) is not it, so the hand-off holds its queued card instead of flashing
  // that deploy's receipt. The host keeps that first answer, so a remounted card never takes the new deploy for it.
  const first = history.result.items[0] ?? null;
  const historyRead = history.result.status !== 'loading';
  const { earlier } = props;
  const earlierId = earlier ? earlier.id : null;
  const firstSettledId = first && !isDeploymentAttemptGoing(first.state) ? first.id : null;
  React.useEffect(() => {
    if (earlier && earlier.id === undefined && historyRead) earlier.onRead(firstSettledId);
  }, [earlier, historyRead, firstSettledId]);
  const latest = earlierId !== undefined && first !== null && first.id !== earlierId ? first : null;
  const running = latest === null || isDeploymentAttemptGoing(latest.state);
  // The latest attempt decides the phase: still going, failed, canceled, or settled (then the serving receipt names the
  // address). A canceled first deploy serves nothing, so it never reads as Serving now (R6 D12).
  const phase: DeploymentFirstDeployPhase =
    latest?.state === 'failed' ? 'failed' : latest?.state === 'cancelled' ? 'cancelled'
      : latest?.state === 'outcome_unknown' ? 'unconfirmed' : running ? 'deploying' : 'live';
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
    if (admitted) onPhase(phase, liveUrl ? formatDeploymentLiveAddress(liveUrl) : null);
  }, [onPhase, admitted, phase, liveUrl]);
  // The running deploy's own receipt carries whether it can still stop; its one card action is Cancel (lab dt10).
  // Open environment stays in the dialog's footer in every phase, so it never moves between card and footer (R5 E3).
  const runningRead = useReceiptRead(controller, props.environmentId, phase === 'deploying' ? latest?.id ?? null : null, demand);
  const runningReceipt = runningRead.snapshot.value;
  const cancellation = useDeploymentCancellation({
    receipt: runningReceipt?.content ? runningReceipt : null,
    cancel: props.cancel ?? null,
    // The wizard has no approval inbox of its own: a Stop that needs approval goes to the host's request.
    review: { pendingId: null, request: props.onApprovalRequested ?? NO_APPROVAL, open: NO_OPEN },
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
  const run = ((): DeploymentCardRun | null => {
    if (phase === 'live' || phase === 'cancelled' || phase === 'unconfirmed' || !controller) return null;
    const kind = phase === 'failed' ? 'failed' : 'running';
    const words = deploymentCardRunWords(latest, kind, latest?.failure ?? null);
    // Running, the card is about the app Setup named, and its facts line says who builds which branch at which commit
    // (lab dt10: "Deploying storefront" / "Cloudflare builds main at 7f3e2b1"); History's revision title is the fallback.
    const version = latest?.source ? deploymentRevisionLabel(latest.source) : null;
    const runningWords = kind === 'running' ? {
      title: subject.appName ? t('newApp.deploy.liveDeploying', { name: subject.appName }) : words.title,
      lead: builder && subject.what ? t(builder.machine ? 'newApp.deploy.liveMachineDeploys' : 'newApp.deploy.livePlatformBuilds',
        { builder: builder.name, what: subject.what, version }) : words.lead,
    } : words;
    // The history attempt carries its steps once recorded; until then the running receipt's own steps (a Machine build's
    // Clone and Build) show, so an upload's tracks are never empty while its receipt has them.
    const runningSteps = runningReceipt?.content?.steps;
    const steps = latest?.steps?.length ? latest.steps : kind === 'running' && runningSteps?.length ? runningSteps : NO_STEPS;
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
          facts={readOpenedDeploymentHistoryReceiptFactsV1(latest)}
          readLogs={readLogs}
          lines={RUN_LOG_LINES}
          style={placement}
        />
      ) : null;
    return {
      kind,
      title: runningWords.title,
      lead: runningWords.lead,
      steps,
      startedAtMs: kind === 'running' ? (latest?.startedAtMs ?? null) : null,
      ...(props.runCaption ? { caption: props.runCaption } : {}),
      band,
      action: kind === 'running' ? cancel : null,
    };
  })();
  if (phase === 'unconfirmed') {
    // Happier lost the deploy's outcome (a Cancel the provider never confirmed): said as its receipt says it, never as
    // Serving now (R6 D12).
    return <SurfaceStateCard testID="newApp.deploy.live.unconfirmed" size="line" kind="warning"
      title={deploymentStateLabel('outcome_unknown')}
      reason={deploymentStateNotice('outcome_unknown', latest?.failure ?? null)?.text} />;
  }
  // The person's own Cancel says canceled. A first deploy leaves nothing serving and the Environment saved; a redeploy
  // leaves the earlier deploy serving, which stays on its receipt under the line (R5 E7, R8 D2).
  const servingVersion = phase === 'cancelled' && serving
    ? history.result.items.find(item => item.id === activeId)?.source : undefined;
  const cancelledLine = phase === 'cancelled' ? (
    <SurfaceStateCard testID="newApp.deploy.live.cancelled" size="line" kind="empty" iconName="stop-circle"
      title={t('projects.deployments.deployCanceledLine')}
      reason={!serving ? t('projects.deployments.deployCanceledBody', { name: subject.environmentTitle })
        : servingVersion ? t('projects.deployments.deployCanceledServing', { version: deploymentRevisionLabel(servingVersion) })
        : undefined} />
  ) : null;
  if (cancelledLine && !serving) return cancelledLine;
  const receiptCard = (
    <DeploymentServingReceipt
      receipt={activeReceipt}
      still={false}
      address={
        liveUrl
          ? {
              text: formatDeploymentLiveAddress(liveUrl),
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
            }
          : null
      }
      byYou={
        activeReceipt
          ? deploymentActorIsViewer(activeReceipt.facts.actor, props.accountId)
          : true
      }
      phone={props.phone}
      run={run}
      platformTitle={props.platformTitle}
      serverId={props.serverId}
      onOpenReceipt={props.onOpenEnvironment}
      logDisclosure={serving && activeReceipt?.facts.logs.length ? {
        expanded: openLogId === activeReceipt.deployment.id,
        onPress: () => setOpenLogId(id => id === activeReceipt.deployment.id ? null : activeReceipt.deployment.id),
        content: <DeploymentStepLogs key={activeReceipt.deployment.id} testID="newApp.deploy.live.receiptLog"
          title={t('projects.deployments.deployLog')} machineName={subject.builder?.name ?? '—'}
          machineNames={NO_MACHINE_NAMES} machineId={undefined} steps={NO_STEPS} facts={activeReceipt.facts}
          running={false} serverId={props.serverId} readLogs={readLogs} fileStem={activeReceipt.deployment.id} />,
      } : undefined}
    />
  );
  // The hand-off unboxes a canceled card (its stop line); the receipt that still serves keeps a sheet of its own.
  return cancelledLine ? <>{cancelledLine}<ItemGroup header="none">{receiptCard}</ItemGroup></> : receiptCard;
}
