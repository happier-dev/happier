import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { CapacityBar, HappierSkeletonBlock } from '@happier-dev/plugin-ui/presentation';

import {
  resolveMachineResourceToneColor,
  type MachineResourceTone,
} from '@/components/machines/summary/machineSummaryStripModel';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

import { useVitalsHeld, useVitalsTileRoom } from './VitalsSheet';

/**
 * One labelled meter inside a tile (a volume, swap): the name at the left, "412 GB free of 994" at the
 * right in one tabular run, then the shared capacity bar filling by what is used (R9). Calm fills are ink;
 * only the metric that needs you takes its tone. An optional quieter segment of projected return is
 * drawn hatched inside the used part and never changes the figure.
 */
export const VitalsMeterRow = React.memo(function VitalsMeterRow(
  props: Readonly<{
    label: string;
    /** The label reads in ink (a volume's name) rather than quiet (Swap). */
    strongLabel?: boolean;
    part: string;
    /** "free" after the part, when the figure is a free amount. */
    partWord?: string;
    whole: string;
    used: number | null;
    capacity: number;
    tone: MachineResourceTone;
    /** Used bytes expected back (for example macOS purgeable space); drawn as a quiet hatched stretch. */
    reclaimable?: number;
    accessibilityLabel: string;
    note?: string | null;
    /** The figure alone while there is nothing to weigh (a calm swap); the bar comes with its tone. */
    figureOnly?: boolean;
    /** A figure that is not the whole reading (part of a Session couldn't be measured) reads quiet, as a held one does. */
    quiet?: boolean;
    /** The first reading is on its way: a loading bar holds the figure's place. */
    pending?: boolean;
    testID?: string;
  }>,
) {
  const { theme } = useUnistyles();
  const reducedMotion = useReducedMotionPreference();
  const pluginTheme = usePluginUiTheme(theme);
  // A last-known reading of a machine that isn't running speaks no state: its tone waits for the next live sample.
  const held = useVitalsHeld() || props.quiet === true;
  const { half } = useVitalsTileRoom();
  const toned = !held && props.tone !== 'calm';
  const fill = toned
    ? resolveMachineResourceToneColor(props.tone, theme.colors)
    : theme.colors.text.tertiary;
  const valueColor = toned ? fill : held ? theme.colors.text.secondary : theme.colors.text.primary;
  return (
    <View
      testID={props.testID}
      accessible
      accessibilityLabel={props.accessibilityLabel}
      style={styles.row}
    >
      <View style={styles.head}>
        <Text
          numberOfLines={1}
          style={[styles.label, props.strongLabel ? styles.labelStrong : null]}
        >
          {props.label}
        </Text>
        {props.pending ? (
          <HappierSkeletonBlock color={theme.colors.surface.skeleton} width={64} height={10} reducedMotion={reducedMotion} style={styles.pending} />
        ) : <Text numberOfLines={1} style={styles.value}>
          <Text style={[props.quiet ? null : styles.part, { color: valueColor }]}>{props.part}</Text>
          {props.partWord ? (
            <Text
              style={[styles.part, { color: valueColor }]}
            >{` ${props.partWord}`}</Text>
          ) : null}
          {half && props.partWord ? null : <Text style={styles.whole}>{` ${props.whole}`}</Text>}
        </Text>}
      </View>
      {/* A figure not read yet keeps its empty track, so the rows below don't move when it arrives. */}
      {props.figureOnly ? null : props.used === null ? (
        <View style={[styles.track, { backgroundColor: theme.colors.border.default }]} />
      ) : (
      <CapacityBar
        theme={pluginTheme}
        label={props.accessibilityLabel}
        value={props.used}
        capacity={props.capacity}
        color={fill}
        trackColor={theme.colors.border.default}
        size="inline"
        showCaption={false}
        animated
        reducedMotion={reducedMotion}
        {...(props.used !== null && props.reclaimable !== undefined && props.reclaimable > 0
          ? {
              projection: 'remaining' as const,
              projected: Math.max(0, props.used - props.reclaimable),
            }
          : {})}
      />
      )}
      {props.note ? <Text style={styles.note}>{props.note}</Text> : null}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  row: {
    gap: theme.space.s6,
    minWidth: 0,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: theme.space.s8,
    minWidth: 0,
  },
  label: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    flexShrink: 1,
  },
  labelStrong: {
    ...Typography.default('medium'),
    color: theme.colors.text.primary,
  },
  value: {
    ...Typography.variant('meta'),
    ...Typography.tabular(),
    marginLeft: 'auto',
    flexShrink: 0,
  },
  pending: {
    marginLeft: 'auto',
    alignSelf: 'center',
  },
  part: {
    ...Typography.default('medium'),
  },
  whole: {
    color: theme.colors.text.secondary,
  },
  // The inline CapacityBar's own track: 4 px, rounded.
  track: {
    height: 4,
    borderRadius: 2,
  },
  note: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
  },
}));
