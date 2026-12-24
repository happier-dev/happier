import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
  AlwaysOnPlacementChoice,
  type AlwaysOnPlacement,
} from '@happier-dev/plugin-ui/components';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { alwaysOnOutcomeLine, useActiveHomeAlwaysOnOffer } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import type { ManagedConfiguredCheckRow } from '@/components/store/inventory/managedOperationalInventory';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import type { HealthCheckMonitorPlacementEditSeed } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { setHealthCheckMonitorPlacement } from '@/sync/ops/plans/alwaysOnLookAfter';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { describeHomeCheckRoom } from './homeCheckRoom';

const TEST_ID = 'services.check.settings.placement';

/**
 * The Home answers with the trigger's new revision only: its Automation is read again through its owner (a
 * trigger-only change keeps the recipe revision).
 */
export async function readSavedCheckAgain(lifetime: ServerAccountScopeLifetime, automationId: string): Promise<void> {
  publishHomeAccountChange(lifetime.scope.serverId, [automationId], { changeKinds: ['automation'] });
  await sync.refreshAutomationDefinitionDetail(automationId, { afterTriggerMutation: true }).catch(() => null);
}

type Keyed<T> = Readonly<{ key: string; value: T }>;

/**
 * "Check from" (lab: Always-On monitoring): one of the person's machines, or Always-On on the active Home, through the
 * one placement choice every Always-On surface uses. The Machine row keeps the check's own Machine setting inside it.
 * A Home without Always-On, or a check whose placement this Account cannot read, keeps the Machine setting alone.
 * A change applies on its own press and says the Home's typed outcome in place. With Always-On active the Home row
 * says how many cloud checks are in use; moving one more check there when they are all in use opens the check pack in
 * the row and the press buys it first. A purchase this app cannot make here (App Store 3.1.1(a)) shows no priced press.
 */
export function ServiceCheckPlacement(props: Readonly<{
  row: ManagedConfiguredCheckRow;
  placementSeed: HealthCheckMonitorPlacementEditSeed | null;
  onPlacementChanged: () => void;
  /** The check's own Machine setting; `chosen` when it stands inside the choice, which then names the field. */
  machineDetail: (chosen: boolean) => React.ReactNode;
}>) {
  const { row, placementSeed: seed, onPlacementChanged } = props;
  const key = JSON.stringify([row.scope.serverId, row.scope.accountId, row.automationId, row.triggerId]);
  const offer = useActiveHomeAlwaysOnOffer(row.scope.serverId);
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
  const room = value === 'alwaysOn' ? describeHomeCheckRoom(offer) : null;
  // Only a check that moves to the Home needs room there; one already on it keeps its place.
  const moving = value !== saved ? room : null;
  const canApply = value !== saved && !moving?.blocked;
  const notice = outcome?.key === key ? outcome.value : room?.notice ?? null;
  const apply = async () => {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (applying || !lifetime || !areServerAccountScopesEqual(lifetime.scope, row.scope)) return;
    setApplying(true);
    let line: string | null;
    let settled = true;
    try {
      const result = await setHealthCheckMonitorPlacement({ lifetime, offer, seed, placement: value === 'alwaysOn' ? 'home' : 'machine' });
      line = alwaysOnOutcomeLine(result, home);
      settled = result.kind === 'done';
    } catch (error) {
      line = resolveWorkflowProblemPresentation(error).message;
    }
    setApplying(false);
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
