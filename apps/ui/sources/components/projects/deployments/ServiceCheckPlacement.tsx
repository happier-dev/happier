import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { AlwaysOnPlacementChoice, type AlwaysOnPlacement } from '@happier-dev/plugin-ui/components';
import type { AutomationPluginEventDefinitionTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { alwaysOnOutcomeLine, useActiveHomeAlwaysOnOffer } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import type { ManagedConfiguredCheckRow } from '@/components/store/inventory/managedOperationalInventory';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { HealthCheckMonitorPlacementEditSeed } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { setHealthCheckMonitorPlacement, type AlwaysOnLookAfterOutcome } from '@/sync/ops/plans/alwaysOnLookAfter';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { sync } from '@/sync/sync';
import { t } from '@/text';

const TEST_ID = 'services.check.settings.placement';
const REFUSED: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'refused', code: null });

type Keyed<T> = Readonly<{ key: string; value: T }>;

/**
 * The saved check's placement, read through the edit-seed owner only while this Home offers Always-On. A Machine
 * placement's own trigger is kept for the session, so a check moved to the Home here can go back to that Machine.
 */
function usePlacementSeed(row: ManagedConfiguredCheckRow, key: string, enabled: boolean) {
  const revision = row.native.triggers.find(trigger => trigger.id === row.triggerId)?.revision;
  const [read, setRead] = React.useState<Keyed<HealthCheckMonitorPlacementEditSeed | null> | null>(null);
  const [machineTrigger, setMachineTrigger] = React.useState<Keyed<AutomationPluginEventDefinitionTrigger> | null>(null);
  const [generation, setGeneration] = React.useState(0);
  const { automationId, triggerId } = row;
  React.useEffect(() => {
    if (!enabled) return;
    const lifetime = captureActiveServerAccountScopeLifetime();
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && lifetime?.isCurrent() === true;
    sync.getHealthCheckMonitorPlacementEditSeed(automationId, triggerId, controller.signal).then((seed) => {
      if (!current()) return;
      setRead({ key, value: seed });
      if (seed?.placement === 'machine') setMachineTrigger({ key, value: seed.trigger });
    }, () => {
      if (current()) setRead({ key, value: null });
    });
    return () => controller.abort();
  }, [enabled, key, automationId, triggerId, revision, generation]);
  const reread = React.useCallback(() => setGeneration(value => value + 1), []);
  return {
    seed: read?.key === key ? read.value : null,
    machineTrigger: machineTrigger?.key === key ? machineTrigger.value : null,
    reread,
  };
}

/**
 * "Check from" (lab: Always-On monitoring): one of the person's machines, or Always-On on the active Home, through the
 * one placement choice every Always-On surface uses. The Machine row keeps the check's own Machine setting inside it.
 * A Home without Always-On, or a check whose placement this Account cannot read, keeps the Machine setting alone.
 * A change applies on its own press and says the Home's typed outcome in place.
 */
export function ServiceCheckPlacement(props: Readonly<{ row: ManagedConfiguredCheckRow; machineDetail: React.ReactNode }>) {
  const { row } = props;
  const key = JSON.stringify([row.scope.serverId, row.scope.accountId, row.automationId, row.triggerId]);
  const offer = useActiveHomeAlwaysOnOffer(row.scope.serverId);
  const { seed, machineTrigger, reread } = usePlacementSeed(row, key, offer.kind !== 'unavailable');
  const [choice, setChoice] = React.useState<Keyed<AlwaysOnPlacement> | null>(null);
  const [outcome, setOutcome] = React.useState<Keyed<string> | null>(null);
  const [applying, setApplying] = React.useState(false);
  const onChange = React.useCallback((placement: AlwaysOnPlacement) => {
    setOutcome(null);
    setChoice({ key, value: placement });
  }, [key]);

  if (offer.kind === 'unavailable' || !seed) return <>{props.machineDetail}</>;
  const saved: AlwaysOnPlacement = seed.placement === 'home' ? 'alwaysOn' : 'machine';
  const value = choice?.key === key ? choice.value : saved;
  const home = offer.homeName;
  const startsPlan = value === 'alwaysOn' && offer.kind === 'hosted' && offer.status === 'available';
  const price = offer.kind === 'hosted' ? offer.price?.amount : undefined;
  const apply = async () => {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (applying || !lifetime || !areServerAccountScopesEqual(lifetime.scope, row.scope)) return;
    setApplying(true);
    const result = await setHealthCheckMonitorPlacement({ scope: lifetime.scope, offer, seed, machineTrigger,
      placement: value === 'alwaysOn' ? 'home' : 'machine' }).catch(() => REFUSED);
    setApplying(false);
    if (!lifetime.isCurrent()) return;
    const line = alwaysOnOutcomeLine(result, home);
    setOutcome(line ? { key, value: line } : null);
    if (result.kind === 'done') {
      // The Home answers with the trigger's new revision only: its Automation is read again through its owner (a
      // trigger-only change keeps the recipe revision), then the placement.
      publishHomeAccountChange(row.scope.serverId, [row.automationId], { changeKinds: ['automation'] });
      await sync.refreshAutomationDefinitionDetail(row.automationId, { afterTriggerMutation: true }).catch(() => null);
      if (lifetime.isCurrent()) reread();
    }
  };
  return (
    <View testID={TEST_ID} style={styles.body}>
      <CorePluginUiPresentationScope>
        <AlwaysOnPlacementChoice offer={offer} value={value} onChange={onChange} focus="monitoring"
          machineDescription={t('alwaysOnLookAfter.monitorOnMachine')}
          alwaysOnDescription={t('alwaysOnLookAfter.monitorOnHome', { home })}
          machineDetail={props.machineDetail} accessibilityLabel={t('projects.deployments.services.checkFrom')}
          disabled={applying} testIDPrefix={TEST_ID} />
      </CorePluginUiPresentationScope>
      {outcome?.key === key ? (
        <SurfaceStateCard testID={`${TEST_ID}.notice`} kind="unavailable" size="line" title={outcome.value} />
      ) : null}
      {value !== saved ? (
        <View style={styles.actions}>
          <RoundButton testID={`${TEST_ID}.apply`} size="small" loading={applying} disabled={applying}
            title={startsPlan
              ? price ? t('alwaysOnLookAfter.start', { price }) : t('alwaysOnLookAfter.startNoPrice')
              : t('common.save')}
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
}));
