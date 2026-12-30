import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { MachineSetupPackageHoldV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import type { MachineSecurityInspectResultV1 } from '@happier-dev/protocol/machines/security/machineSecurityInspectV1';
import { MACHINE_SETUP_PLAN_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { MACHINE_REBOOT_ACTION_IDS } from '@happier-dev/protocol/machines/rebootActionIdsV1';
import { LOCAL_SERVICE_PUBLIC_PREVIEW_REVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DEPLOYMENT_DOMAINS_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentDomainMutationResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { machineSetupSourceName } from '@/components/machines/setup/machineSetupSourceName';
import { useMachinePresets } from '@/components/settings/machines/managed/useMachinePresets';
import { describeMachineSetupReason } from '@/components/machines/setup/machineSetupReasonText';

import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { ActionConfirmationReviewFacts } from '@/components/approvals/ActionConfirmationReview';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildStoreListingRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import { readLocalServiceActionOutcome } from '@/components/sessions/localServices/localServiceActionOutcome';
import { openActionOperationDetail } from '@/components/inbox/actionOperations/openActionOperationDetail';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { REVEAL_DELAY_MS, useSettingReveal } from '@/components/settings/shell/SettingRow';
import { t } from '@/text';
import { resolveMachineAvailabilityReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import {
  describeActionExecutionPrerequisite,
  resolveActionExecutionErrorMessage,
} from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { UpdateRow } from '@/components/updates/UpdateRow';
import type { UpdateItem } from '@/updates/items/updateItem';
import { useMachineUpdatesRowFacts, type MachineUpdatesRowFacts } from '@/updates/useMachineUpdatesRowFacts';
import { StoreUpdateRow } from '@/components/store/updates/StoreUpdateRow';
import type { MachineAppsAndTools } from '@/updates/buildMachineUpdateGroups';
import { describeMachineRestartBlocked } from '@/sync/domains/machines/restartBlockedCopy';

import { MachineAdminPowerSection } from './MachineAdminPowerSection';
import type { MachineUpdatesScope } from './machineUpdatesActions';
import {
  useMachineSecurityReboot,
  type MachineSecurityReboot,
} from './useMachineSecurityReboot';
import type { useMachineUpdates } from './useMachineUpdates';
import { isMachineUpdatesCheckUnavailable } from './useMachineUpdatesPage';
import type { MachineSecurityGradeSays } from './grade/MachineSecurityGradeSummary';
import {
  useMachineUpdatesReview,
  type MachineUpdatesReview,
} from './useMachineUpdatesReview';

export type MachineUpdatesModel = Omit<ReturnType<typeof useMachineUpdates>, 'projection' | 'publishedUpdates'>;

type MachineSecurityRecovery = NonNullable<Extract<MachineSecurityInspectResultV1['rows'][number], { state: 'unread' }>['recovery']>;
type MachineSecurityRepair = NonNullable<MachineSecurityInspectResultV1['rows'][number]['repair']>;

export type MachineSecurityRepairControls = Readonly<{
  onFix: (repair: MachineSecurityRepair) => void;
  /** A Not checked row's recovery: the Administrator power review brought into view. */
  onRecover: (recovery: MachineSecurityRecovery) => void;
  /** Read the Machine again, fresh: what settles checks Happier hasn't read yet. */
  onRecheck: () => void;
  busy: boolean;
  /** The Machine is being read again; the last result stays up meanwhile. */
  checking: boolean;
  /** Repairs and the Administrator power review need Manage on an online Machine (10-31). */
  canFix: boolean;
  /** Reading the Machine again only needs it online: a Use grantee reads its grade too. */
  canRecheck: boolean;
}>;

export type MachineSecurityControls = Readonly<{
  review: MachineUpdatesReview;
  onPrepare: (scope: MachineUpdatesScope, hold?: MachineSetupPackageHoldV1) => void;
  onApply: () => void;
  onCancel: () => void;
  reboot: MachineSecurityReboot;
  /** False while the Machine's exact installation is not known: a restart can't name what it restarts. */
  canReboot: boolean;
  onReboot: () => void;
  onDismissReboot: () => void;
  onOpenApproval: (artifactId: string) => void;
  onOpenOperation: (operationId: string) => void;
  /** Brings Administrator power into view: the way to the access an install needs. */
  onOpenAdminAccess: () => void;
}>;

/**
 * Machine → Security (Plan 20 updates, Plan 30 restart): what the Machine's package manager has waiting and whether
 * it needs a restart. Facts come from the pushed setup observation (`useMachineUpdates`), read again on open,
 * on pull to refresh and after an install or restart settles; never on a timer.
 */
export function MachineSecuritySection(
  props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    installationId: string | null;
    online: boolean | null;
    refreshKey: number;
    metadataVersion: number;
    metadataReadable: boolean;
    /** Elevation needs Manage (10-31); a Use grantee reads the facts only. */
    canManage: boolean;
    shared: boolean;
    updates: MachineUpdatesModel;
    renderGrade?: (fix: MachineSecurityRepairControls) => React.ReactNode;
    /** What the grade above already says (its offline card, its To fix rows); Updates doesn't say it again. */
    saidAbove?: MachineSecurityGradeSays;
    onOpenRepair?: (repair: MachineSecurityRepair) => void;
    /** How the Machine is reached and who shares it, placed after administrator power (P-M2 order). */
    reach?: React.ReactNode;
    /** Another page asked for Administrator power (its read needs it): bring it into view once, then hand the intent back. */
    revealAdmin?: boolean;
    onRevealHandled?: () => void;
    /** Where "Agents run as" is chosen (the Settings tab); Security links to it instead of a second control. */
    onOpenRunAs?: () => void;
    onOpenSetup: () => void;
  }>,
) {
  const router = useRouter();
  const { updates } = props;
  const { refresh } = updates;
  const repairActions = useMountedActionExecution(props.serverId);
  const [routeRepairPending, setRouteRepairPending] = React.useState(false);
  const reviewRoute = async (repair: Extract<MachineSecurityRepair,
    { actionId: typeof DEPLOYMENT_DOMAINS_REMOVE_ACTION_ID_V1 | typeof LOCAL_SERVICE_PUBLIC_PREVIEW_REVOKE_ACTION_ID_V1 }>) => {
    if (routeRepairPending || !repairActions.binding) return;
    setRouteRepairPending(true);
    try {
      const result = await (repair.actionId === LOCAL_SERVICE_PUBLIC_PREVIEW_REVOKE_ACTION_ID_V1
        ? repairActions.executeForPresentation(repair.actionId, repair.target)
        : repairActions.executeForPresentation(repair.actionId, {
          environmentId: repair.target.environmentId, domainId: repair.target.domainId,
          expectedRevision: repair.target.expectedRevision, expectedDomainRevision: repair.target.expectedDomainRevision,
          serverId: repairActions.binding.scope.serverId, requestKey: randomUUID(),
        }));
      if (!result) return;
      const payload = result.ok ? result.result : result;
      if (result.ok && repair.actionId === DEPLOYMENT_DOMAINS_REMOVE_ACTION_ID_V1) {
        const domain = DeploymentDomainMutationResultV1Schema.parse(result.result);
        if (domain.ok) await refresh('settled');
        else Modal.alert(t('common.requestFailed'), resolveActionExecutionErrorMessage(
          { ...domain, errorCode: domain.error }, t('common.requestFailed'), { closedCodesOnly: true }));
        return;
      }
      const outcome = readLocalServiceActionOutcome(payload);
      if (outcome.kind === 'succeeded') await refresh('settled');
      else if (outcome.kind === 'failed' || outcome.kind === 'outcome_unknown') {
        Modal.alert(t('common.requestFailed'), resolveActionExecutionErrorMessage(payload,
          t('common.requestFailed'), { closedCodesOnly: true }));
      }
    } catch (error) {
      Modal.alert(t('common.requestFailed'), resolveActionExecutionErrorMessage(error,
        t('common.requestFailed'), { closedCodesOnly: true }));
    } finally {
      setRouteRepairPending(false);
    }
  };
  const { happier, store, appsAndTools } = useMachineUpdatesRowFacts({
    serverId: props.serverId,
    machineId: props.machineId,
  });
  const pendingPresets = appsAndTools?.group.presets;
  const presetIds = React.useMemo(() => pendingPresets?.map(preset => preset.presetId) ?? [], [pendingPresets]);
  const hasPendingPresets = presetIds.length > 0;
  const presetServers = React.useMemo(() => hasPendingPresets ? [props.serverId] : [], [hasPendingPresets, props.serverId]);
  const { presetsByServerId } = useMachinePresets(presetServers, undefined, { presetIds });
  const onSettled = React.useCallback(() => {
    void refresh();
  }, [refresh]);
  const onUpdatesSettled = React.useCallback(() => {
    void refresh('settled');
  }, [refresh]);
  const updatesReview = useMachineUpdatesReview({
    serverId: props.serverId,
    machineId: props.machineId,
    onSettled: onUpdatesSettled,
  });
  const reboot = useMachineSecurityReboot({
    serverId: props.serverId,
    machineId: props.machineId,
    installationId: props.installationId,
    onSettled,
  });

  // The page's pull to refresh asks the Machine again; the first render's read is the hook's own.
  const firstRefreshKey = React.useRef(props.refreshKey);
  React.useEffect(() => {
    if (props.refreshKey !== firstRefreshKey.current) void refresh();
  }, [props.refreshKey, refresh]);

  const { prepare, apply, cancel } = updatesReview;
  // Each press of an admin recovery reveals Administrator power again, even when it is already the last one asked.
  const [adminReveal, setAdminReveal] = React.useState(0);
  const adminHost = useSettingReveal(adminReveal > 0 ? String(adminReveal) : null, REVEAL_DELAY_MS);
  const controls: MachineSecurityControls = {
    review: updatesReview.review,
    onPrepare: (scope, hold) => {
      void prepare(scope, hold);
    },
    onApply: () => {
      void apply();
    },
    onCancel: cancel,
    reboot: reboot.reboot,
    canReboot: props.installationId !== null,
    onReboot: () => {
      void reboot.start();
    },
    onDismissReboot: reboot.dismiss,
    onOpenApproval: (artifactId) =>
      router.push(buildApprovalHref(artifactId, props.serverId) as never),
    onOpenOperation: (operationId) =>
      openActionOperationDetail({ serverId: props.serverId, operationId }),
    onOpenAdminAccess: () => setAdminReveal((count) => count + 1),
  };
  const { revealAdmin, onRevealHandled } = props;
  React.useEffect(() => {
    if (!revealAdmin) return;
    setAdminReveal((count) => count + 1);
    onRevealHandled?.();
  }, [revealAdmin, onRevealHandled]);
  const fix: MachineSecurityRepairControls = {
    canFix: props.canManage && props.online === true,
    canRecheck: props.online === true,
    checking: updates.refreshing,
    busy: isMachineUpdateReviewBusy(controls.review) || updates.refreshing || routeRepairPending
      || controls.reboot.kind === 'starting' || controls.reboot.kind === 'restarting',
    onRecover: () => setAdminReveal((count) => count + 1),
    // A fresh read, never the settled one: the person asked the Machine again.
    onRecheck: () => { void refresh(); },
    onFix: (repair) => {
      if (repair.actionId === MACHINE_SETUP_PLAN_ACTION_ID_V1) {
        if ('scope' in repair.inputHints) controls.onPrepare(repair.inputHints.scope);
        else if (repairActions.binding) {
          const scope = repairActions.binding.scope;
          router.push(buildStoreListingRoute({ type: 'software', value: repair.inputHints.recipe,
            target: { scope, machine: { serverIdentityId: scope.serverId, machineId: repair.target.machineId } } }) as never);
        }
      } else if (repair.actionId === MACHINE_REBOOT_ACTION_IDS[0]) {
        if (controls.canReboot) controls.onReboot();
      } else if (repair.actionId === LOCAL_SERVICE_PUBLIC_PREVIEW_REVOKE_ACTION_ID_V1
        || repair.actionId === DEPLOYMENT_DOMAINS_REMOVE_ACTION_ID_V1) {
        void reviewRoute(repair);
      } else props.onOpenRepair?.(repair);
    },
  };
  return (
    <>
      {props.renderGrade?.(fix)}
      <View ref={adminHost.hostRef} nativeID="machine-security-admin-power" collapsable={false}>
      <MachineAdminPowerSection
        serverId={props.serverId}
        machineId={props.machineId}
        machineName={props.machineName}
        online={props.online}
        refreshKey={props.refreshKey}
        metadataVersion={props.metadataVersion}
        metadataReadable={props.metadataReadable}
        canManage={props.canManage}
        shared={props.shared}
        onOpenApproval={controls.onOpenApproval}
        {...(props.onOpenRunAs ? { onOpenRunAs: props.onOpenRunAs } : {})}
      />
      </View>
      {props.reach}
      <MachineSecurityView
        updates={updates}
        machineName={props.machineName}
        online={props.online}
        controls={controls}
        canManage={props.canManage}
        saidAbove={props.saidAbove}
        happier={happier}
        store={store}
        appsAndTools={appsAndTools ? {
          ...appsAndTools, onOpenSetup: props.onOpenSetup, presetCatalog: presetsByServerId[props.serverId] ?? [],
        } : null}
        serverId={props.serverId}
      />
    </>
  );
}

function isMachineUpdateReviewBusy(review: MachineUpdatesReview): boolean {
  return review.kind !== 'idle' && review.kind !== 'settled' && review.kind !== 'nothing' && review.kind !== 'failed';
}

export function MachineSecurityView(
  props: Readonly<{
    updates: MachineUpdatesModel;
    machineName: string;
    online: boolean | null;
    controls: MachineSecurityControls;
    /** Installing, restarting and checking need Manage (10-31); a Use grantee reads the pushed facts only. */
    canManage?: boolean;
    /** Happier on this Machine: the Updates surface's own row for it, last in the section. */
    happier?: MachineHappierUpdate | null;
    store?: MachineUpdatesRowFacts['store'];
    appsAndTools?: MachineAppsAndToolsRows | null;
    /** The Machine's Home, for naming what its carried review mentions. */
    serverId?: string | null;
    /** What the grade above already says: its offline card, its To fix updates and restart rows. */
    saidAbove?: MachineSecurityGradeSays;
  }>,
) {
  const { updates, controls, store } = props;
  const { theme } = useUnistyles();
  const canManage = props.canManage ?? true;
  const machine = props.machineName;
  const said = props.saidAbove;
  const status = describeUpdatesStatus(updates, machine, props.online, canManage);
  const busy = isMachineUpdateReviewBusy(controls.review);
  const canCheck = props.online === true && !updates.refreshing;
  // Each fact once: waiting security updates and a needed restart the grade lists under To fix (with their own
  // Review and Restart) leave this section; the offline card's cause is not repeated in its lines.
  const showStatus = !said?.updates;
  const showRestart = controls.reboot.kind !== 'idle' || (updates.rebootNeeded === true && !said?.restart);
  const held = updates.observation?.heldPackages ?? [];
  const appsAndTools = props.appsAndTools;
  const hasRows = showStatus || showRestart || held.length > 0 || Boolean(props.happier)
    || Boolean(store?.items.length || appsAndTools?.group.items.length || appsAndTools?.group.presets.length);
  return (
    <View testID="machine-security">
      <UpdatesFreshness
        updates={updates}
        machineName={machine}
        online={props.online}
        canManage={canManage}
        offlineSaidAbove={said?.offline === true}
      />
      {hasRows ? <ItemGroup
        testID="machine-security-updates-group"
        title={t('machineDetailPage.security.updatesTitle')}
        // It tells when to press Install now, so it stands only while there is something to install.
        description={showStatus && status.install && canManage && props.online === true ? t('machineDetailPage.security.updatesDescription') : undefined}
        action={
          updates.stale ? undefined : (
            <TextLinkButton
              testID="machine-security-check-again"
              label={t('machineDetailPage.security.checkAgain')}
              size="meta"
              disabled={!canCheck}
              onPress={() => {
                void updates.refresh();
              }}
            />
          )
        }
      >
        {showStatus ? <Item
          testID="machine-security-updates"
          title={status.title}
          icon={<Icon name="shield-check" size={ICON_SIZE.xl} color={theme.colors.text.secondary} />}
          subtitle={said?.offline && props.online !== true && updates.observation === null ? undefined : status.subtitle}
          loading={status.loading}
          showChevron={false}
          accessoryLayout="adaptive"
          rightElement={
            status.install && canManage && props.online === true ? (
              <RoundButton
                testID="machine-security-install"
                size="small"
                display="secondary"
                title={t('machineDetailPage.security.installNow')}
                disabled={busy}
                onPress={() => controls.onPrepare(status.install!)}
              />
            ) : undefined
          }
        /> : null}
        {held.map(name => (
          <Item
            key={name}
            testID={`machine-security-held-${name}`}
            title={name}
            subtitle={t('machineDetailPage.security.heldPackageReason')}
            icon={<Icon name="lock" size={ICON_SIZE.xl} color={theme.colors.text.secondary} />}
            showChevron={false}
            accessoryLayout="adaptive"
            rightElement={canManage && props.online === true ? (
              <RoundButton
                testID={`machine-security-release-${name}`}
                size="small"
                display="secondary"
                title={t('machineDetailPage.security.releaseHold')}
                disabled={busy}
                onPress={() => controls.onPrepare('all', { name, operation: 'release' })}
              />
            ) : undefined}
          />
        ))}
        {/* Decided here, not inside the row: the group's child walk counts a row that renders nothing and draws its divider. */}
        {showRestart ? (
          <RestartRow
            machineName={machine}
            online={props.online}
            controls={controls}
            canManage={canManage}
          />
        ) : null}
        {props.happier ? (
          <UpdateRow
            item={props.happier.item}
            where={machine}
            presentation="screen"
            secondaryAction
            onRun={props.happier.onRun}
            sessionsRunning={props.happier.sessionsRunning}
          />
        ) : null}
        {store?.items.map(entry => (
          <StoreUpdateRow key={entry.key} entry={entry} host={store.host} rowRole="item" testID={`machine-security-store-${entry.key}`} />
        ))}
        {appsAndTools?.group.items.map(item => (
          <UpdateRow key={item.id} item={item} where={machine} presentation="screen" secondaryAction onRun={appsAndTools.onRun} />
        ))}
        {appsAndTools?.group.presets.map(preset => (
          <Item key={preset.presetId} testID={`machine-security-preset-${preset.presetId}`}
            title={machineSetupSourceName({ kind: 'accountPreset', presetId: preset.presetId }, appsAndTools.presetCatalog,
              t('machinePresets.setup.tab.attachedPreset'))}
            subtitle={t('machinePresets.setup.tab.newerRevision', { revision: preset.presetRevision })}
            onPress={appsAndTools.onOpenSetup} />
        ))}
      </ItemGroup> : null}
      <UpdatesReviewHost review={controls.review}>
        <UpdatesReviewCard machineName={machine} controls={controls} serverId={props.serverId ?? null}
          canHold={canManage && props.online === true} />
      </UpdatesReviewHost>
    </View>
  );
}

export type MachineHappierUpdate = Readonly<{
  item: UpdateItem;
  onRun: (item: UpdateItem) => void;
  sessionsRunning: boolean;
}>;

type MachineAppsAndToolsRows = Readonly<{
  group: MachineAppsAndTools;
  onRun: (item: UpdateItem) => void;
  onOpenSetup: () => void;
  presetCatalog: Parameters<typeof machineSetupSourceName>[1];
}>;

type UpdatesStatus = Readonly<{
  title: string;
  subtitle?: string;
  loading?: boolean;
  install: MachineUpdatesScope | null;
}>;

/** The one status line: counts the Machine reported, or what it couldn't say. A missing count is never zero. */
export function describeUpdatesStatus(
  updates: MachineUpdatesModel,
  machine: string,
  online: boolean | null,
  canManage = true,
): UpdatesStatus {
  const s = 'machineDetailPage.security' as const;
  const security = updates.pendingSecurity;
  const all = updates.pendingAll;
  // A Use grantee can't ask the Machine; without pushed facts there is nothing to show but who can.
  if (updates.observation === null && !canManage) {
    return { title: t(`${s}.needsManage`, { machine }), install: null };
  }
  if (updates.observation === null) {
    if (
      updates.status === 'unknown' &&
      online === true &&
      updates.read.kind !== 'failed'
    ) {
      return {
        title: t(`${s}.checking`, { machine }),
        loading: true,
        install: null,
      };
    }
    if (online !== true)
      return {
        title: t(`${s}.notCheckedTitle`),
        subtitle: t(`${s}.offlineReason`, { machine }),
        install: null,
      };
    return {
      title: t(`${s}.uncheckedTitle`),
      subtitle: describeReason(updates.reason),
      install: null,
    };
  }
  if (updates.status === 'unsupported') {
    return {
      title: t(`${s}.unsupportedTitle`, { machine }),
      subtitle: t(`${s}.unsupportedReason`),
      install: null,
    };
  }
  if (updates.status === 'drifted' && updates.reason === 'native_effect_failed') {
    return {
      title: t(`${s}.installFailed`, { machine }),
      // Not a failed check: the interrupted install is what Install now reviews and finishes first.
      subtitle: t(`${s}.installUnfinishedReason`),
      install: 'all',
    };
  }
  const counted = describeUpdateCounts(security, all);
  if (counted) return counted;
  if (isMachineUpdatesCheckUnavailable(updates.status)) {
    return {
      title: t(`${s}.uncheckedTitle`),
      subtitle: describeReason(updates.reason),
      install: null,
    };
  }
  return {
    title: t(`${s}.countsUnknownTitle`),
    subtitle: t(`${s}.countsUnknown`),
    install: null,
  };
}

/**
 * The words for the counts a Machine reported: how many updates are for security and how many in all. One owner for the
 * Security tab's updates line and the grade's updates row; a missing count is never zero. Null when neither count says.
 */
export function describeUpdateCounts(security: number | null, all: number | null): UpdatesStatus | null {
  const s = 'machineDetailPage.security' as const;
  if (security !== null && security > 0) {
    return {
      title: t(`${s}.securityWaiting`, { count: security }),
      subtitle:
        all !== null && all > security
          ? t(`${s}.inAll`, { count: all })
          : undefined,
      install: 'security',
    };
  }
  if (security === 0) {
    if (all === 0)
      return {
        title: t(`${s}.upToDate`),
        subtitle: t(`${s}.nothingWaiting`),
        install: null,
      };
    if (all !== null)
      return {
        title: t(`${s}.noSecurityWaiting`),
        subtitle: t(`${s}.othersWaiting`, { count: all }),
        install: 'all',
      };
    return {
      title: t(`${s}.noSecurityWaiting`),
      subtitle: t(`${s}.othersUnknown`),
      install: null,
    };
  }
  // The Machine didn't say how many are for security.
  if (all === 0)
    return {
      title: t(`${s}.upToDate`),
      subtitle: t(`${s}.nothingWaiting`),
      install: null,
    };
  if (all !== null)
    return {
      title: t(`${s}.updatesWaiting`, { count: all }),
      subtitle: t(`${s}.securityUnknown`),
      install: 'all',
    };
  return null;
}

/** Setup's own reason copy (one owner with the Setup tab's recipe rows). */
const describeReason = describeMachineSetupReason;

/** Retained counts stay at full strength; one line says why they may be old. */
function UpdatesFreshness(
  props: Readonly<{
    updates: MachineUpdatesModel;
    machineName: string;
    online: boolean | null;
    canManage: boolean;
    /** The grade card above already says the Machine isn't answering; this line only says how old the facts are. */
    offlineSaidAbove?: boolean;
  }>,
) {
  const { updates } = props;
  if (!updates.stale) return null;
  const s = 'machineDetailPage.security' as const;
  const offline = props.online !== true;
  if (!offline && !props.canManage) {
    return (
      <ItemGroup surface="none">
        <SurfaceFreshnessLine
          testID="machine-security-stale"
          glyph="lock"
          reason={t(`${s}.staleNeedsManage`, { machine: props.machineName })}
        />
      </ItemGroup>
    );
  }
  const unavailable = isMachineUpdatesCheckUnavailable(updates.status);
  const reason = offline
    ? props.offlineSaidAbove ? t(`${s}.staleFromLastCheck`) : t(`${s}.staleOffline`, { machine: props.machineName })
    : updates.refreshing
      ? t(`${s}.staleRefreshing`)
      : unavailable
        ? t(`${s}.staleUnavailable`, { reason: describeReason(updates.reason) })
        : t(`${s}.staleFailed`);
  return (
    <ItemGroup surface="none">
      <SurfaceFreshnessLine
        testID="machine-security-stale"
        reason={reason}
        busy={updates.refreshing}
        tone={!offline && !updates.refreshing ? 'warning' : 'neutral'}
        glyph={offline && !props.offlineSaidAbove ? 'cloud-slash' : undefined}
        action={
          offline || updates.refreshing
            ? undefined
            : {
                label: t('machineDetailPage.security.checkAgain'),
                onPress: () => {
                  void updates.refresh();
                },
              }
        }
      />
    </ItemGroup>
  );
}

/** The restart is its own row and its own decision: shown when the Machine says it needs one, or while one runs. */
function RestartRow(
  props: Readonly<{
    machineName: string;
    online: boolean | null;
    controls: MachineSecurityControls;
    canManage: boolean;
  }>,
) {
  const { reboot } = props.controls;
  const machine = props.machineName;
  const { theme } = useUnistyles();
  // Every row in Updates names what it updates with its mark, as the Updates surface's own rows do.
  const restartIcon = <Icon name="arrows-clockwise" size={ICON_SIZE.xl} color={theme.colors.text.secondary} />;
  const s = 'machineDetailPage.security' as const;
  const restartButton = !props.canManage ? undefined : (
    <RoundButton
      testID="machine-security-restart-start"
      size="small"
      display="secondary"
      title={t(`${s}.restart`)}
      disabled={props.online !== true || !props.controls.canReboot}
      loading={reboot.kind === 'starting' && reboot.approval === null}
      onPress={props.controls.onReboot}
    />
  );
  switch (reboot.kind) {
    case 'restarting':
      return (
        <Item
          testID="machine-security-restart"
          icon={restartIcon}
          title={t(`${s}.restartingTitle`, { machine })}
          subtitle={t(`${s}.restartingReason`)}
          loading
          showChevron={false}
          onPress={() => props.controls.onOpenOperation(reboot.operationId)}
        />
      );
    case 'blocked':
      return (
        <Item
          testID="machine-security-restart"
          icon={restartIcon}
          title={t(`${s}.restartBlockedTitle`, { machine })}
          subtitle={describeMachineRestartBlocked(reboot.reasons)}
          showChevron={false}
          rightElement={restartButton}
          accessoryLayout="adaptive"
        />
      );
    case 'settled':
      return (
        <Item
          testID="machine-security-restart"
          icon={restartIcon}
          title={t(
            reboot.state === 'succeeded'
              ? `${s}.restarted`
              : `${s}.restartFailed`,
            { machine },
          )}
          subtitle={
            reboot.state === 'succeeded'
              ? undefined
              : t(`${s}.restartFailedReason`)
          }
          showChevron={false}
          onPress={() => props.controls.onOpenOperation(reboot.operationId)}
        />
      );
    case 'failed':
      return (
        <Item
          testID="machine-security-restart"
          icon={restartIcon}
          title={t(`${s}.restartFailed`, { machine })}
          subtitle={resolveActionExecutionErrorMessage({ code: reboot.code }, t(`${s}.restartFailedReason`))}
          showChevron={false}
          rightElement={restartButton}
          accessoryLayout="adaptive"
        />
      );
    default:
      return (
        <>
          <Item
            testID="machine-security-restart"
            icon={restartIcon}
            title={t(`${s}.restartNeededTitle`)}
            subtitle={t(
              props.controls.canReboot ? `${s}.restartNeededReason` : `${s}.restartNoInstallation`,
            )}
            showChevron={false}
            rightElement={restartButton}
          accessoryLayout="adaptive"
          />
          {reboot.kind === 'starting' && reboot.approval ? (
            <ActionApprovalPendingNotice
              testID="machine-security-restart-approval"
              message={t(`${s}.restartApproval`)}
              onOpenApproval={() =>
                props.controls.onOpenApproval(reboot.approval!.artifactId)
              }
            />
          ) : null}
        </>
      );
  }
}

/**
 * Where the review opens: under Updates, which can be far below the control that opened it (the grade's Fix sits at the
 * top of the page). Each review that opens is brought into view there, so the press always shows its result.
 */
function UpdatesReviewHost(props: Readonly<{ review: MachineUpdatesReview; children: React.ReactNode }>) {
  const { review } = props;
  const opened = review.kind === 'idle' ? null
    : `${review.scope}:${review.hold ? `${review.hold.operation}:${review.hold.name}` : ''}`;
  const { hostRef } = useSettingReveal(opened, REVEAL_DELAY_MS);
  return <View ref={hostRef} nativeID="machine-security-review" collapsable={false}>{props.children}</View>;
}

/** The reviewed install opens under the section: exactly what the Machine planned, then its own progress. */
function UpdatesReviewCard(
  props: Readonly<{ machineName: string; controls: MachineSecurityControls; serverId: string | null; canHold: boolean }>,
) {
  const { review } = props.controls;
  const machine = props.machineName;
  const s = 'machineDetailPage.security' as const;
  const hold = review.kind === 'idle' ? undefined : review.hold;
  const holdLabel = hold ? t(hold.operation === 'hold' ? `${s}.holdPackage` : `${s}.releaseHold`) : null;
  switch (review.kind) {
    case 'idle':
      return null;
    case 'nothing':
      return (
        <ItemGroup surface="none">
          <SurfaceStateCard
            testID="machine-security-nothing"
            kind="success"
            layout="inline"
            size="line"
            title={t(`${s}.nothingToInstall`, { machine })}
            secondaryAction={{
              label: t('common.close'),
              onPress: props.controls.onCancel,
            }}
          />
        </ItemGroup>
      );
    case 'failed':
      return (
        <ItemGroup surface="none">
          <SurfaceStateCard
            testID="machine-security-review-failed"
            kind="error"
            layout="inline"
            title={hold ? t(`${s}.packageHoldFailed`, { name: hold.name }) : t(
              review.during === 'apply'
                ? `${s}.applyFailed`
                : `${s}.prepareFailed`,
              { machine },
            )}
            diagnosticCode={review.failure.errorCode}
            action={{
              label: t('common.retry'),
              onPress: () => hold ? props.controls.onPrepare(review.scope, hold) : props.controls.onPrepare(review.scope),
            }}
            secondaryAction={{
              label: t('common.cancel'),
              onPress: props.controls.onCancel,
            }}
          />
        </ItemGroup>
      );
    case 'installing':
      return (
        <ItemGroup
          testID="machine-security-installing"
          title={holdLabel ?? t(`${s}.installingTitle`, { count: review.count })}
        >
          <Item
            testID="machine-security-installing-row"
            title={hold?.name ?? t(`${s}.installingRow`, { machine })}
            loading
            showChevron={false}
            onPress={() => props.controls.onOpenOperation(review.operationId)}
          />
        </ItemGroup>
      );
    case 'settled': {
      const fallback = hold
        ? t(review.state === 'succeeded' ? `${s}.packageHoldChanged` : `${s}.packageHoldFailed`, { name: hold.name })
        : t(review.state === 'succeeded' ? `${s}.installed` : `${s}.installFailed`, { machine });
      const title = resolveMachineAvailabilityReasonCopy(review.failure?.errorCode, machine)
        ?? resolveActionExecutionErrorMessage(review.failure, fallback, { closedCodesOnly: true });
      return (
        <ItemGroup surface="none">
          <SurfaceStateCard
            testID="machine-security-installed"
            kind={review.state === 'succeeded' ? 'success' : 'error'}
            layout="inline"
            size="line"
            title={title}
            diagnosticCode={review.failure?.errorCode}
            action={{
              label: t(`${s}.showDetails`),
              onPress: () => props.controls.onOpenOperation(review.operationId),
            }}
            secondaryAction={{
              label: t('common.close'),
              onPress: props.controls.onCancel,
            }}
          />
        </ItemGroup>
      );
    }
    default: {
      const approval = review.kind === 'review' ? null : review.approval;
      // The Machine's own review of this install: this step is its confirmation, so Install answers it.
      const confirmation = review.kind === 'applying' ? review.confirmation : null;
      const packages = review.kind === 'preparing' ? [] : review.packages;
      const prerequisite = review.kind === 'review'
        ? describeActionExecutionPrerequisite(review.setupReview?.administratorUnavailable?.reasonCode)
        : null;
      // Missing administrator access is set on this same page: the review leads there instead of a dead Install.
      const needsAdminAccess = prerequisite?.recovery === 'machine_security';
      return (
        <>
        <ItemGroup
          testID="machine-security-review-card"
          title={holdLabel ?? t(
            review.scope === 'security'
              ? `${s}.reviewTitleSecurity`
              : `${s}.reviewTitleAll`,
            { machine },
          )}
          description={needsAdminAccess ? t(`${s}.installNeedsAdmin`) : prerequisite?.message ?? confirmation?.summary ?? (hold
            ? (hold.operation === 'hold' ? t(`${s}.heldPackageReason`) : undefined)
            : t(`${s}.reviewDescription`))}
        >
          {review.kind === 'preparing' ? (
            <Item
              testID="machine-security-preparing"
              title={t(`${s}.preparing`, { machine })}
              loading
              showChevron={false}
            />
          ) : hold ? (
            <Item title={hold.name} showChevron={false} />
          ) : (
            packages.map((item) => (
              <Item
                key={item.name}
                testID={`machine-security-package-${item.name}`}
                title={item.name}
                detail={item.version ?? undefined}
                showChevron={false}
                accessoryLayout="adaptive"
                // Holding is rare: it waits in the row's … menu, not as a button on every package.
                rightElement={props.canHold && review.kind === 'review' && review.canHold && !item.recipeTool && item.version !== null ? (
                  <ItemRowActions
                    title={item.name}
                    overflowOnly
                    overflowTriggerTestID={`machine-security-package-${item.name}.more`}
                    actions={[{
                      id: 'hold',
                      title: t(`${s}.holdPackage`),
                      icon: 'lock',
                      onPress: () => props.controls.onPrepare(review.scope, { name: item.name, operation: 'hold' }),
                    }]}
                  />
                ) : undefined}
              />
            ))
          )}
          {approval ? (
            <ActionApprovalPendingNotice
              testID="machine-security-approval"
              message={t(`${s}.approvalWaiting`)}
              onOpenApproval={() =>
                props.controls.onOpenApproval(approval.artifactId)
              }
            />
          ) : null}
        </ItemGroup>
        {confirmation ? (
          <ActionConfirmationReviewFacts actionId={confirmation.actionId} actionArgs={confirmation.actionArgs}
            summaryPlacement="host"
            preview={confirmation.preview} serverId={props.serverId} testID="machine-security-confirmation" />
        ) : null}
        {/* The decision sits after the review's sheet (SectionButtonRow contract), not inside it. */}
        <ItemGroup surface="none">
          <SectionButtonRow>
            {needsAdminAccess ? (
              <RoundButton
                testID="machine-security-review-admin-access"
                size="small"
                title={t(`${s}.grade.recoverAdminAccess`)}
                onPress={props.controls.onOpenAdminAccess}
              />
            ) : <RoundButton
              testID="machine-security-apply"
              size="small"
              title={holdLabel ?? t(`${s}.installCount`, { count: packages.length })}
              disabled={(review.kind !== 'review' && !confirmation) || prerequisite !== null}
              {...(prerequisite ? { accessibilityHint: prerequisite.message } : {})}
              loading={review.kind === 'applying' && approval === null && !confirmation}
              onPress={props.controls.onApply}
            />}
            <RoundButton
              testID="machine-security-cancel"
              size="small"
              display="secondary"
              title={t('common.cancel')}
              onPress={props.controls.onCancel}
            />
          </SectionButtonRow>
        </ItemGroup>
        </>
      );
    }
  }
}
