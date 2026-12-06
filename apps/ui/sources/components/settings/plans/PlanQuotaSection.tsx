import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { UsageMeterGrid } from '@happier-dev/plugin-ui/presentation';
import type {
  AccountPlanQuotaV1,
  AccountPlanResponseV1,
} from '@happier-dev/protocol/plans/accountPlanV1';

import { showPlanUpgradeSheet } from '@/components/plans/offer/PlanUpgradeSheet';
import { PlanLimitCell } from '@/components/plans/PlanLimitCell';
import {
  buildPlanQuotaGroups,
  formatQuotaLastDay,
  type PlanLimitRowModel,
} from '@/components/plans/planQuotaRows';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { Text } from '@/components/ui/text/Text';
import { refreshAccountPlan } from '@/sync/domains/plans/accountPlanResource';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { redeemPlanReset, type PlanResetRedeemOutcome } from '@/sync/ops/plans/planResetRedeem';
import { t } from '@/text';

type PlanReset = NonNullable<AccountPlanQuotaV1['resets']>[number];
const NO_RESETS: readonly PlanReset[] = Object.freeze([]);

/** Uses one reset on the active Home's Account, then reads the plan again so the raised meter shows at once. */
async function useReset(grantId: string): Promise<PlanResetRedeemOutcome> {
  const scope = getActiveServerAccountScope();
  if (!scope) return { kind: 'refused', code: null };
  const outcome = await redeemPlanReset({ scope, grantId });
  if (outcome.kind === 'applied') await refreshAccountPlan();
  return outcome;
}

/**
 * Plans › "Your plan this month": every limit beside what was used, in the shared limit grid. Cloud only;
 * the month's quota is read on demand by the page's plan read. A month row at or near its cap opens the upgrade
 * sheet in its reset mode while the person holds a reset for that meter; the resets held close the page's balances.
 */
export function PlanQuotaSection(
  props: Readonly<{
    data: AccountPlanResponseV1;
  }>,
) {
  const router = useRouter();
  const { data } = props;
  const groups = React.useMemo(() => buildPlanQuotaGroups(data), [data]);
  const quota = data.quota ?? null;
  const resets = quota?.resets ?? NO_RESETS;
  const planName = data.plan?.name ?? null;
  const openReset = React.useCallback(
    (row: PlanLimitRowModel) => {
      const meter = quota?.meters.find((entry) => entry.metric === row.metric);
      const held = resets.filter((reset) => reset.meter === row.metric);
      if (!quota || !meter || held.length === 0) return;
      showPlanUpgradeSheet({
        mode: 'reset',
        planName,
        meter,
        expiresAt: quota.expiresAt,
        resets: held,
        onRedeem: useReset,
      });
    },
    [planName, quota, resets],
  );
  return (
    <>
      <ItemGroup
        testID="plan-quota"
        title={t('planSurface.quota.title')}
        description={t('planSurface.quota.description')}
        action={
          <SectionActionButton
            testID="plan-quota-see-usage"
            title={t('planSurface.quota.seeUsage')}
            onPress={() => router.push(SETTINGS_ROUTES.usage)}
          />
        }
      >
        {groups.map((group, index) => (
          <PlanQuotaGroup
            key={group.id}
            first={index === 0}
            id={group.id}
            title={group.title}
            cadence={group.cadence}
            rows={group.rows}
            resets={resets}
            onReset={openReset}
          />
        ))}
      </ItemGroup>
      {resets.length > 0 ? <PlanResetsBalance resets={resets} /> : null}
    </>
  );
}

/** A row the person can raise now: a month meter near or at its cap, with a reset held for it. */
function offersReset(row: PlanLimitRowModel, resets: readonly PlanReset[]): boolean {
  return (
    row.metric !== undefined &&
    row.state !== 'ok' &&
    resets.some((reset) => reset.meter === row.metric)
  );
}

function PlanQuotaGroup(
  props: Readonly<{
    first: boolean;
    id: string;
    title: string;
    cadence: string;
    rows: readonly PlanLimitRowModel[];
    resets: readonly PlanReset[];
    onReset: (row: PlanLimitRowModel) => void;
  }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  return (
    <View
      testID={`plan-quota-${props.id}`}
      style={props.first ? null : styles.groupRule}
    >
      <View style={styles.groupHead}>
        <Text variant="label" emphasis="medium" style={styles.groupTitle}>
          {props.title}
        </Text>
        {props.cadence ? (
          <Text variant="meta" style={styles.groupCadence}>
            {props.cadence}
          </Text>
        ) : null}
      </View>
      <View style={styles.gridRule}>
        <UsageMeterGrid theme={pluginTheme}>
          {props.rows.map((row) =>
            offersReset(row, props.resets) ? (
              <Pressable
                key={row.id}
                testID={`plan-quota-reset-${row.id}`}
                accessibilityRole="button"
                accessibilityHint={t('planSurface.reset.openHint')}
                onPress={() => props.onReset(row)}
                style={({ pressed }) => (pressed ? styles.pressed : null)}
              >
                <PlanLimitCell row={row} />
              </Pressable>
            ) : (
              <PlanLimitCell key={row.id} row={row} />
            ),
          )}
        </UsageMeterGrid>
      </View>
    </View>
  );
}

/** Prepaid balances › Resets: how many are held, what each does, and when unused ones lapse. */
function PlanResetsBalance(props: Readonly<{ resets: readonly PlanReset[] }>) {
  const { theme } = useUnistyles();
  // The server lists them by when they lapse, soonest first.
  const lapses = formatQuotaLastDay(props.resets[0]!.claimExpiresAt);
  return (
    <ItemGroup testID="plan-balances" title={t('planSurface.reset.balancesTitle')}>
      <Item
        testID="plan-balance-resets"
        icon={<Icon name="arrows-clockwise" size={22} color={theme.colors.text.secondary} />}
        title={t('planSurface.reset.resetsTitle')}
        subtitle={t('planSurface.reset.resetsLine', {
          count: String(props.resets.length),
          date: lapses,
        })}
        showChevron={false}
      />
    </ItemGroup>
  );
}

const styles = StyleSheet.create((theme) => ({
  groupRule: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.border.divider,
  },
  groupHead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: theme.space.s8,
    paddingVertical: theme.space.s12,
    paddingHorizontal: theme.space.s16,
  },
  groupTitle: {
    color: theme.colors.text.primary,
    flexShrink: 1,
  },
  groupCadence: {
    marginLeft: 'auto',
    color: theme.colors.text.tertiary,
  },
  pressed: {
    backgroundColor: theme.colors.surface.pressedOverlay,
  },
  gridRule: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.border.divider,
  },
}));
