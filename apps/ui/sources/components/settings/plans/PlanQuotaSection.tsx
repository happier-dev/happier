import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { UsageMeterGrid } from '@happier-dev/plugin-ui/presentation';
import { resolveAccountPlanStandingV1, type AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { showPlanUpgradeSheet } from '@/components/plans/offer/PlanUpgradeSheet';
import { PlanLimitCell } from '@/components/plans/PlanLimitCell';
import {
  buildPlanQuotaGroups,
  buildPlanQuotaNote,
  type PlanLimitRowModel,
} from '@/components/plans/planQuotaRows';
import { PlanResetsRow, type PlanReset } from '@/components/plans/PlanResetsRow';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useCloudComputerHoldsHours } from '@/components/settings/machines/managed/useRunningCloudComputers';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionGridRule } from '@/components/ui/lists/SectionGridRule';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { redeemPlanReset, type PlanResetRedeemOutcome } from '@/sync/ops/plans/planResetRedeem';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { t } from '@/text';

const OWN_HOURS = Object.freeze({});
const NO_RESETS: readonly PlanReset[] = Object.freeze([]);

/** Uses one reset on the active Home's Account. */
async function useReset(grantId: string): Promise<PlanResetRedeemOutcome> {
  const scope = getActiveServerAccountScope();
  if (!scope) return { kind: 'refused', code: null };
  return redeemPlanReset({ scope, grantId });
}

/**
 * Plans › "Your plan this month": every limit beside what was used, in the shared limit grid. Cloud only;
 * the month's quota is read on demand by the page's plan read. A month row at or near its cap opens the upgrade
 * sheet in its reset mode while the person holds a reset for that meter; the resets held close the page's balances.
 * A lower limit the Home scheduled is said by the row it concerns; one that has no row here is the sheet's foot note.
 */
export function PlanQuotaSection(
  props: Readonly<{
    data: AccountPlanResponseV1;
  }>,
) {
  const router = useRouter();
  const { data } = props;
  const scope = useActiveServerAccountScope();
  const cloudComputerRunning = useCloudComputerHoldsHours(scope?.serverId ?? null, scope?.accountId, data.quota?.live?.sandboxAvailableMillicredits == null ? null : OWN_HOURS);
  const groups = React.useMemo(() => buildPlanQuotaGroups(data, undefined, cloudComputerRunning), [data, cloudComputerRunning]);
  const upcomingChange = data.upcomingChange;
  const note = React.useMemo(
    () => buildPlanQuotaNote(upcomingChange),
    [upcomingChange],
  );
  const quota = data.quota ?? null;
  const resets = quota?.resets ?? NO_RESETS;
  const standing = resolveAccountPlanStandingV1(data.plan);
  const planName = standing.state === 'current' ? standing.plan.name : null;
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
        {note ? <PlanQuotaNote icon="clock" text={note} /> : null}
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
    <View testID={`plan-quota-${props.id}`}>
      {props.first ? null : <SectionGridRule />}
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
      <SectionGridRule testID={`plan-quota-${props.id}-rule`} />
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
  );
}

/**
 * The limits sheet's foot note: one quiet sentence about the limits above that no row can say, behind its glyph.
 * The glyph stands on the first line when the sentence wraps.
 */
function PlanQuotaNote(props: Readonly<{ icon: IconName; text: string }>) {
  const { theme } = useUnistyles();
  return (
    <>
    <SectionGridRule />
    <View testID="plan-quota-note" style={styles.note}>
      <View style={styles.noteGlyph}>
        <Icon name={props.icon} size={ICON_SIZE.xxs} color={theme.colors.text.tertiary} />
      </View>
      <Text variant="body" style={styles.noteText}>
        {props.text}
      </Text>
    </View>
    </>
  );
}

/** Prepaid balances › Resets: the resets held, in the one row a Home owner also reads for this person. */
function PlanResetsBalance(props: Readonly<{ resets: readonly PlanReset[] }>) {
  const { theme } = useUnistyles();
  return (
    <ItemGroup testID="plan-balances" title={t('planSurface.reset.balancesTitle')}>
      <PlanResetsRow
        testID="plan-balance-resets"
        resets={props.resets}
        icon={<Icon name="arrows-clockwise" size={22} color={theme.colors.text.secondary} />}
      />
    </ItemGroup>
  );
}

const styles = StyleSheet.create((theme) => ({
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
  note: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s8,
    paddingVertical: theme.space.s12,
    paddingHorizontal: theme.space.s16,
  },
  noteGlyph: {
    height: Typography.variant('body').lineHeight,
    justifyContent: 'center',
  },
  noteText: {
    flex: 1,
    color: theme.colors.text.secondary,
  },
}));
