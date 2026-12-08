import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
  AlwaysOnPlacementChoice,
  CloudCheckPackDetail,
  resolveCloudCheckUsage,
  type AlwaysOnPlacement,
} from '@happier-dev/plugin-ui/components';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { alwaysOnOutcomeLine, useActiveHomeAlwaysOnOffer } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import type { ManagedConfiguredCheckRow } from '@/components/store/inventory/managedOperationalInventory';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { HealthCheckMonitorPlacementEditSeed } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import {
  canBuyAlwaysOnHere,
  setHealthCheckMonitorPlacement,
  type AlwaysOnLookAfterOutcome,
} from '@/sync/ops/plans/alwaysOnLookAfter';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { sync } from '@/sync/sync';
import { t } from '@/text';

const TEST_ID = 'services.check.settings.placement';
const REFUSED: AlwaysOnLookAfterOutcome = Object.freeze({ kind: 'refused', code: null });

type Keyed<T> = Readonly<{ key: string; value: T }>;

/**
 * The saved check's placement and return target, read only while this Home offers Always-On.
 */
function usePlacementSeed(row: ManagedConfiguredCheckRow, key: string, enabled: boolean) {
  const revision = row.native.triggers.find(trigger => trigger.id === row.triggerId)?.revision;
  const [read, setRead] = React.useState<Keyed<HealthCheckMonitorPlacementEditSeed | null> | null>(null);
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
    }, () => {
      if (current()) setRead({ key, value: null });
    });
    return () => controller.abort();
  }, [enabled, key, automationId, triggerId, revision, generation]);
  const reread = React.useCallback(() => setGeneration(value => value + 1), []);
  return {
    seed: read?.key === key ? read.value : null,
    reread,
  };
}

/**
 * "Check from" (lab: Always-On monitoring): one of the person's machines, or Always-On on the active Home, through the
 * one placement choice every Always-On surface uses. The Machine row keeps the check's own Machine setting inside it.
 * A Home without Always-On, or a check whose placement this Account cannot read, keeps the Machine setting alone.
 * A change applies on its own press and says the Home's typed outcome in place. With Always-On active the Home row
 * says how many cloud checks are in use; moving one more check there when they are all in use opens the check pack in
 * the row and the press buys it first. A purchase this app cannot make here (App Store 3.1.1(a)) shows no priced press.
 */
export function ServiceCheckPlacement(props: Readonly<{ row: ManagedConfiguredCheckRow; machineDetail: React.ReactNode }>) {
  const { row } = props;
  const key = JSON.stringify([row.scope.serverId, row.scope.accountId, row.automationId, row.triggerId]);
  const offer = useActiveHomeAlwaysOnOffer(row.scope.serverId);
  const { seed, reread } = usePlacementSeed(row, key, offer.kind !== 'unavailable');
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
  const usage = value === 'alwaysOn' ? resolveCloudCheckUsage(offer) : null;
  // A check moved to the Home when every cloud check is in use needs the pack the billing owner sells.
  const needsPack = usage?.full === true && saved === 'machine';
  const pack = needsPack && offer.kind === 'hosted' && canBuyAlwaysOnHere(offer, 'addOn') ? offer.checkPack : null;
  const waitsForPlan = startsPlan && !canBuyAlwaysOnHere(offer, 'plan');
  const canApply = value !== saved && !waitsForPlan && (!needsPack || pack !== null);
  const notice = outcome?.key === key ? outcome.value
    : waitsForPlan ? t('alwaysOnLookAfter.needsAlwaysOn', { home }) : null;
  const apply = async () => {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (applying || !lifetime || !areServerAccountScopesEqual(lifetime.scope, row.scope)) return;
    setApplying(true);
    const result = await setHealthCheckMonitorPlacement({ scope: lifetime.scope, offer, seed,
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
          alwaysOnDetail={needsPack && offer.kind === 'hosted'
            ? <CloudCheckPackDetail includedServerMonitors={offer.includedServerMonitors} pack={pack} />
            : undefined}
          disabled={applying} testIDPrefix={TEST_ID} />
      </CorePluginUiPresentationScope>
      {usage ? (
        <Text testID={`${TEST_ID}.usage`} variant="meta" style={styles.usage}>
          {t('alwaysOnLookAfter.cloudChecksUsed', { count: usage.used, capacity: usage.capacity })}
        </Text>
      ) : null}
      {notice ? (
        <SurfaceStateCard testID={`${TEST_ID}.notice`} kind="unavailable" size="line" title={notice} />
      ) : null}
      {canApply ? (
        <View style={styles.actions}>
          <RoundButton testID={`${TEST_ID}.apply`} size="small" loading={applying} disabled={applying}
            title={pack
              ? t('alwaysOnLookAfter.addChecks', { count: pack.checks, price: pack.price.amount })
              : startsPlan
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
  usage: { color: theme.colors.text.secondary },
}));
