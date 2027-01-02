import * as React from 'react';
import { View } from 'react-native';
import type { DeploymentReadControllerV1 } from '@happier-dev/deployments';
import { isDeploymentProductionPromotionPairV1, type DeploymentEnvironmentCollectionV1 } from '@happier-dev/deployments/contracts/v1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { t } from '@/text';

import type { createDeploymentActions } from './deploymentActions';
import { useDeploymentPress } from './deploymentActionOutcome';
import { deploymentSheetStyles, showDeploymentSheet } from './deploymentSheet';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { DeploymentEnvironmentChooser } from './DeploymentEnvironmentCollection';
import { DeployOutcomeBanner, type DeploymentReviewHandle } from './DeploymentEnvironmentDetail';
import { deploymentEnvironmentRoute } from './deploymentNavigation';
import { useDeploymentPromotionBindingGaps } from './useDeploymentPromotionBindingGaps';
import { DeploymentReviewPreview } from './DeploymentReviewPreview';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';

/** The destination a person chose: the receipt keeps it so Promote reopens on it after they add what it lacks. */
export type DeploymentPromotionDestination = Readonly<{ environmentId: string; projectSourceId: string; title: string }>;
/** The open sheet is the presented surface that demands the selected pair's records. */
const SHEET_DEMAND = { mounted: true, visible: true, focused: true } as const;

export type DeploymentPromotionSheetInput = Readonly<{
  controller: DeploymentReadControllerV1;
  lifetime?: ServerAccountScopeLifetime | null;
  serverId: string;
  sourceEnvironmentId: string;
  sourceDeploymentId: string;
  target: Readonly<{ kind: 'ownServer' } | { kind: 'platform'; consequence: string | null }>;
  production?: Readonly<{ source: Parameters<typeof isDeploymentProductionPromotionPairV1>[0] & { purpose: string };
    create?: (onCreated: (environmentId: string) => void) => void }>;
  name: string;
  version: string;
  /** The version came from a folder: only the files its computer kept can be promoted. */
  sourceIsFolder?: boolean;
  promote: ReturnType<typeof createDeploymentActions>['promote'];
  review: DeploymentReviewHandle;
  onOpenReceipt: (environmentId: string, deploymentId: string) => void;
  /** The destination chosen the last time Promote was open from this receipt. */
  initialDestination?: DeploymentPromotionDestination | null;
  onChooseDestination?: (destination: DeploymentPromotionDestination) => void;
}>;

/** Only this opened chooser demands a destination collection page. */
function DeploymentPromotionSheet(props: DeploymentPromotionSheetInput & CustomModalInjectedProps) {
  const [chosen, setChosen] = React.useState<DeploymentPromotionDestination | null>(props.initialDestination ?? null);
  const destination = chosen?.environmentId ?? null;
  const { onChooseDestination } = props;
  const selectDestination = React.useCallback((row: DeploymentEnvironmentCollectionV1['items'][number]) => {
    const next = { environmentId: row.environment.id, projectSourceId: row.environment.projectSourceId, title: row.title };
    setChosen(next);
    onChooseDestination?.(next);
  }, [onChooseDestination]);
  const { onClose, review, onOpenReceipt } = props;
  const activeReview = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => activeReview.current?.abort(), []);
  const cancel = () => {
    activeReview.current?.abort();
    onClose();
  };
  const router = useRouter();
  // Advisory (SOS-GAP-PREFLIGHT #3): the promotion's own admission still decides; this only says what is missing.
  const gaps = useDeploymentPromotionBindingGaps(props.controller, props.sourceEnvironmentId, destination, SHEET_DEMAND);
  const openDestinationVariables = () => {
    if (!chosen) return;
    onClose();
    router.push(deploymentEnvironmentRoute({ serverId: props.serverId, projectSourceId: chosen.projectSourceId,
      environmentId: chosen.environmentId, tab: 'variables' }) as never);
  };
  const press = useDeploymentPress({
    pendingId: review.pendingId,
    request: (artifactId) => {
      onClose();
      review.request(artifactId);
    },
    openRecovery: (destination, at) => {
      if (destination === 'settings' && chosen) {
        onClose();
        router.push(deploymentEnvironmentRoute({ serverId: props.serverId, projectSourceId: chosen.projectSourceId,
          environmentId: chosen.environmentId, tab: 'settings', section: 'servers-build' }) as never);
      } else {
        review.openRecovery?.(destination, at);
      }
    },
  }, (deploymentId) => {
    if (destination) {
      onClose();
      onOpenReceipt(destination, deploymentId);
    }
  });
  const production = props.production;
  const isDestination = ({ environment }: DeploymentEnvironmentCollectionV1['items'][number]) =>
    environment.capabilities.deploy && (production
      ? isDeploymentProductionPromotionPairV1(production.source, environment)
      : environment.protection === 'nonProduction' && environment.id !== props.sourceEnvironmentId && environment.capabilities.manage);
  const create = production?.create;
  const createProduction = production && create ? {
    label: t('projects.deployments.promotion.createProduction'),
    onPress: () => {
      onClose();
      create(environmentId => showDeploymentPromotionSheet({ ...props, initialDestination: {
        environmentId, projectSourceId: production.source.projectSourceId, title: t('projects.deployments.production'),
      } }));
    },
  } : undefined;
  const busy = press.running || press.reviewPending;
  // Own servers offer a separately reviewed rebuild only when the exact images cannot reach the destination,
  // which happens for a Production destination.
  const [artifact, setArtifact] = React.useState<'image' | 'rebuild'>('image');
  const request = (choice: 'image' | 'rebuild') => {
    if (!destination || busy) return;
    const operation = new AbortController();
    activeReview.current = operation;
    setArtifact(choice);
    void press.press(() => props.promote({ environmentId: destination, sourceEnvironmentId: props.sourceEnvironmentId,
      sourceDeploymentId: props.sourceDeploymentId, artifact: choice }, { signal: operation.signal }), { signal: operation.signal, controlKey: destination,
        ...(props.sourceIsFolder ? { request: { retainedFolder: true } } : {}) });
  };
  const target = props.target;
  const ownServer = target.kind === 'ownServer';
  const isSelectedPress = destination !== null && press.isLastPress(destination);
  const outcome = isSelectedPress ? press.outcome : null;
  const exactImageUnavailable = ownServer && artifact === 'image' && outcome?.kind === 'refused'
    && outcome.code === 'rollback_image_unavailable';
  // Once the images can't arrive, the main button rebuilds; the explanation stays while that request runs.
  const offerRebuild = exactImageUnavailable || (ownServer && artifact === 'rebuild' && isSelectedPress && press.running);
  const confirm = () => request(offerRebuild ? 'rebuild' : 'image');
  // What the promotion carries is one sentence of the lead, not a bordered row without a control (R13 leftover).
  const effect = ownServer ? t('projects.deployments.promotion.imageBody') : target.consequence ?? null;
  const onCancel = useEventCallback(cancel);
  const onConfirm = useEventCallback(confirm);
  const confirmDisabled = busy || destination === null;
  const footer = React.useMemo(() => (
    <ModalCardFooterActions cancel={{ onPress: onCancel, testID: 'project-deployments.promote.cancel' }}>
      <RoundButton testID={offerRebuild ? 'project-deployments.promote.rebuild.confirm' : 'project-deployments.promote.confirm'}
        title={t(offerRebuild ? 'projects.deployments.receipt.rebuildAction' : 'projects.deployments.promotion.review')}
        disabled={confirmDisabled} loading={press.running} onPress={onConfirm} />
    </ModalCardFooterActions>
  ), [onCancel, offerRebuild, confirmDisabled, press.running, onConfirm]);
  const { setChrome } = props;
  const chrome = React.useMemo(() => ({ kind: 'card' as const, footer }), [footer]);
  useModalCardChrome(setChrome, chrome);
  React.useEffect(() => () => setChrome?.(null), [setChrome]);
  return (
    <ListPresentationProvider value="page" pageInsets="contained">
      <View testID="project-deployments.promote" style={deploymentSheetStyles.body}>
        <Text style={deploymentSheetStyles.lead}>{t('projects.deployments.promotion.lead', { name: props.name, version: props.version })}
          {effect ? <Text testID="project-deployments.promote.effect">{` ${effect}`}</Text> : null}</Text>
        {/* Going to Production: the source's address and health first, from the Environment's own owners (U9). */}
        {production ? <DeploymentReviewPreview
          controller={props.controller} environmentId={props.sourceEnvironmentId} deploymentId={props.sourceDeploymentId} demand={SHEET_DEMAND}
          onOpenAddress={(url) => { void requestOpenExternalUrl(url, { serverId: props.serverId, expectedAccountId: props.controller.scope.accountId }); }} />
          : null}
        <DeploymentEnvironmentChooser controller={props.controller} lifetime={props.lifetime} testID="project-deployments.promote.destination"
          title={t('projects.deployments.promotion.destination')} eligible={isDestination}
          selectedId={destination} onSelect={selectDestination} disabled={busy}
          loadFailedTitle={t('projects.deployments.promotion.loadFailed')}
          emptyTitle={t(production ? 'projects.deployments.promotion.emptyProduction' : 'projects.deployments.promotion.emptyTitle')}
          // Without Production, its create is the one way on: the line says only that, beside it (R13 leftover).
          emptyBody={createProduction ? undefined : t('projects.deployments.promotion.emptyBody')} emptyAction={createProduction} />
        {chosen && gaps.result.status === 'ready' && gaps.result.gaps.length > 0 ? <AttentionBanner
          testID="project-deployments.promote.missingVariables" tone="warning"
          title={gaps.result.gaps.length === 1
            ? t('projects.deployments.promotion.missingOne', { destination: chosen.title, name: gaps.result.gaps[0]!.name })
            : t('projects.deployments.promotion.missingMany', { destination: chosen.title, count: gaps.result.gaps.length })}
          description={t(gaps.result.gaps.length === 1 ? 'projects.deployments.promotion.missingBodyOne'
            : 'projects.deployments.promotion.missingBodyMany', { source: props.name, destination: chosen.title })}
          points={gaps.result.gaps.length === 1 ? undefined : gaps.result.gaps.map(gap => [{ code: gap.name }, ' · ',
            t(gap.phase === 'build' ? 'projects.deployments.phaseBuild' : 'projects.deployments.phaseRuntime')])}
          action={{ label: t('projects.deployments.promotion.missingAdd', { destination: chosen.title }),
            onPress: openDestinationVariables }} />
          : chosen && gaps.result.status === 'unavailable' ? <SurfaceStateCard testID="project-deployments.promote.compareFailed"
          size="line" kind="unavailable" title={t('projects.deployments.promotion.compareFailed', { destination: chosen.title })}
          diagnosticCode={gaps.result.reason}
          action={gaps.result.retryable ? { label: t('common.retry'), onPress: () => { void gaps.retry(); } } : undefined} />
          : null}
        {offerRebuild ? <SurfaceStateCard testID="project-deployments.promote.rebuild" size="line" kind="error"
          title={t('projects.deployments.receipt.rebuildTitle')} reason={t('projects.deployments.receipt.rebuildBody')} />
          : outcome?.kind === 'refused'
            ? <DeployOutcomeBanner controller={press.banner} machine={null} copy="promote" placement="inline" />
            : null}
        {outcome?.kind === 'started' ? <SurfaceStateCard size="line" kind="empty"
          title={t('projects.deployments.deployStartedTitle')} reason={t('projects.deployments.deployStartedBody')} /> : null}
        {setChrome ? null : footer}
      </View>
    </ListPresentationProvider>
  );
}

export function showDeploymentPromotionSheet(input: DeploymentPromotionSheetInput): void {
  // Opened as "Deploy to Production", the sheet keeps the menu's words (R13 leftover).
  showDeploymentSheet({ component: DeploymentPromotionSheet, props: input,
    title: t(input.production ? 'projects.deployments.menuDeployProduction' : 'projects.deployments.promotion.title'),
    testID: 'project-deployments.promote.modal', closeOnBackdrop: false });
}
