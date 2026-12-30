import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
  AlwaysOnPlacementChoice,
  type AlwaysOnPlacement,
} from '@happier-dev/plugin-ui/components';
import { buildHealthCheckMonitorPlacementInputV1 } from '@happier-dev/protocol/automations/automationApiV3';
import type { HealthCheckDefinitionV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { alwaysOnOutcomeLine, useAlwaysOnOffer } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import type { ManagedConfiguredCheckRow } from '@/components/store/inventory/managedOperationalInventory';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import type { HealthCheckMonitorPlacementEditSeed } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { findHomeCopy, moveHealthCheckToHome, moveHealthCheckToMachine } from '@/sync/ops/plans/moveHealthCheck';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { Modal } from '@/modal';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { serviceCheckEnabled } from './serviceCheckPresentation';
import { buildServiceCheckHref } from './deploymentNavigation';
import { homeCheckAddressHint } from './HomeCheckSheet';
import { describeHomeCheckRoom } from './homeCheckRoom';

const TEST_ID = 'services.check.settings.placement';
const h = 'projects.deployments.monitoring.homeCheck' as const;

/**
 * The Home answers with the trigger's new revision only: its Automation is read again through its owner (a
 * trigger-only change keeps the recipe revision).
 */
export async function readSavedCheckAgain(lifetime: ServerAccountScopeLifetime, automationId: string): Promise<void> {
  publishHomeAccountChange(lifetime.scope.serverId, [automationId], { changeKinds: ['automation'] });
  const focused = captureActiveServerAccountScopeLifetime();
  if (focused && areServerAccountScopesEqual(focused.scope, lifetime.scope)) {
    await sync.refreshAutomationDefinitionDetail(automationId, { afterTriggerMutation: true }).catch(() => null);
  }
}

/** The computer already treated this failure as one, so the Home starts nothing for it a second time. */
function readKnownFailure(row: ManagedConfiguredCheckRow, check: HealthCheckDefinitionV1 | undefined): 'down' | 'degraded' | undefined {
  if (!check || !serviceCheckEnabled(row) || row.lastResults.kind !== 'available') return undefined;
  const last = row.lastResults.checks.find(candidate => candidate.checkId === check.checkId);
  const status = last?.result.status;
  return (status === 'down' || status === 'degraded') && (last?.failureStreak ?? 0) >= check.consecutiveFailuresBeforeAlerting ? status : undefined;
}

type Keyed<T> = Readonly<{ key: string; value: T }>;

/**
 * "Check from" (lab: Always-On monitoring): one of the person's machines, or Always-On on the active Home, through the
 * one placement choice every Always-On surface uses. The Machine row keeps the check's own Machine setting inside it.
 * A Home without Always-On, or a check whose placement this Account cannot read, keeps the Machine setting alone.
 * A change applies on its own press and says its typed outcome in place; a moved check opens where it is saved now. With Always-On active the Home row
 * says how many cloud checks are in use; moving one more standalone check there when they are all in use opens the check pack in
 * the row and the press buys it first. A purchase this app cannot make here (App Store 3.1.1(a)) shows no priced press.
 */
export function ServiceCheckPlacement(props: Readonly<{
  row: ManagedConfiguredCheckRow;
  lifetime: ServerAccountScopeLifetime | null;
  /** The one check the page shows, of the several a computer's source can hold. */
  checkId: string | null;
  placementSeed: HealthCheckMonitorPlacementEditSeed | null;
  onPlacementChanged: () => void;
  /** The check's own Machine setting; `chosen` when it stands inside the choice, which then names the field. */
  machineDetail: (chosen: boolean) => React.ReactNode;
}>) {
  const { row, lifetime, checkId, placementSeed: seed, onPlacementChanged } = props;
  const router = useRouter();
  const key = JSON.stringify([row.scope.serverId, row.scope.accountId, row.automationId, row.triggerId]);
  const offer = useAlwaysOnOffer(row.scope.serverId, { enabled: Boolean(lifetime) });
  const [choice, setChoice] = React.useState<Keyed<AlwaysOnPlacement> | null>(null);
  const [outcome, setOutcome] = React.useState<Keyed<string> | null>(null);
  const [applying, setApplying] = React.useState(false);
  const onChange = React.useCallback((placement: AlwaysOnPlacement) => {
    setOutcome(null);
    setChoice({ key, value: placement });
  }, [key]);

  if (offer.kind === 'unavailable' || !seed) return <>{props.machineDetail(false)}</>;
  const saved: AlwaysOnPlacement = seed.placement === 'home' ? 'alwaysOn' : 'machine';
  const value = choice?.key === key ? choice.value : saved;
  const home = offer.homeName;
  const subject = seed.placement === 'machine' ? seed.source.config.subject : seed.subject;
  const check = seed.placement === 'machine' ? seed.source.config.checks.find(candidate => candidate.checkId === checkId) : undefined;
  const homeNotice = seed.placement === 'machine' && value === 'alwaysOn' && (!check || !buildHealthCheckMonitorPlacementInputV1({
    automationId: seed.automationId, triggerId: seed.source.triggerId, expectedRevision: null, check, subject,
  })) ? t('alwaysOnLookAfter.monitorHomeUnsupported', { home }) : null;
  const homeRoom = !homeNotice && (value === 'alwaysOn' || seed.placement === 'machine')
    ? describeHomeCheckRoom(offer, subject) : null;
  const room = value === 'alwaysOn' ? homeRoom : null;
  const halfMoved = seed.placement === 'machine' && findHomeCopy(seed, checkId) !== undefined;
  // Only a check that moves to the Home needs room there; one already on it keeps its place.
  const moving = value !== saved && !halfMoved ? room : null;
  // The Home runs no check for an account without any allowance, also not one it already has.
  const lapsed = seed.placement === 'home' && room?.startsPlan === true && room.usage === null;
  // Either place takes a check by running it, which a check that is off must not do.
  const offNotice = value !== saved && !halfMoved && !serviceCheckEnabled(row) ? t(`${h}.moveWhenOn`) : null;
  // A check no machine made has none to go back to (moveHealthCheckToMachine refuses it): said at the choice, before Save.
  const machineNotice = seed.placement === 'home' && value === 'machine' && (!seed.machineSource || seed.definition.kind === 'daemon_offline')
    ? t('alwaysOnLookAfter.monitorNeedsMachine', { home }) : null;
  const canApply = value !== saved && !moving?.blocked && offNotice === null && machineNotice === null && homeNotice === null;
  const notice = machineNotice ?? homeNotice ?? offNotice ?? (outcome?.key === key ? outcome.value
    : moving?.notice ?? (lapsed ? t('alwaysOnLookAfter.needsAlwaysOn', { home }) : null));
  const apply = async () => {
    if (applying || !lifetime?.isCurrent()) return;
    setApplying(true);
    let line: string | null;
    let settled = true;
    try {
      const result = seed.placement === 'home' ? await moveHealthCheckToMachine({ lifetime, seed })
        : await moveHealthCheckToHome({ lifetime, offer, seed, checkId: checkId ?? '', previousStatus: readKnownFailure(row, check) });
      if (result.kind === 'moved') {
        if (!lifetime.isCurrent()) return;
        await readSavedCheckAgain(lifetime, row.automationId);
        if (!lifetime.isCurrent()) return;
        router.replace(buildServiceCheckHref({ serverId: lifetime.scope.serverId, automationId: row.automationId, triggerId: result.triggerId, checkId: result.checkId }));
        if (result.startError) void Modal.alert(t('workflows.triggers.section.saveFailed'), resolveWorkflowProblemPresentation(result.startError).message);
        return;
      }
      line = alwaysOnOutcomeLine(result, home);
      settled = result.kind === 'runsInBoth';
    } catch (error) {
      line = resolveWorkflowProblemPresentation(error).message;
    } finally {
      setApplying(false);
    }
    if (!lifetime.isCurrent()) return;
    setOutcome(line ? { key, value: line } : null);
    if (settled) {
      await readSavedCheckAgain(lifetime, row.automationId);
      if (lifetime.isCurrent()) onPlacementChanged();
    }
  };
  return (
    <View testID={TEST_ID} style={styles.body}>
      <Text variant="label" style={styles.label}>{t('projects.deployments.services.checkFrom')}</Text>
      <CorePluginUiPresentationScope>
        <AlwaysOnPlacementChoice offer={offer} value={value} onChange={onChange} focus="monitoring"
          machineDescription={t('alwaysOnLookAfter.monitorOnMachine')}
          alwaysOnDescription={t('alwaysOnLookAfter.monitorOnHome', { home })}
          machineDetail={props.machineDetail(true)} accessibilityLabel={t('projects.deployments.services.checkFrom')}
          alwaysOnDetail={moving?.packDetail}
          showPlanOffer={!halfMoved && homeRoom?.startsPlan === true && (seed.placement === 'machine' || lapsed)}
          disabled={applying} testIDPrefix={TEST_ID} />
      </CorePluginUiPresentationScope>
      {room?.usage ? (
        <Text testID={`${TEST_ID}.usage`} variant="meta" style={styles.usage}>
          {room.usage}
        </Text>
      ) : null}
      {notice ? (
        <SurfaceStateCard testID={`${TEST_ID}.notice`} kind="unavailable" size="line" title={notice} />
      ) : null}
      {canApply && seed.placement === 'machine' ? (
        <Text testID={`${TEST_ID}.moveHint`} variant="meta" style={styles.usage}>
          {[homeCheckAddressHint(seed.sealed === true, check?.name !== undefined), row.native.observationOnly ? t(`${h}.nothingStarts`) : null]
            .filter(Boolean).join(' ')}
        </Text>
      ) : null}
      {canApply ? (
        <View style={styles.actions}>
          <RoundButton testID={`${TEST_ID}.apply`} size="small" loading={applying} disabled={applying}
            title={moving?.chargeTitle ?? t('common.save')}
            onPress={() => void apply()} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create(theme => ({
  // On the sheet's text edge, as a row's content sits (the sheet's own row padding).
  body: { gap: theme.space.s12, paddingHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
    paddingVertical: HAPPIER_PAGE_METRICS.rowPaddingVerticalPx },
  actions: { flexDirection: 'row', justifyContent: 'flex-end' },
  label: { color: theme.colors.text.primary },
  usage: { color: theme.colors.text.secondary },
}));
