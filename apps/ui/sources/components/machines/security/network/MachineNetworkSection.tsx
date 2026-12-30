import * as React from 'react';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierRadioMark } from '@happier-dev/plugin-ui/presentation';
import { accessProviderRefsEqualV1, isAccessProviderSelectionErrorCodeV1 } from '@happier-dev/protocol/plugins/contributions/accessProviders';
import {
  type AccessProviderRefV1,
  type AccessProviderSelectionV1,
  type MachinePrivateNetworkObservationV1} from '@happier-dev/protocol/plugins/contributions/accessProviders';
import {
  type MachineIngressCapabilityV1,
  type MachineReachabilityPostureV1,
} from '@happier-dev/protocol/machines/reachability/machineReachabilityPostureV1';
import { MachineReachabilityConfigureFailureDetailsV1Schema, type MachineReachabilityChangeV1, type MachineReachabilityPlanV1 } from '@happier-dev/protocol/machines/reachability/actionsV1';

import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { TailnetConnectionWarning } from '@/components/machines/TailnetConnectionWarning';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useWorkflowCardModal } from '@/components/workflows/run/useWorkflowCardModal';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { MachinePagePinned, MachinePagePinnedBarContext } from '@/components/machines/page/machinePagePinnedBar';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { usePopoverScrollSourceRef } from '@/components/ui/popover';
import { revealInScrollSource } from '@/components/ui/popover/revealInScrollSource';
import { CopyIconButton } from '@/components/ui/copy/CopyIconButton';
import { InlineCode } from '@/components/ui/text/InlineCode';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { joinList } from '@/utils/text/joinList';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { describeActionExecutionPrerequisite, describeMachineNativeFailureCode, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

import type { MachineNetworkModel } from './useMachineNetwork';
import {
  canStartMachineNetworkReview,
  useMachineNetworkReview,
  type MachineNetworkReview,
} from './useMachineNetworkReview';

import { describeMachineNetworkResultWarning, resolveMachineNetworkProviderTitle, type MachineNetworkProviderTitle } from './networkSurface';
import type { MachineNetworkExposureFacts, MachineNetworkPortFact } from './networkExposureFacts';
import { buildNetworkConsoleConfirmationChange, builtinTailscaleMembershipSelection, projectMachineNetworkAccessFacts } from './networkAccessFacts';
import { MachineFirewallRecovery } from './MachineFirewallRecovery';

type ReviewControls = Readonly<{
  review: MachineNetworkReview;
  /** The person's unsaved choice; null while it equals the saved posture. */
  draft: MachineReachabilityPostureV1 | null;
  onDraft: (next: MachineReachabilityPostureV1 | null) => void;
  onPrepare: () => void;
  /** Review a posture or an exact Join/Leave selection. A null revision denotes the first posture. */
  onPrepareChange: (change: MachineReachabilityChangeV1, savedPostureRevision?: null) => void;
  /** Explicit first review of the current observed Network posture (including protected firewall facts). */
  onPrepareObserved?: () => void;
  onApply: () => void;
  onCancel: () => void;
  onOpenApproval: (artifactId: string) => void;
}>;

type MachineNetworkSectionProps = Readonly<{
  serverId: string;
  machineId: string;
  machineName: string;
  online: boolean | null;
  refreshKey: number;
  /** The viewer holds Use, not Manage, on this shared Machine. */
  needsManage: boolean;
  /** The owner's public name when the share carries one: who to ask for Manage. */
  ownerName?: string | null;
  network: MachineNetworkModel;
  providerTitle: MachineNetworkProviderTitle;
  onOpenSecurity: () => void;
  /** Machine setup, where Happier's firewall is turned on. */
  onOpenSetup: () => void;
}>;

/**
 * Machine → Network (Plan 21 §4): how you reach the Machine, how people reach its services, and the private
 * networks it is on. Every fact comes from the Network adapters (posture, selections, observation); a change is
 * one reviewed `machines.reachability.configure`.
 */
export function MachineNetworkSection(props: MachineNetworkSectionProps) {
  const router = useRouter();
  const { network, providerTitle } = props;
  const controller = useMachineNetworkReview({
    serverId: props.serverId,
    machineId: props.machineId,
  });
  const [draft, setDraft] = React.useState<MachineReachabilityPostureV1 | null>(
    null,
  );
  const posture = network.facts.posture;

  // The page's pull to refresh asks the Machine again; the first render's read is the hook's own.
  const firstRefreshKey = React.useRef(props.refreshKey);
  const refresh = network.refresh;
  React.useEffect(() => {
    if (props.refreshKey !== firstRefreshKey.current) void refresh();
  }, [props.refreshKey, refresh]);

  // An applied change becomes the saved posture through the pushed fields; the draft is done.
  const settled = controller.review.kind === 'settled';
  React.useEffect(() => {
    if (settled) setDraft(null);
  }, [settled]);

  const { prepare, prepareObserved, apply, cancel } = controller;
  const controls: ReviewControls = {
    review: controller.review,
    draft,
    onDraft: (next) => {
      const nextDraft = next && posture && postureEquals(next, posture) ? null : next;
      if (settled && nextDraft) cancel();
      setDraft(nextDraft);
    },
    onPrepare: () => {
      if (draft) void prepare({ kind: 'posture', posture: draft });
    },
    onPrepareChange: (change, savedPostureRevision) => {
      void prepare(change, savedPostureRevision);
    },
    onPrepareObserved: () => {
      void prepareObserved();
    },
    onApply: () => {
      void apply();
    },
    onCancel: () => {
      cancel();
    },
    onOpenApproval: (artifactId) =>
      router.push(buildApprovalHref(artifactId, props.serverId) as never),
  };
  return (
    <MachineNetworkView
      network={network}
      providerTitle={providerTitle}
      machineName={props.machineName}
      online={props.online}
      ownerName={props.ownerName ?? null}
      controls={controls}
      onOpenSecurity={props.onOpenSecurity}
      onOpenSetup={props.onOpenSetup}
      onConnectAccount={() => router.push(SETTINGS_ROUTES.connectedServices as never)}
    />
  );
}

// The view consumes projected facts and review controls; resource handles stay in the hook.
export type MachineNetworkViewModel = Omit<MachineNetworkModel, 'services' | 'exposure'>;

export function MachineNetworkView(
  props: Readonly<{
    network: MachineNetworkViewModel;
    machineName: string;
    online: boolean | null;
    controls: ReviewControls;
    providerTitle?: MachineNetworkProviderTitle;
    ownerName?: string | null;
    /** The existing Connected services entry, where a provider account is connected (lab "Connect Cloudflare"). */
    onConnectAccount?: () => void;
    onOpenSecurity: () => void;
    onOpenSetup?: () => void;
  }>,
) {
  const { network, machineName: machine } = props;
  const providerTitle = props.providerTitle ?? resolveMachineNetworkProviderTitle;
  const observation = network.facts.observation;
  const prerequisite = describeActionExecutionPrerequisite(network.failure?.errorCode);
  const failureAction = prerequisite
    ? prerequisite.recovery === 'machine_security'
      // Says what it does: the missing access is set on Security's Administrator power, not a tab name.
      ? { label: t('machineDetailPage.security.grade.recoverAdminAccess'), onPress: props.onOpenSecurity }
      : undefined
    : { label: t('common.retry'), onPress: () => { void network.refresh(); } };
  // Home admits the Network read only for Manage. A Use grantee gets the reason and who to ask, never a Retry
  // that cannot succeed; facts already published to them stay visible above it, read-only.
  const needsManage = network.state === 'needsManage';
  const needsManageCard = needsManage ? (
    <ItemGroup surface="none">
      <SurfaceStateCard
        testID="machine-network-needs-manage"
        kind="denied"
        title={t('machineDetailPage.network.needsManageTitle', { machine })}
        reason={props.ownerName
          ? t('machineDetailPage.network.needsManageAskOwner', { machine, owner: props.ownerName })
          : t('machineDetailPage.network.needsManageReason', { machine })}
      />
    </ItemGroup>
  ) : null;
  if (needsManage && !observation) return needsManageCard;
  // With facts on screen the page is read-only; one quiet line under the headline says why, before the controls.
  const needsManageLine = needsManage ? (
    <ItemGroup surface="none">
      <SurfaceFreshnessLine
        testID="machine-network-needs-manage-line"
        glyph="lock"
        reason={props.ownerName
          ? t('machineDetailPage.network.needsManageLineAskOwner', { owner: props.ownerName })
          : t('machineDetailPage.network.needsManageLine')}
      />
    </ItemGroup>
  ) : null;
  if (network.state === 'loading') {
    return (
      <ItemGroup surface="none">
        <SurfaceStateCard
          testID="machine-network-loading"
          kind="loading"
          title={t('machineDetailPage.network.loading', { machine })}
        />
      </ItemGroup>
    );
  }
  if (!observation) {
    const offline = props.online === false;
    return (
      <ItemGroup surface="none">
        <SurfaceStateCard
          testID="machine-network-unavailable"
          // A permission gap is not an outage: the offline glyph only when the Machine is offline.
          kind={!offline && prerequisite ? 'denied' : 'unavailable'}
          title={t('machineDetailPage.network.unavailableTitle', { machine })}
          reason={offline ? t('machineDetailPage.network.offlineReason', { machine })
            : resolveActionExecutionErrorMessage(network.failure, t('machineDetailPage.network.failedReason', { machine }), { safeToRetry: true })}
          diagnosticCode={network.failure?.errorCode ?? null}
          action={offline ? undefined : failureAction}
        />
      </ItemGroup>
    );
  }
  const canReview = props.online === true && !needsManage;
  const { review, draft } = props.controls;
  const canStartReview = canReview && canStartMachineNetworkReview(review);
  const canEditPosture = canReview && network.facts.posture !== null;
  const editable = canStartReview && canEditPosture;
  // The Configure result can arrive before the published posture.
  const hasSettledPosture = review.kind === 'settled' && review.result.posture !== null;
  const canReviewInitialPosture = canStartReview && draft === null && !hasSettledPosture
    && network.initialPostureReview?.kind === 'required'
    && observation.management.publicSsh === 'closed'
    && hasNoRetainedSshEndpoints(observation.nativeFirewall);
  return (
    <View testID="machine-network">
      {needsManageLine}
      <NetworkFreshness
        network={network}
        machineName={machine}
        online={props.online}
        failureAction={failureAction}
        onPrepareObserved={props.controls.onPrepareObserved}
      />
      <ManagementGroup
        providerTitle={providerTitle}
        network={network}
        machineName={machine}
        controls={props.controls}
        editable={editable}
        canStartReview={canStartReview}
        canReview={canReview}
        onOpenSetup={props.onOpenSetup}
      />
      <IngressGroup
        providerTitle={providerTitle}
        network={network}
        machineName={machine}
        controls={props.controls}
        editable={editable}
        onConnectAccount={canEditPosture ? props.onConnectAccount : undefined}
      />
      <PrivateNetworksGroup
        providerTitle={providerTitle}
        network={network}
        machineName={machine}
        controls={props.controls}
        canStartReview={canStartReview}
        canReview={canReview}
      />
      <PortsGroup
        network={network}
        machineName={machine}
      />
      {canReviewInitialPosture ? (
        <NetworkDecision>
          <SectionButtonRow>
            <RoundButton
              testID="machine-network-initial-posture-review"
              size="small"
              title={t('machineDetailPage.network.reviewChanges')}
              onPress={props.controls.onPrepareObserved}
            />
          </SectionButtonRow>
        </NetworkDecision>
      ) : null}
      <NetworkReviewFoot
        providerTitle={providerTitle}
        network={network}
        machineName={machine}
        controls={props.controls}
        onOpenSecurity={props.onOpenSecurity}
        onOpenSetup={props.onOpenSetup}
      />
    </View>
  );
}

/** Retained facts stay at full strength; one line says why they may be old and offers the one recovery. */
function NetworkFreshness(
  props: Readonly<{
    network: MachineNetworkViewModel;
    machineName: string;
    online: boolean | null;
    failureAction: React.ComponentProps<typeof SurfaceFreshnessLine>['action'];
    onPrepareObserved?: () => void;
  }>,
) {
  const { network } = props;
  if (network.stale) {
    const offline = props.online === false;
    return (
      <ItemGroup surface="none">
        <SurfaceFreshnessLine
          testID="machine-network-stale"
          reason={offline ? t('machineDetailPage.network.staleReason', {
            machine: props.machineName,
          }) : t('machineDetailPage.security.staleFailed')}
          glyph={offline ? 'cloud-slash' : undefined}
        />
      </ItemGroup>
    );
  }
  if (network.failure) {
    return (
      <ItemGroup surface="none">
        <SurfaceFreshnessLine
          testID="machine-network-refresh-failed"
          tone="warning"
          reason={resolveActionExecutionErrorMessage(network.failure, t('machineDetailPage.network.refreshFailed', {
            machine: props.machineName,
          }), { safeToRetry: true })}
          busy={network.refreshing}
          action={props.failureAction}
        />
      </ItemGroup>
    );
  }
  const firewall = network.facts.observation?.nativeFirewall;
  if (firewall?.status === 'unavailable' && (firewall.requiredFact === 'protectedNativeFirewall' || firewall.remedy)) {
    const needsReviewToRead = firewall.requiredFact === 'protectedNativeFirewall';
    return (
      <ItemGroup surface="none">
        <SurfaceFreshnessLine
          testID="machine-network-native-unavailable"
          tone="warning"
          reason={needsReviewToRead ? 'Needs review to read' : firewall.remedy!}
          busy={network.refreshing}
          action={network.state !== 'needsManage' && props.online === true
            ? (needsReviewToRead && props.onPrepareObserved
                ? { label: t('machineDetailPage.network.reviewChanges'), onPress: props.onPrepareObserved }
                : props.failureAction)
            : undefined}
        />
      </ItemGroup>
    );
  }
  return null;
}

function ManagementGroup(
  props: Readonly<{
    network: MachineNetworkViewModel;
    providerTitle: MachineNetworkProviderTitle;
    machineName: string;
    controls: ReviewControls;
    editable: boolean;
    canStartReview: boolean;
    canReview: boolean;
    onOpenSetup?: () => void;
  }>,
) {
  const { posture, observation } = props.network.facts;
  const machine = props.machineName;
  if (!observation) return null;
  const draft = props.controls.draft ?? posture;
  const savedSsh = posture?.management.publicSsh ?? null;
  const draftSsh = draft?.management.publicSsh ?? null;
  const canReviewObservedClosure = props.canStartReview && savedSsh?.kind !== 'open'
    && observation.management.publicSsh === 'open' && props.controls.draft === null;
  // Only a firewall that is on can close SSH; turning it on is its own step in Machine setup.
  const turnOnFirewall = props.canReview && observation.management.publicSsh === 'open'
    && isHappierFirewallOff(observation.nativeFirewall) ? props.onOpenSetup : undefined;
  const reopenInFirewallSetup = props.canReview && savedSsh?.kind === 'closed'
    && observation.management.publicSsh === 'closed' ? props.onOpenSetup : undefined;
  const reviewObservedClosure = () => {
    props.controls.onPrepareChange({
      kind: 'posture',
      posture: {
        revision: posture?.revision ?? 0,
        management: { providers: [], ...posture?.management, publicSsh: { kind: 'closed' } },
        defaultServiceIngress: posture?.defaultServiceIngress ?? { kind: 'none' },
      },
    }, posture ? undefined : null);
  };
  const recovery =
    observation.recovery ?? posture?.management.independentRecovery ?? null;
  // Private networks this Machine can join but is not on yet; each joins through the same reviewed change.
  const join = (props.network.facts.access ?? projectMachineNetworkAccessFacts(props.network.facts))?.privateNetworkJoin;
  // Joining needs no saved posture, unlike changing one.
  const addable = props.canStartReview && props.controls.draft === null
    && join?.kind === 'available'
    ? join.selections.filter((selection) => !observation.privateNetworks.some((network) =>
        accessProviderRefsEqualV1(network.provider, selection.provider)))
    : [];
  return (
    <ItemGroup
      title={t('machineDetailPage.network.manageTitle')}
      description={t('machineDetailPage.network.manageDescription')}
      action={addable.length > 0 ? (
        <AddWayInMenu
          selections={addable}
          providerTitle={props.providerTitle}
          onJoin={(selection) => props.controls.onPrepareChange({ kind: 'privateNetwork', intent: 'join', selection })}
        />
      ) : undefined}
    >
      <Item
        testID="machine-network-happier"
        icon={<Icon name="arrows-left-right" />}
        title={t('machineDetailPage.network.throughHappier')}
        subtitle={t('machineDetailPage.network.throughHappierSubtitle', {
          machine,
        })}
        // The daemon's state, then when it last answered this device (only once it has).
        detail={[
          t(DAEMON_STATE_KEYS[observation.management.daemon]),
          props.network.facts.lastAnsweredAtMs != null
            ? t('machineDetailPage.network.answeredAt', { time: formatAsOfTime(props.network.facts.lastAnsweredAtMs) })
            : null,
        ].filter(Boolean).join(' · ')}
        showChevron={false}
      />
      {observation.management.providers.map((provider) => {
        const id = accessProviderKey(provider.provider);
        const providerName = props.providerTitle(provider.provider) ?? t('machineDetailPage.network.anotherWayIn');
        // The network this provider joined names the way in; its DNS name is how you reach the Machine on it.
        const network = observation.privateNetworks.find((candidate) =>
          accessProviderRefsEqualV1(candidate.provider, provider.provider),
        );
        const name = network?.displayName ?? network?.networkIdentity ?? null;
        return (
          <Item
            key={id}
            testID={`machine-network-manage-${id}`}
            icon={<Icon name="tree-structure" />}
            title={name ?? t('machineDetailPage.network.anotherWayIn')}
            titleQualifier={providerName}
            subtitle={[t(PROVIDER_STATE_KEYS[provider.state]), network?.dnsName ?? null]
              .filter(Boolean)
              .join(' · ')}
            showChevron={false}
          />
        );
      })}
      <Item
        testID="machine-network-public-ssh"
        icon={<Icon name="key" />}
        title={t('machineDetailPage.network.publicSsh')}
        subtitle={describePublicSsh(
          draftSsh,
          savedSsh,
          observation.management.publicSsh,
          machine,
        )}
        showChevron={false}
        accessoryLayout={turnOnFirewall || reopenInFirewallSetup || canReviewObservedClosure ? 'adaptive' : undefined}
        rightElement={turnOnFirewall ? (
            <RoundButton
              testID="machine-network-turn-on-firewall"
              size="small"
              display="secondary"
              title={t('machineDetailPage.network.turnOnFirewall')}
              onPress={turnOnFirewall}
            />
          ) : reopenInFirewallSetup ? (
            <RoundButton
              testID="machine-network-reopen-ssh-setup"
              size="small"
              display="secondary"
              title={t('machineDetailPage.network.reopenSshInSetup')}
              onPress={reopenInFirewallSetup}
            />
          ) :
          // A Use grantee reads the value in the subtitle; no switch that looks live.
          savedSsh?.kind === 'open' && draft && props.network.state !== 'needsManage' ? (
            <Switch
              testID="machine-network-public-ssh-switch"
              value={draftSsh?.kind === 'open'}
              disabled={!props.editable}
              onValueChange={(on) =>
                props.controls.onDraft({
                  ...draft,
                  management: {
                    ...draft.management,
                    publicSsh: on ? savedSsh : { kind: 'closed' },
                  },
                })
              }
            />
          ) : canReviewObservedClosure ? (
            <RoundButton
              testID="machine-network-close-public-ssh"
              size="small"
              display="secondary"
              title={t('machineDetailPage.network.closeSsh')}
              onPress={reviewObservedClosure}
            />
          ) : undefined
        }
      />
      {recovery ? (
        <Item
          testID="machine-network-recovery"
          icon={<Icon name="lifebuoy" />}
          title={t('machineDetailPage.network.recoveryTitle')}
          subtitle={`${t(RECOVERY_KIND_KEYS[recovery.kind])} · ${recovery.confirmedAtMs !== undefined
            ? t('machineDetailPage.network.recoveryConfirmedOn', { date: formatAsOfTime(recovery.confirmedAtMs) })
            : t(RECOVERY_EVIDENCE_KEYS[recovery.evidence])}`}
          showChevron={false}
        />
      ) : posture ? (
        // No way back in is known: say so, and let the person confirm the provider's console through the review.
        <Item
          testID="machine-network-recovery"
          icon={<Icon name="lifebuoy" />}
          title={t('machineDetailPage.network.recoveryTitle')}
          subtitle={t('machineDetailPage.network.recoveryUnset')}
          // On a phone the button moves beneath its explanation instead of squeezing it.
          accessoryLayout="adaptive"
          rightElement={props.editable && props.controls.draft === null ? (
            <RoundButton
              testID="machine-network-recovery-confirm"
              size="small"
              display="secondary"
              title={t('machineDetailPage.network.recoveryConfirm')}
              onPress={() => props.controls.onPrepareChange(buildNetworkConsoleConfirmationChange(posture, Date.now()))}
            />
          ) : undefined}
          showChevron={false}
        />
      ) : null}
    </ItemGroup>
  );
}

/** "Add a way in": the private networks this Machine can join, each opening the reviewed Join. */
function AddWayInMenu(
  props: Readonly<{
    selections: readonly AccessProviderSelectionV1[];
    providerTitle: MachineNetworkProviderTitle;
    onJoin: (selection: AccessProviderSelectionV1) => void;
  }>,
) {
  const [open, setOpen] = React.useState(false);
  const title = t('machineDetailPage.network.addWayIn');
  const items = props.selections.map((selection, index) => ({
    id: String(index),
    title: props.providerTitle(selection.provider) ?? t('machineDetailPage.network.privateTitle'),
    subtitle: t('machineDetailPage.network.addWayInPrivate'),
    icon: <Icon name="tree-structure" />,
  }));
  return (
    <DropdownMenu
      testID="machine-network-add-way-in"
      open={open}
      onOpenChange={setOpen}
      items={items}
      onSelect={(id) => {
        const selection = props.selections[Number(id)];
        if (selection) props.onJoin(selection);
      }}
      matchTriggerWidth={false}
      rowKind="item"
      popoverAccessibilityLabel={title}
      trigger={({ toggle, open: isOpen }) => (
        <SectionActionButton testID="machine-network-add-way-in-trigger" icon="plus" title={title} expanded={isOpen} onPress={toggle} />
      )}
    />
  );
}

function IngressGroup(
  props: Readonly<{
    network: MachineNetworkViewModel;
    providerTitle: MachineNetworkProviderTitle;
    machineName: string;
    controls: ReviewControls;
    editable: boolean;
    onConnectAccount?: () => void;
  }>,
) {
  const { posture, observation } = props.network.facts;
  if (!observation) return null;
  const draft = props.controls.draft ?? posture;
  const chosen = draft?.defaultServiceIngress ?? null;
  const canChoose = props.editable && draft !== null;
  const choose = (
    next: MachineReachabilityPostureV1['defaultServiceIngress'],
  ) => {
    if (!draft || !canChoose) return;
    props.controls.onDraft({ ...draft, defaultServiceIngress: next });
  };
  const access = props.network.facts.access ?? projectMachineNetworkAccessFacts(props.network.facts);
  const choices = access?.ingressChoices ?? [];
  const choosable = choices.filter(choice => choice.selection !== null).length;
  // With nothing else to choose, Nothing public is a statement, not a one-option radio.
  const alone = choosable === 0;
  return (
    <ItemGroup
      title={t('machineDetailPage.network.ingressTitle')}
      description={t('machineDetailPage.network.ingressDescription', {
        machine: props.machineName,
      })}
      // Nothing to choose yet: the next step is connecting a provider account, not a dead end.
      action={alone && props.onConnectAccount ? (
        <SectionActionButton testID="machine-network-ingress-connect" icon="plus"
          title={t('machineDetailPage.network.connectAccount')} onPress={props.onConnectAccount} />
      ) : undefined}
      {...(alone ? {} : {
        accessibilityRole: 'radiogroup' as const,
        accessibilityLabel: t('machineDetailPage.network.ingressTitle'),
        // The choices live inside IngressChoice, which the group's own child walk cannot see.
        selectableItemCountOverride: 1 + choosable,
      })}
    >
      {alone ? (
        <Item
          testID="machine-network-ingress-none"
          icon={<Icon name="lock" />}
          title={t('machineDetailPage.network.nothingPublic')}
          subtitle={t('machineDetailPage.network.nothingPublicSubtitle')}
          showChevron={false}
        />
      ) : (
        <Item
          testID="machine-network-ingress-none"
          icon={<Icon name="lock" />}
          title={t('machineDetailPage.network.nothingPublic')}
          subtitle={t('machineDetailPage.network.nothingPublicSubtitle')}
          selected={chosen?.kind === 'none'}
          accessibilityRole="radio"
          webRole="radio"
          accessibilityChecked={chosen?.kind === 'none'}
          disabled={!canChoose}
          onPress={canChoose ? () => choose({ kind: 'none' }) : undefined}
          rightElement={
            <RadioMark selected={chosen?.kind === 'none'} disabled={!canChoose} />
          }
          showChevron={false}
        />
      )}
      {choices.map(({ provider, selection, capability, notSetUp }) => (
        <IngressChoice
          key={accessProviderKey(provider)}
          providerTitle={props.providerTitle}
          providerRef={provider}
          capability={capability}
          selected={selection !== null && chosen?.kind === 'provider'
            && accessProviderRefsEqualV1(chosen.selection.provider, provider)}
          onPress={selection && canChoose ? () => choose({ kind: 'provider', selection }) : undefined}
          radio={selection !== null}
          notSetUp={notSetUp}
        />
      ))}
    </ItemGroup>
  );
}

function IngressChoice(
  props: Readonly<{
    providerTitle: MachineNetworkProviderTitle;
    providerRef: AccessProviderRefV1;
    capability: MachineIngressCapabilityV1 | null;
    selected: boolean;
    onPress?: () => void;
    radio?: boolean;
    notSetUp?: boolean;
  }>,
) {
  const id = accessProviderKey(props.providerRef);
  const capability = props.capability;
  const radio = props.radio !== false;
  return (
    <Item
      testID={`machine-network-ingress-${id}`}
      icon={
        <Icon
          name={capability?.exposure === 'public' ? 'globe' : 'tree-structure'}
        />
      }
      // The provider names the row; what it does to the services, and anything it still needs, sits beneath.
      title={props.providerTitle(props.providerRef) ?? t('machineDetailPage.network.anotherWayIn')}
      subtitle={
        capability === null
          ? `${t('machineDetailPage.network.ingressSaved')} · ${t('machineDetailPage.network.stateUnknown')}`
          : [
              describeIngressConsequence(capability),
              capability.state !== 'ready'
                ? t(INGRESS_STATE_KEYS[capability.state])
                : props.notSetUp ? t('machineDetailPage.network.ingressNotSetUp') : null,
            ].filter(Boolean).join(' · ')
      }
      selected={props.selected}
      accessibilityRole={radio ? 'radio' : undefined}
      webRole={radio ? 'radio' : undefined}
      accessibilityChecked={radio ? props.selected : undefined}
      disabled={radio && !props.onPress}
      onPress={props.onPress}
      rightElement={
        radio ? (
          <RadioMark selected={props.selected} disabled={!props.onPress} />
        ) : undefined
      }
      showChevron={false}
    />
  );
}

/** Who reaches the services through this capability, in words: the exposure, and for public ones the ports. */
function describeIngressConsequence(
  capability: MachineIngressCapabilityV1,
): string {
  if (capability.exposure !== 'public') return t(EXPOSURE_KEYS[capability.exposure]);
  const ports = capability.inboundPorts.map((port) => String(port.port));
  return ports.length > 0
    ? t('machineDetailPage.network.ingressPublicPorts', { ports: joinList(ports) })
    : t('machineDetailPage.network.ingressPublicNoPorts');
}

function RadioMark(props: Readonly<{ selected: boolean; disabled: boolean }>) {
  const { theme } = useUnistyles();
  const presentationTheme = usePluginUiTheme(theme);
  return (
    <HappierRadioMark
      selected={props.selected}
      disabled={props.disabled}
      theme={presentationTheme}
    />
  );
}

function PrivateNetworksGroup(
  props: Readonly<{
    providerTitle: MachineNetworkProviderTitle;
    network: MachineNetworkViewModel;
    machineName: string;
    controls: ReviewControls;
    canStartReview: boolean;
    canReview: boolean;
  }>,
) {
  const facts = props.network.facts;
  const access = facts.access ?? projectMachineNetworkAccessFacts(facts);
  const entries = access?.privateNetworks ?? [];
  const join = access?.privateNetworkJoin;
  // Membership changes go through the same one review; never while another change is pending.
  const canChange = props.canStartReview && props.controls.draft === null;
  return (
    <ItemGroup
      title={t('machineDetailPage.network.privateTitle')}
      description={t('machineDetailPage.network.privateDescription')}
    >
      {entries.length === 0 ? (
        <Item
          testID="machine-network-private-empty"
          icon={<Icon name="tree-structure" />}
          title={t('machineDetailPage.network.privateEmpty')}
          subtitle={t('machineDetailPage.network.privateEmptySubtitle')}
          showChevron={false}
        />
      ) : (
        entries.map(({ network, selection }) => (
          <PrivateNetworkRows
            key={privateNetworkKey(network)}
            providerTitle={props.providerTitle}
            network={network}
            onChange={canChange && selection
              ? () => props.controls.onPrepareChange({
                  kind: 'privateNetwork', intent: network.state === 'ready' ? 'leave' : 'join', selection,
                })
              : undefined}
          />
        ))
      )}
      {entries.length === 0 && props.canReview && join?.kind === 'available'
        ? join.selections.map((selection, index) => (
          <Item
            key={index}
            icon={<Icon name="tree-structure" />}
            title={props.providerTitle(selection.provider) ?? t('machineDetailPage.network.privateTitle')}
            rightElement={(
              <RoundButton
                testID={`machine-network-private-join-${index}`}
                size="small"
                display="secondary"
                title={t('machineDetailPage.network.joinNetwork')}
                disabled={!canChange}
                onPress={() => props.controls.onPrepareChange({ kind: 'privateNetwork', intent: 'join', selection })}
              />
            )}
            accessoryLayout="adaptive"
            showChevron={false}
          />
        ))
        : null}
    </ItemGroup>
  );
}

function PrivateNetworkRows(props: Readonly<{
  network: MachinePrivateNetworkObservationV1;
  providerTitle: MachineNetworkProviderTitle;
  /** Review Leave for an active network, or Set up for a retained selection. */
  onChange?: () => void;
}>) {
  const { network } = props;
  const provider = props.providerTitle(network.provider) ?? t('machineDetailPage.network.privateTitle');
  const key = privateNetworkKey(network);
  const title = network.displayName ?? network.networkIdentity ?? provider;
  // IPv4 before IPv6; each address is its own chip and copies whole.
  const v4 = network.addresses.filter((a) => !a.includes(':'));
  const v6 = network.addresses.filter((a) => a.includes(':'));
  const families = [
    v4.length > 0 ? t('machineDetailPage.network.ipv4') : null,
    v6.length > 0 ? t('machineDetailPage.network.ipv6') : null,
  ].filter((family): family is string => family !== null);
  return (
    <>
      <Item
        testID={`machine-network-private-${key}`}
        icon={<Icon name="tree-structure" />}
        title={title}
        subtitle={[provider === title ? null : provider, t(PROVIDER_STATE_KEYS[network.state])]
          .filter(Boolean)
          .join(' · ')}
        rightElement={props.onChange ? (
          <RoundButton
            testID={`machine-network-private-${key}-${network.state === 'ready' ? 'leave' : 'join'}`}
            size="small"
            display="secondary"
            title={t(network.state === 'ready' ? 'machineDetailPage.network.leave' : 'machineDetailPage.network.setUp')}
            onPress={props.onChange}
          />
        ) : undefined}
        showChevron={false}
      />
      {network.dnsName ? (
        <Item
          testID={`machine-network-private-${key}-name`}
          icon={<View />}
          title={t('machineDetailPage.network.privateName')}
          subtitle={network.magicDnsEnabled === true ? t('machineDetailPage.network.magicDns') : undefined}
          rightElement={<NetworkValues testID={`machine-network-private-${key}-name`} values={[network.dnsName]} />}
          rightElementOutsidePressable
          accessoryLayout="adaptive"
          mode="info"
          showChevron={false}
        />
      ) : null}
      {families.length > 0 ? (
        <Item
          testID={`machine-network-private-${key}-addresses`}
          icon={<View />}
          title={t('machineDetailPage.network.addresses')}
          subtitle={joinList(families)}
          rightElement={<NetworkValues testID={`machine-network-private-${key}-addresses`} values={[...v4, ...v6]} />}
          rightElementOutsidePressable
          accessoryLayout="adaptive"
          mode="info"
          showChevron={false}
        />
      ) : null}
      {network.interfaceName === null && network.state === 'ready' ? (
        <Item
          testID={`machine-network-private-${key}-scope`}
          icon={<Icon name="info" />}
          title={t('machineDetailPage.network.privateScopeUnknown')}
          subtitle={t('machineDetailPage.network.privateScopeUnknownSubtitle')}
          showChevron={false}
        />
      ) : null}
    </>
  );
}

/**
 * Who can reach which port. The Internet row reads the same derivation as the page headline, so the two never
 * disagree. Ports that services and Docker publish have no admitted producer yet (P40/P41 exposure receipts);
 * one row says so instead of a short list that would read as "nothing else is open".
 */
function PortsGroup(
  props: Readonly<{
    network: MachineNetworkViewModel;
    machineName: string;
  }>,
) {
  if (!props.network.facts.observation) return null;
  const exposure = props.network.facts.exposure ?? null;
  const machine = props.machineName;
  const audiences = groupPortsByAudience(exposure);
  // Services, Domains or SSH that nobody has read leave ports unaccounted for; say so instead of implying "none".
  const unread = !exposure || exposure.services === null || exposure.domains === null || exposure.incomplete
    || props.network.facts.observation.management.publicSsh === 'unknown';
  return (
    <ItemGroup
      title={t('machineDetailPage.network.portsTitle')}
      description={t('machineDetailPage.network.portsDescription')}
    >
      {audiences.map((group) => (
        <Item
          key={group.audience}
          testID={`machine-network-ports-${group.audience}`}
          icon={<Icon name={PORT_AUDIENCE_ICONS[group.audience]} />}
          title={t(PORT_AUDIENCE_TITLE_KEYS[group.audience])}
          subtitle={group.labels.length > 0
            ? joinList(group.labels)
            : t(PORT_AUDIENCE_SUBTITLE_KEYS[group.audience], { machine })}
          rightElement={<PortChips ports={group.ports} />}
          accessoryLayout="adaptive"
          mode="info"
          showChevron={false}
        />
      ))}
      {unread ? (
        <Item
          testID="machine-network-ports-unread"
          icon={<Icon name="info" />}
          title={t('machineDetailPage.network.portsServicesUnknown')}
          subtitle={t('machineDetailPage.network.portsServicesUnknownSubtitle', { machine })}
          showChevron={false}
        />
      ) : audiences.length === 0 ? (
        <Item
          testID="machine-network-ports-none"
          icon={<Icon name="lock" />}
          title={t('machineDetailPage.network.portsNone')}
          subtitle={t('machineDetailPage.network.portsNoneSubtitle', { machine })}
          showChevron={false}
        />
      ) : null}
    </ItemGroup>
  );
}

type PortAudience = MachineNetworkPortFact['audience'];
const PORT_AUDIENCE_ORDER: readonly PortAudience[] = ['internet', 'privateNetwork', 'thisMachine', 'unknown'];
const PORT_AUDIENCE_ICONS = { internet: 'globe', privateNetwork: 'tree-structure', thisMachine: 'lock', unknown: 'info' } as const;
const PORT_AUDIENCE_TITLE_KEYS = {
  internet: 'machineDetailPage.network.portsInternet',
  privateNetwork: 'machineDetailPage.network.portsPrivate',
  thisMachine: 'machineDetailPage.network.portsThisMachine',
  unknown: 'machineDetailPage.network.portsUnknown',
} as const;
const PORT_AUDIENCE_SUBTITLE_KEYS = {
  internet: 'machineDetailPage.network.portsInternetSubtitle',
  privateNetwork: 'machineDetailPage.network.portsPrivateSubtitle',
  thisMachine: 'machineDetailPage.network.portsThisMachineSubtitle',
  unknown: 'machineDetailPage.network.portsUnknownSubtitle',
} as const;

/** One row per audience the owner reported, in reach order: its ports and what answers on them. */
function groupPortsByAudience(exposure: MachineNetworkExposureFacts | null) {
  return PORT_AUDIENCE_ORDER.flatMap((audience) => {
    const facts = exposure?.ports.filter((port) => port.audience === audience) ?? [];
    if (facts.length === 0) return [];
    const ports = [...new Set(facts.map((port) => String(port.port)))]
      .sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
    const labels = [...new Set(facts.flatMap((port) => {
      if (port.domainId !== undefined) {
        const domain = exposure?.domains?.find((candidate) => candidate.domainId === port.domainId);
        // A Domain whose Provider still assigns its address has no name to list yet.
        return domain?.hostname ? [domain.hostname] : [];
      }
      if (port.serviceId !== undefined) {
        const row = exposure?.services?.find((candidate) => candidate.service.serviceId === port.serviceId);
        return row ? [row.service.name] : [];
      }
      return port.interfaceName !== undefined ? [t('machineDetailPage.network.portsSsh')] : [];
    }))];
    return [{ audience, ports, labels }];
  });
}

/** Port numbers as mono chips: read, not copied. */
function PortChips(props: Readonly<{ ports: readonly string[] }>) {
  return (
    <View style={styles.values}>
      {props.ports.map((port) => (
        <InlineCode key={port}>{port}</InlineCode>
      ))}
    </View>
  );
}

/** Names and addresses as mono chips, each with its own copy. */
function NetworkValues(props: Readonly<{ values: readonly string[]; testID: string }>) {
  return (
    <View style={styles.values}>
      {props.values.map((value) => (
        <View key={value} style={styles.value}>
          <InlineCode>{value}</InlineCode>
          <CopyIconButton text={value} testID={`${props.testID}-copy-${value}`} />
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The card's chrome pads only its head and footer; the body stands on the title's edge.
  sheetBody: {
    paddingHorizontal: theme.space.s16,
  },
  values: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    // Beneath the label on a phone the values start at its edge (lab openp); inline they trail it.
    justifyContent: 'flex-start',
    alignItems: 'center',
    columnGap: theme.space.s8,
    rowGap: theme.space.s4,
  },
  value: {
    flexDirection: 'row',
    alignItems: 'center',
  },
}));

type NetworkReviewProps = Readonly<{
  network: MachineNetworkViewModel;
  providerTitle: MachineNetworkProviderTitle;
  machineName: string;
  controls: ReviewControls;
  onOpenSecurity: () => void;
  onOpenSetup?: () => void;
}>;

/**
 * Where a review stands: at the page's foot, or on a phone in a sheet with its decision in the sheet's footer (lab
 * `reachability/closep`), so its warning and its button are always read together. The row that asked for it is far up
 * the page, so each step at the foot is brought into view.
 */
function NetworkReviewFoot(props: NetworkReviewProps) {
  const { review, onCancel } = props.controls;
  const phone = React.useContext(MachinePagePinnedBarContext) !== null;
  const waitsForApproval = 'approval' in review && review.approval !== null;
  // The approval opens on its own screen and answers later: from then on this review stays on the page, so it never
  // rises over whatever the person is looking at by then.
  const staysOnPage = React.useRef(false);
  if (waitsForApproval) staysOnPage.current = true;
  else if (review.kind === 'idle' || review.kind === 'settled') staysOnPage.current = false;
  const onSheet = phone && review.kind !== 'idle' && review.kind !== 'settled' && !staysOnPage.current;
  useWorkflowCardModal({
    open: onSheet,
    component: NetworkReviewSheet,
    props: onSheet ? props : null,
    title: t('machineDetailPage.network.reviewTitle', { machine: props.machineName }),
    testID: 'machine-network-review-sheet',
    phonePresentation: 'sheet',
    scrollHost: 'bounded',
    onRequestClose: onCancel,
    // A tap outside while the change is being made would lose its result; the footer's Cancel still ends the wait.
    onDismissRequest: () => review.kind !== 'applying',
  });
  const hostRef = React.useRef<View>(null);
  const scrollSource = usePopoverScrollSourceRef();
  const reducedMotion = useReducedMotionPreference();
  // Applying changes nothing to read; every other step does.
  const step = onSheet || review.kind === 'idle' ? null
    : waitsForApproval ? 'approval' : review.kind === 'applying' ? 'review' : review.kind;
  React.useEffect(() => {
    if (step) revealInScrollSource(hostRef.current, scrollSource, { reducedMotion });
  }, [reducedMotion, scrollSource, step]);
  return (
    <View ref={hostRef} testID="machine-network-review-foot" collapsable={false}>
      {onSheet ? null : <NetworkReviewBody {...props} />}
    </View>
  );
}

function NetworkReviewSheet(props: NetworkReviewProps & CustomModalInjectedProps) {
  const { onOpenSetup, controls } = props;
  return (
    <ListPresentationProvider value="page" pageInsets="contained" sectionRhythm="column">
      <View style={styles.sheetBody}>
        <NetworkReviewBody
          {...props}
          // Setup is another page: the review ends before it opens.
          onOpenSetup={onOpenSetup ? () => { controls.onCancel(); onOpenSetup(); } : undefined}
        />
      </View>
    </ListPresentationProvider>
  );
}

/** The sheet's head and footer while there is something to decide; a refusal brings its own actions instead. */
function NetworkReviewSheetChrome(props: Readonly<{
  setChrome: CustomModalInjectedProps['setChrome'];
  title: string;
  subtitle: string | null;
  primary: string;
  disabled: boolean;
  loading: boolean;
  onApply: () => void;
  onCancel: () => void;
}>) {
  const { setChrome, title, subtitle, primary, disabled, loading } = props;
  const onApply = useEventCallback(props.onApply);
  const onCancel = useEventCallback(props.onCancel);
  const chrome = React.useMemo(() => ({
    kind: 'card' as const,
    title,
    subtitle,
    footer: (
      <ModalCardFooterActions phoneCancel cancel={{ onPress: onCancel, testID: 'machine-network-cancel' }}>
        <RoundButton testID="machine-network-apply" title={primary} disabled={disabled} loading={loading} onPress={onApply} />
      </ModalCardFooterActions>
    ),
  }), [disabled, loading, onApply, onCancel, primary, subtitle, title]);
  useModalCardChrome(setChrome, chrome);
  React.useEffect(() => () => setChrome?.(null), [setChrome]);
  return null;
}

/** Choices changed → Review changes → the host's plan → Apply, or the shared approval. */
function NetworkReviewBody(props: NetworkReviewProps & Readonly<{ setChrome?: CustomModalInjectedProps['setChrome'] }>) {
  const { review, draft } = props.controls;
  const machine = props.machineName;
  if (review.kind === 'idle') {
    if (!draft) return null;
    return (
      <NetworkDecision>
        <SectionButtonRow
          testID="machine-network-pending"
          footnote={t('machineDetailPage.network.pendingNote', { machine })}
          footnoteTone="secondary"
        >
          <RoundButton
            testID="machine-network-review"
            size="small"
            title={t('machineDetailPage.network.reviewChanges')}
            onPress={props.controls.onPrepare}
          />
          <RoundButton
            testID="machine-network-discard"
            size="small"
            display="secondary"
            title={t('machineDetailPage.network.discard')}
            onPress={() => props.controls.onDraft(null)}
          />
        </SectionButtonRow>
      </NetworkDecision>
    );
  }
  if (review.kind === 'settled') {
    const warning = describeMachineNetworkResultWarning(review.result, props.providerTitle);
    return (
      <>
      <ItemGroup surface="none">
        <SurfaceStateCard
          testID="machine-network-settled"
          kind={
            review.result.status === 'outcome_unknown' || review.result.status === 'saved_not_enforced' ? 'warning' : 'success'
          }
          layout="inline"
          size="line"
          accessibilitySemantics="status"
          title={t(SETTLED_KEYS[review.result.status], { machine })}
          reason={review.result.nextStep === 'apply_firewall_recipe' ? t('machineDetailPage.network.applyFirewallRecipe') : warning ?? undefined}
          action={review.result.nextStep === 'apply_firewall_recipe' && props.onOpenSetup
            ? { label: t('machineDetailPage.network.turnOnFirewall'), onPress: props.onOpenSetup } : undefined}
          diagnosticCode={review.result.errorCode ?? null}
        />
      </ItemGroup>
      {review.result.recovery ? <MachineFirewallRecovery recovery={review.result.recovery} /> : null}
      </>
    );
  }
  if (review.kind === 'failed') {
    // The change was sent and its answer never came: it may be in place.
    const outcomeUnknown = review.plan !== null && review.failure.effectAttempted !== false
      && isActionOutcomeUnknownErrorCodeV1(review.failure.errorCode);
    const planChanged = review.failure.errorCode === 'plan_changed';
    const prerequisite = describeActionExecutionPrerequisite(review.failure.errorCode);
    // Nothing changed: the missing access is set on Security, and a refresh can't supply it.
    const needsAdmin = prerequisite?.recovery === 'machine_security';
    const nativeFailure = describeNetworkReviewRefusal(review.failure.errorCode, machine) ?? describeMachineNativeFailureCode(review.failure.errorCode, review.failure.details)
      ?? (needsAdmin ? t('machineDetailPage.network.changeNeedsAdmin', { machine }) : prerequisite?.message);
    // The firewall owner's closed result: a verified restoration means the Machine is back as it was.
    const details = MachineReachabilityConfigureFailureDetailsV1Schema.safeParse(review.failure.details);
    const rolledBack = details.success && 'status' in details.data && details.data.status === 'rolledBack'
      && details.data.restoration?.status === 'verified';
    // The provider resolver refused the chosen default before any effect; another choice is the way on.
    const providerRefused = isAccessProviderSelectionErrorCodeV1(review.failure.errorCode);
    return (
      <ItemGroup surface="none">
        <SurfaceStateCard
          testID="machine-network-review-failed"
          kind={outcomeUnknown ? 'warning' : 'error'}
          layout="inline"
          accessibilitySemantics="alert"
          title={t(
            outcomeUnknown ? SETTLED_KEYS.outcome_unknown
              : review.plan ? 'machineDetailPage.network.applyFailed' : 'machineDetailPage.network.prepareFailed',
            { machine },
          )}
          diagnosticCode={outcomeUnknown ? review.failure.errorCode : undefined}
          reason={outcomeUnknown ? undefined : rolledBack
            ? t('machineDetailPage.network.rolledBack', { machine })
            : providerRefused
              ? t('machineDetailPage.network.providerRefused', { machine })
              : planChanged ? t('machineDetailPage.network.planChanged')
                : nativeFailure ? nativeFailure
                  : t(review.plan ? 'machineDetailPage.network.applyRecovery' : 'machineDetailPage.network.prepareRecovery')}
          action={needsAdmin ? {
            label: t('machineDetailPage.security.grade.recoverAdminAccess'),
            onPress: () => {
              props.controls.onCancel();
              props.onOpenSecurity();
            },
          } : {
            label: t('common.refresh'),
            onPress: () => {
              props.controls.onCancel();
              if (planChanged) props.controls.onDraft(null);
              void props.network.refresh();
            },
          }}
          secondaryAction={{
            label: t('common.cancel'),
            onPress: props.controls.onCancel,
          }}
        />
      </ItemGroup>
    );
  }
  const approval = review.kind === 'review' ? null : review.approval;
  const plan =
    review.kind === 'review' || review.kind === 'applying' ? review.plan : null;
  const steps = plan?.basis.recipePlans.length ?? 0;
  const saved = props.network.facts.posture;
  // The card states what the host was asked to plan (and then planned), never a local copy of it.
  const change = review.kind === 'preparing' ? review.change : plan?.basis.change ?? null;
  const firewallIntent = plan?.basis.firewallTransition?.intent;
  const reviewedPublicSsh = firewallIntent?.kind === 'retainSsh' ? firewallIntent.publicSsh : null;
  const showFirstSaveValues = plan?.basis.currentPostureRevision === null && !plan.basis.firewallTransition;
  // A row that records an already closed port does not describe a closure.
  const closingSsh = change?.kind === 'posture' && (reviewedPublicSsh
    ? reviewedPublicSsh.kind === 'closed'
    : saved?.management.publicSsh.kind === 'open' && change.posture.management.publicSsh.kind === 'closed');
  const sshClosureWarning = review.kind === 'review' && change?.kind === 'posture'
    && closingSsh && !change.posture.management.independentRecovery ? change.posture : null;
  const changes =
    change?.kind === 'posture'
      ? describePostureChanges(saved, change.posture, props.providerTitle, reviewedPublicSsh, showFirstSaveValues)
      : change?.kind === 'privateNetwork'
        ? [{
            key: 'private-network',
            // The network by its own name, as its row above names it; the provider when it has none.
            title: (() => {
              const joined = props.network.facts.observation?.privateNetworks
                .find((candidate) => accessProviderRefsEqualV1(candidate.provider, change.selection.provider));
              return joined?.displayName ?? joined?.networkIdentity
                ?? props.providerTitle(change.selection.provider) ?? t('machineDetailPage.network.privateTitle');
            })(),
            value: t(change.intent === 'leave' ? 'machineDetailPage.network.leaveNetwork' : 'machineDetailPage.network.joinNetwork'),
          }]
        : [];
  const isUnchangedFirstSave = showFirstSaveValues && hasNoRetainedSshEndpoints(plan?.basis.nativeFirewall);
  // Saved as closed while SSH still answers: first-save values are only a summary of the planned posture.
  const stillClosingSsh = closingSsh || (!isUnchangedFirstSave && (showFirstSaveValues || changes.length === 0)
    && change?.kind === 'posture' && change.posture.management.publicSsh.kind === 'closed');
  if (review.kind === 'review' && stillClosingSsh && !plan?.basis.firewallTransition && isHappierFirewallOff(plan?.basis.nativeFirewall)) {
    return (
      <ItemGroup surface="none">
        <SurfaceStateCard
          testID="machine-network-firewall-off"
          kind="warning"
          layout="inline"
          title={t('machineDetailPage.network.firewallOff', { machine })}
          reason={t('machineDetailPage.network.applyFirewallRecipe')}
          action={props.onOpenSetup
            ? { label: t('machineDetailPage.network.turnOnFirewall'), onPress: props.onOpenSetup } : undefined}
          secondaryAction={{ label: t('common.cancel'), onPress: props.controls.onCancel }}
        />
      </ItemGroup>
    );
  }
  const observation = props.network.facts.observation;
  const otherWaysIn = closingSsh && observation ? observation.management.providers
    .filter((provider) => provider.state === 'ready')
    .map((provider) => props.providerTitle(provider.provider) ?? t('machineDetailPage.network.anotherWayIn')) : [];
  const recovery = closingSsh && change?.kind === 'posture' ? change.posture.management.independentRecovery ?? null : null;
  const primaryTitle = closingSsh ? t('machineDetailPage.network.closeSsh')
    : change?.kind === 'privateNetwork'
      ? t(change.intent === 'leave' ? 'machineDetailPage.network.leaveNetwork' : 'machineDetailPage.network.joinNetwork')
      : t('machineDetailPage.network.apply');
  const title = t(closingSsh ? 'machineDetailPage.network.reviewTitleCloseSsh' : 'machineDetailPage.network.reviewTitle', { machine });
  const description = isUnchangedFirstSave ? undefined : t('machineDetailPage.network.reviewDescription', { machine });
  const applyDisabled = review.kind !== 'review';
  const applyLoading = review.kind === 'applying' && approval === null;
  return (
    <>
    {props.setChrome ? (
      <NetworkReviewSheetChrome
        setChrome={props.setChrome}
        title={title}
        subtitle={description ?? null}
        primary={primaryTitle}
        disabled={applyDisabled}
        loading={applyLoading}
        onApply={props.controls.onApply}
        onCancel={props.controls.onCancel}
      />
    ) : null}
    <ItemGroup
      testID="machine-network-review-card"
      {...(props.setChrome ? { header: 'none' as const } : { title, description })}
    >
      {closingSsh && observation ? (
        <>
          <Item
            testID="machine-network-checked-happier"
            icon={<Icon name={observation.management.daemon === 'ready' ? 'check-circle' : 'warning-circle'} />}
            title={t('machineDetailPage.network.checkedReach', { machine })}
            subtitle={t('machineDetailPage.network.checkedReachSubtitle')}
            detail={props.network.facts.lastAnsweredAtMs != null
              ? t('machineDetailPage.network.answeredAt', { time: formatAsOfTime(props.network.facts.lastAnsweredAtMs) })
              : t(DAEMON_STATE_KEYS[observation.management.daemon])}
            showChevron={false}
          />
          <Item
            testID="machine-network-checked-other-way"
            icon={<Icon name={otherWaysIn.length > 0 || recovery ? 'check-circle' : 'minus-circle'} />}
            title={t('machineDetailPage.network.anotherWayIn')}
            detail={otherWaysIn.length > 0 ? joinList(otherWaysIn)
              : recovery ? t(RECOVERY_KIND_KEYS[recovery.kind]) : t('machineDetailPage.network.none')}
            showChevron={false}
          />
        </>
      ) : null}
      {changes.map((change) => (
        <Item
          key={change.key}
          testID={`machine-network-change-${change.key}`}
          title={change.title}
          detail={change.value}
          showChevron={false}
        />
      ))}
      {closingSsh ? (
        <Item
          testID="machine-network-ways-in-after"
          title={t('machineDetailPage.network.waysInAfter')}
          detail={joinList([t('machineDetailPage.network.throughHappier'), ...otherWaysIn])}
          showChevron={false}
        />
      ) : null}
      {steps > 0 ? (
        <Item
          testID="machine-network-change-steps"
          title={t('machineDetailPage.network.reviewSteps')}
          detail={String(steps)}
          showChevron={false}
        />
      ) : null}
      {review.kind === 'preparing' ? (
        <Item
          testID="machine-network-preparing"
          title={t('machineDetailPage.network.preparing', { machine })}
          loading
          showChevron={false}
        />
      ) : null}
      {approval ? (
        <ActionApprovalPendingNotice
          testID="machine-network-approval"
          message={t('machineDetailPage.network.approvalWaiting')}
          onOpenApproval={() =>
            props.controls.onOpenApproval(approval.artifactId)
          }
        />
      ) : null}
    </ItemGroup>
    {sshClosureWarning ? (
      <ItemGroup surface="none">
        {/* Amber: the person needs to decide; keeping SSH is the banner's own way out (lab closeonly). */}
        <AttentionBanner
          testID="machine-network-ssh-recovery-warning"
          placement="inline"
          tone="warning"
          announce="alert"
          title={t('machineDetailPage.network.sshRecoveryWarningTitle', { machine })}
          description={t('machineDetailPage.network.sshRecoveryWarningBody')}
          action={{
            testID: 'machine-network-keep-ssh',
            label: t('machineDetailPage.network.keepSshOpen'),
            onPress: () => {
              props.controls.onCancel();
              if (saved?.management.publicSsh.kind === 'open') {
                props.controls.onDraft({
                  ...sshClosureWarning,
                  // Returning from review edits the same saved base, not the proposed write's revision.
                  revision: plan?.basis.currentPostureRevision ?? saved.revision,
                  management: { ...sshClosureWarning.management, publicSsh: saved.management.publicSsh },
                });
              }
            },
          }}
        />
      </ItemGroup>
    ) : null}
    {review.kind === 'review' && change?.kind === 'privateNetwork'
      && accessProviderRefsEqualV1(change.selection.provider, builtinTailscaleMembershipSelection.provider) ? (
      <TailnetConnectionWarning intent={change.intent} testID="machine-network-tailnet-warning" />
    ) : null}
    {/* The decision sits after the review's sheet (SectionButtonRow contract), not inside it. */}
    {props.setChrome ? null : <NetworkDecision>
      <SectionButtonRow>
        <RoundButton
          testID="machine-network-apply"
          size="small"
          title={primaryTitle}
          disabled={applyDisabled}
          loading={applyLoading}
          onPress={props.controls.onApply}
        />
        <RoundButton
          testID="machine-network-cancel"
          size="small"
          display="secondary"
          title={t('common.cancel')}
          onPress={props.controls.onCancel}
        />
      </SectionButtonRow>
    </NetworkDecision>}
    </>
  );
}

/** A Network decision row: in flow on a wide page, in the Machine page's pinned bar on a phone (a review's own is in its sheet). */
function NetworkDecision(props: Readonly<{ children: React.ReactNode }>) {
  const pinned = React.useContext(MachinePagePinnedBarContext) !== null;
  return (
    <MachinePagePinned>
      {pinned ? props.children : <ItemGroup surface="none">{props.children}</ItemGroup>}
    </MachinePagePinned>
  );
}

/** Read on the Machine: its own firewall is not on. An unread firewall is not "off". */
function isHappierFirewallOff(native: MachineReachabilityPlanV1['basis']['nativeFirewall']): boolean {
  return native?.status === 'available' && native.ownedTable === 'absent';
}

function hasNoRetainedSshEndpoints(native: MachineReachabilityPlanV1['basis']['nativeFirewall']): boolean {
  return native?.status === 'available' && native.retainedSshEndpoints.length === 0;
}

function describePostureChanges(
  saved: MachineReachabilityPostureV1 | null,
  next: MachineReachabilityPostureV1,
  providerTitle: MachineNetworkProviderTitle,
  reviewedPublicSsh: MachineReachabilityPostureV1['management']['publicSsh'] | null,
  showFirstSaveValues: boolean,
) {
  const changes: { key: string; title: string; value: string }[] = [];
  if (showFirstSaveValues || reviewedPublicSsh || saved && saved.management.publicSsh.kind !== next.management.publicSsh.kind) {
    changes.push({
      key: 'public-ssh',
      title: t('machineDetailPage.network.publicSsh'),
      value: t(
        (reviewedPublicSsh ?? next.management.publicSsh).kind === 'open'
          ? 'machineDetailPage.network.on'
          : showFirstSaveValues ? 'machineDetailPage.network.publicSshClosed' : 'machineDetailPage.network.off',
      ),
    });
  }
  if (
    showFirstSaveValues || saved && saved.defaultServiceIngress !== next.defaultServiceIngress
    && !sameStrictJsonValue(saved.defaultServiceIngress, next.defaultServiceIngress, { omitUndefinedObjectMembers: true })
  ) {
    changes.push({
      key: 'ingress',
      title: t('machineDetailPage.network.ingressTitle'),
      value:
        next.defaultServiceIngress.kind === 'none'
          ? t('machineDetailPage.network.nothingPublic')
          : providerTitle(next.defaultServiceIngress.selection.provider) ?? t('machineDetailPage.network.ingressSaved'),
    });
  }
  const recovery = next.management.independentRecovery;
  if (saved && recovery && saved.management.independentRecovery !== recovery && !sameStrictJsonValue(saved.management.independentRecovery, recovery, { omitUndefinedObjectMembers: true })) {
    changes.push({
      key: 'recovery',
      title: t('machineDetailPage.network.recoveryTitle'),
      value: t(RECOVERY_KIND_KEYS[recovery.kind]),
    });
  }
  return changes;
}

function describePublicSsh(
  desired: MachineReachabilityPostureV1['management']['publicSsh'] | null,
  saved: MachineReachabilityPostureV1['management']['publicSsh'] | null,
  observed: 'open' | 'closed' | 'unknown',
  machine: string,
): string {
  if (desired?.kind === 'closed' && saved?.kind === 'open')
    return t('machineDetailPage.network.publicSshWillClose');
  const said =
    desired?.kind === 'open'
      ? desired.sourceCidrs.every((cidr) => ANYWHERE_CIDRS.has(cidr))
        ? t('machineDetailPage.network.publicSshOpenAnywhere', {
            port: String(desired.port),
          })
        : t('machineDetailPage.network.publicSshOpen', {
            port: String(desired.port),
            sources: desired.sourceCidrs.join(', '),
          })
      : desired?.kind === 'closed'
        ? t('machineDetailPage.network.publicSshClosed')
        : observed === 'open'
          ? t('machineDetailPage.network.publicSshObservedOpen')
          : observed === 'closed'
            ? t('machineDetailPage.network.publicSshClosed')
            : t('machineDetailPage.network.publicSshUnknown', { machine });
  // The Machine's own answer wins over the saved choice when they differ; unknown is said, never shown as closed.
  // An unsaved choice is the person's, not something the Machine disagrees with.
  if (desired && observed === 'unknown')
    return `${said} · ${t('machineDetailPage.network.notConfirmed', { machine })}`;
  if (desired && saved && observed !== saved.kind)
    return `${said} · ${t(observed === 'open' ? 'machineDetailPage.network.observedOpen' : 'machineDetailPage.network.observedClosed')}`;
  return said;
}

/** Stable keys and selectors only; user-facing provider text comes from the catalog. */
function accessProviderKey(ref: AccessProviderRefV1): string {
  return 'kind' in ref ? ref.id : ref.localId;
}

function privateNetworkKey(
  network: MachinePrivateNetworkObservationV1,
): string {
  return `${accessProviderKey(network.provider)}:${network.networkIdentity ?? network.displayName ?? network.dnsName ?? ''}`;
}

function postureEquals(
  a: MachineReachabilityPostureV1,
  b: MachineReachabilityPostureV1,
): boolean {
  return a === b || sameStrictJsonValue(a, b, { omitUndefinedObjectMembers: true });
}

/** Every address on the internet, IPv4 and IPv6. */
const ANYWHERE_CIDRS = new Set(['0.0.0.0/0', '::/0']);
const DAEMON_STATE_KEYS = {
  ready: 'machineDetailPage.network.daemonReady',
  unavailable: 'machineDetailPage.network.daemonUnavailable',
  unknown: 'machineDetailPage.network.stateUnknown',
} as const;
const PROVIDER_STATE_KEYS = {
  ready: 'machineDetailPage.network.on',
  stopped: 'machineDetailPage.network.stopped',
  needsAuth: 'machineDetailPage.network.needsAuth',
  unavailable: 'machineDetailPage.network.unavailable',
  unknown: 'machineDetailPage.network.stateUnknown',
} as const;
const INGRESS_STATE_KEYS = {
  ready: 'machineDetailPage.network.ready',
  needsSetup: 'machineDetailPage.network.needsSetup',
  needsAuth: 'machineDetailPage.network.needsAuth',
  conflict: 'machineDetailPage.network.conflict',
  unavailable: 'machineDetailPage.network.unavailable',
  unknown: 'machineDetailPage.network.stateUnknown',
} as const;
const EXPOSURE_KEYS = {
  local: 'machineDetailPage.network.exposureLocal',
  lan: 'machineDetailPage.network.exposureLan',
  privateNetwork: 'machineDetailPage.network.exposurePrivate',
  public: 'machineDetailPage.network.exposurePublic',
} as const;
const RECOVERY_KIND_KEYS = {
  providerConsole: 'machineDetailPage.network.recoveryConsole',
  tailscaleSsh: 'machineDetailPage.network.recoveryTailscaleSsh',
  explicitSsh: 'machineDetailPage.network.recoveryExplicitSsh',
} as const;
const RECOVERY_EVIDENCE_KEYS = {
  verified: 'machineDetailPage.network.recoveryVerified',
  userAttested: 'machineDetailPage.network.recoveryAttested',
} as const;
const SETTLED_KEYS = {
  applied: 'machineDetailPage.network.applied',
  unchanged: 'machineDetailPage.network.unchanged',
  outcome_unknown: 'machineDetailPage.network.outcomeUnknown',
  saved_not_enforced: 'machineDetailPage.network.savedNotEnforced',
} as const;

/**
 * A joined network's own refusals, stopped before anything changed: its app needs something on the Machine first, or
 * the Agent user is separate. The reachable code is shared with Agent isolation's other checks; a network review only ever means Tailscale's socket.
 */
function describeNetworkReviewRefusal(code: unknown, machine: string): string | null {
  switch (code) {
    case 'needsAuth': return t('machineDetailPage.network.joinNeedsSignIn', { machine });
    case 'provider_not_installed': return t('machineDetailPage.network.joinNotInstalled', { machine });
    case 'provider_unreachable': return t('machineDetailPage.network.joinNotRunning', { machine });
    case 'local_admin_api_accessible': return t('machineDetailPage.network.tailscaleSocketReachable');
    case 'local_admin_api_containment_unavailable': return t('machineDetailPage.network.tailscaleSocketUnverified');
    case 'ssh_open_port_conflict': return t('machineDetailPage.network.sshOpenPortConflict');
    default: return null;
  }
}
