import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import {
  UsageMeterGrid,
  UsageMeterRow,
} from '@happier-dev/plugin-ui/presentation';
import type { AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import {
  buildPlanQuotaGroups,
  type PlanLimitRowModel,
  type PlanQuotaMetric,
} from '@/components/plans/planQuotaRows';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

/**
 * Plans › "Your plan this month": every limit beside what was used, in the shared limit grid. Cloud only;
 * the month's quota is read on demand by the page's plan read. `onMeter` opens a month row's limit sheet.
 */
export function PlanQuotaSection(
  props: Readonly<{
    data: AccountPlanResponseV1;
    onMeter?: ((metric: PlanQuotaMetric) => void) | null;
  }>,
) {
  const router = useRouter();
  const groups = React.useMemo(
    () => buildPlanQuotaGroups(props.data),
    [props.data],
  );
  return (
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
        />
      ))}
    </ItemGroup>
  );
}

function PlanQuotaGroup(
  props: Readonly<{
    first: boolean;
    id: string;
    title: string;
    cadence: string;
    rows: readonly PlanLimitRowModel[];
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
          {props.rows.map((row) => (
            <PlanLimitCell key={row.id} row={row} />
          ))}
        </UsageMeterGrid>
      </View>
    </View>
  );
}

const PlanLimitCell = React.memo(function PlanLimitCell(
  props: Readonly<{ row: PlanLimitRowModel }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const { row } = props;
  const loading = row.value === null;
  const sub =
    typeof row.sub === 'string'
      ? row.sub
      : `${row.sub.before}${row.sub.mark}${row.sub.after}`;
  return (
    <UsageMeterRow
      theme={pluginTheme}
      layout="stacked"
      testID={`plan-quota-row-${row.id}`}
      label={row.label}
      sub={row.sub}
      note={row.note}
      remainingPct={loading ? null : row.fillPct}
      value={row.value ?? ''}
      valueTail={row.tail}
      valueKnown
      loading={loading}
      marker={row.marker}
      tone={
        row.state === 'over'
          ? 'danger'
          : row.state === 'near'
            ? 'warning'
            : 'neutral'
      }
      accessibilityLabel={
        loading
          ? row.label
          : [row.label, `${row.value}${row.tail}`, sub, row.note]
              .filter(Boolean)
              .join(', ')
      }
      neutralFillColor={theme.colors.text.secondary}
      trackColor={
        theme.dark
          ? theme.colors.surface.pressedOverlay
          : theme.colors.border.default
      }
      placeholderColor={theme.colors.surface.pressedOverlay}
    />
  );
});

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
  gridRule: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.border.divider,
  },
}));
