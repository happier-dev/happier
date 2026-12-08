import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HappierDataMetric } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { t } from '@/text';

import { useRegisterUsageBodyReadingPlaceholder } from './usageBodyHeightMemory';
import { UsageCostBasisChipRoom } from './usageBodyReadingRoom';

/**
 * The same quiet figure while either the body code or its accounting is loading: the settled lead's own metric (the
 * card's title names it, so no label), pending, with its basis chip's room under it. A caption the lead carries only
 * for a lower-bound total is not held.
 */
export function UsageCostFactsReading(props: Readonly<{ testID: string }>) {
  const { theme } = useUnistyles();
  const chartTheme = usePluginUiTheme(theme);
  useRegisterUsageBodyReadingPlaceholder();
  const loadingLabel = t('usage.board.page.loading');
  return (
    <View
      testID={props.testID}
      accessible
      accessibilityRole="progressbar"
      role="progressbar"
      accessibilityLabel={loadingLabel}
      aria-label={loadingLabel}
      accessibilityState={{ busy: true }}
      aria-busy
    >
      <HappierDataMetric theme={chartTheme} size="stat" pending decorative label={t('usage.cost')} value={0} basis={<UsageCostBasisChipRoom />} />
    </View>
  );
}
