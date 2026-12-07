import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { UsageMeterRow } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';

import type { PlanLimitRowModel } from './planQuotaRows';

/**
 * One plan limit beside what was used: the stacked limit row of "Your plan this month", and the limit a plan sheet
 * is about. Colour is state (amber near or at a monthly cap, rose over); a null value holds the row's place. A lower
 * limit on its way is the row's own sub line behind a clock, never a colour.
 */
export const PlanLimitCell = React.memo(function PlanLimitCell(
  props: Readonly<{ row: PlanLimitRowModel; testID?: string }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const { row } = props;
  const loading = row.value === null;
  const rowSub = row.sub;
  const sub =
    typeof rowSub === 'string'
      ? rowSub
      : 'scheduled' in rowSub
        ? rowSub.scheduled
        : `${rowSub.before}${rowSub.mark}${rowSub.after}`;
  const glyphColor = theme.colors.text.secondary;
  // One object per row model, so the memoized meter row is not handed a new sub on every render of its cell.
  const meterSub = React.useMemo(
    () =>
      typeof rowSub !== 'string' && 'scheduled' in rowSub
        ? {
            glyph: <Icon name="clock" size={ICON_SIZE.xxs} color={glyphColor} />,
            text: rowSub.scheduled,
          }
        : rowSub,
    [glyphColor, rowSub],
  );
  return (
    <UsageMeterRow
      theme={pluginTheme}
      layout="stacked"
      testID={props.testID ?? `plan-quota-row-${row.id}`}
      label={row.label}
      sub={meterSub}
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
