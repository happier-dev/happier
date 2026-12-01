import * as React from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import type { DeploymentStepV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentReadControllerV1, DeploymentReadDemandV1 } from '@happier-dev/deployments';

import { t } from '@/text';

import {
  DeploymentServingReceipt,
  type DeploymentCardRun,
} from './DeploymentServingReceipt';
import { DeploymentReceiptLogBand } from './DeploymentStepLogs';
import type { DeploymentReadLogs } from './useDeploymentStepLog';
import { DeploymentLiveAddressActions } from './deploymentLiveAddress';
import {
  formatDeploymentLiveAddress,
  resolveDeploymentLiveAddress,
} from './deploymentLiveAddressFacts';
import {
  deploymentActorIsViewer,
  deploymentCardRunWords,
} from './deploymentPresentation';
import { useDeploymentPresentationDemand } from './useDeploymentPresentationDemand';
import { useDeploymentProjectRoute } from './useDeploymentProject';
import {
  useDeploymentEnvironment,
  useDeploymentEnvironmentDomains,
  useDeploymentHistory,
  useDeploymentReceiptWithContext,
  useReceiptRead,
} from './useDeploymentReads';

const NO_STEPS: readonly DeploymentStepV1[] = [];
const RUN_LOG_LINES = 6;
const ATTEMPTS_ONLY = { attemptsOnly: true } as const;

/** Where the first deploy stands: still going, stopped, or serving at its address. */
export type DeploymentFirstDeployPhase = 'deploying' | 'failed' | 'live';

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
  onOpenEnvironment: () => void;
  onPhase: (phase: DeploymentFirstDeployPhase, liveAddress: string | null) => void;
}>;

export function DeploymentFirstDeployCard(props: FirstDeployCardProps & Readonly<{ projectSourceId: string }>) {
  const presentation = useDeploymentPresentationDemand(true);
  const { controller, demand, actions } = useDeploymentProjectRoute(props.serverId, props.projectSourceId, presentation);
  return <DeploymentFirstDeployCardView {...props} controller={controller} demand={demand} readLogs={actions?.readLogs ?? null} />;
}

/** The card over its reads; a specimen mounts it over the fixture read controller. */
export function DeploymentFirstDeployCardView(props: FirstDeployCardProps & Readonly<{
  controller: DeploymentReadControllerV1 | null;
  demand: DeploymentReadDemandV1;
  readLogs: DeploymentReadLogs | null;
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
  const domains = useDeploymentEnvironmentDomains(
    controller,
    props.environmentId,
    demand,
  );
  const latest = history.result.items[0] ?? null;
  const running =
    latest === null || latest.state === 'queued' || latest.state === 'running';
  // The latest attempt decides the phase: still going, failed, or settled (then the serving receipt names the address).
  const phase: DeploymentFirstDeployPhase =
    latest?.state === 'failed' ? 'failed' : running ? 'deploying' : 'live';
  const liveAddress =
    phase === 'live' && activeReceipt
      ? resolveDeploymentLiveAddress(activeReceipt, domains.result.items, true)
      : null;
  const liveUrl = liveAddress?.url ?? null;
  const { onPhase } = props;
  const admitted = latest !== null;
  React.useEffect(() => {
    if (admitted) onPhase(phase, liveUrl ? formatDeploymentLiveAddress(liveUrl) : null);
  }, [onPhase, admitted, phase, liveUrl]);
  const open = {
    label: t('projects.deployments.openEnvironment'),
    testID: 'newApp.deploy.live.openEnvironment',
    onPress: props.onOpenEnvironment,
  };
  const run = ((): DeploymentCardRun | null => {
    if (phase === 'live' || !controller) return null;
    const kind = phase === 'failed' ? 'failed' : 'running';
    const words = deploymentCardRunWords(latest, kind, latest?.failure ?? null);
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
          readLogs={readLogs}
          lines={RUN_LOG_LINES}
          style={placement}
        />
      ) : null;
    return {
      kind,
      title: words.title,
      lead: words.lead,
      steps: latest?.steps ?? NO_STEPS,
      startedAtMs: kind === 'running' ? (latest?.startedAtMs ?? null) : null,
      band,
      action: open,
    };
  })();
  return (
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
      onOpenReceipt={props.onOpenEnvironment}
    />
  );
}
