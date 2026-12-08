import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierDisclosureToggle,
  HappierMetadata,
} from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { useCoreDisclosureToggleBinding } from '@/components/ui/lists/DisclosureCaret';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import {
  planChangeRows,
  type PlanFactId,
  type PlanLadderColumn,
} from '../planSurfaceCopy';

/** Each plan fact's glyph in a "What changes" comparison; every plan sheet draws the same marks. */
/** Each plan fact's glyph, wherever its leader is drawn ("What changes", a Home's review of its own limits). */
export const PLAN_FACT_GLYPHS: Readonly<Record<PlanFactId, IconName>> = {
  history: 'clock-counter-clockwise',
  subagents: 'robot',
  toolOutputs: 'wrench',
  pins: 'push-pin',
  files: 'file',
  machines: 'laptop',
  agents: 'cpu',
  servers: 'hard-drives',
  monitors: 'pulse',
  voice: 'microphone',
  voiceSessions: 'microphone',
  automationRuns: 'lightning',
  alwaysOnEvents: 'plug',
  analytics: 'chart-line',
  crawl: 'globe',
  searchConsole: 'magnifying-glass',
  social: 'share-network',
};

/**
 * "What changes" between the plan someone is on and the plan they would have, as two aligned columns: only the
 * limits that differ. The few facts every plan prints lead; every other limit that moves opens in place under
 * "Compare all features". Two plans with the same limits draw nothing. The one block for the person's own upgrade
 * sheet and a Home owner's Set plan and Cancel sheets.
 */
export function PlanChanges(
  props: Readonly<{
    from: PlanLadderColumn;
    to: PlanLadderColumn;
    /** The two column heads: "Now · Plus", then "With Pro" or "From today". */
    columns: readonly [string, string];
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const disclosure = useCoreDisclosureToggleBinding();
  const [open, setOpen] = React.useState(false);
  const { from, to } = props;
  const rows = planChangeRows(from, to);
  if (rows.atRest.length === 0) return null;
  const shown = open ? [...rows.atRest, ...rows.more] : rows.atRest;
  return (
    <View style={styles.block} testID={props.testID}>
      <Text style={styles.title}>{t('planSurface.whatChanges')}</Text>
      <HappierMetadata
        presentation="compare"
        theme={pluginTheme}
        title={t('planSurface.whatChanges')}
        columns={props.columns}
        entries={shown.map((row) => ({
          label: row.key,
          value: row.value(from.limits),
          nextValue: row.value(to.limits),
          glyph: (
            <Icon
              name={PLAN_FACT_GLYPHS[row.id]}
              size={13}
              color={theme.colors.text.secondary}
            />
          ),
          testID: `${props.testID}-fact-${row.id}`,
        }))}
      />
      {rows.more.length > 0 ? (
        <HappierDisclosureToggle
          testID={`${props.testID}-compare-toggle`}
          label={t('planSurface.compareAll')}
          open={open}
          onPress={() => setOpen((value) => !value)}
          caret={disclosure.renderCaret(open)}
          renderLabel={disclosure.renderLabel}
          focusColor={disclosure.focusColor}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  block: {
    gap: theme.space.s6,
  },
  title: {
    ...Typography.variant('label'),
    color: theme.colors.text.primary,
  },
}));
