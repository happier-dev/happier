import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_CHOICE_ROW_METRICS, HAPPIER_PAGE_METRICS, HappierInlineStateRow } from '@happier-dev/plugin-ui/presentation';

import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import {
  presentProjectSourceAddressRefusal,
  presentProjectSourceAddressRefusalCause,
  type ProjectSourceAddressResolution,
  type ProjectSourceSaveDisabledReason,
} from './resolveProjectSourceAddress';

/**
 * A refused address, said once for every place a repository address is typed (New app, Source detail, Open): the
 * refusal, its cause when it has words of its own, and Try again, which asks the same address again. Typing the same
 * text again is not a request (a field commits changed text only), so the control is the way to repeat the check.
 */
export function ProjectSourceAddressRefusalRow(props: Readonly<{
  testID: string;
  resolution: ProjectSourceAddressResolution;
  reason: ProjectSourceSaveDisabledReason;
  machineName: (machineId: string) => string;
  /** Absent when there is no address to ask again. */
  onRetry?: () => void;
  /** Standing between the rows of a settings group: held in by the rows' own insets. */
  inGroup?: boolean;
}>) {
  const { theme } = useUnistyles();
  const pluginTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
  return (
    <View style={props.inGroup ? styles.inGroup : styles.container}>
      <HappierInlineStateRow
        testID={props.testID}
        theme={pluginTheme}
        placement="list"
        // The host is the Machine's to name and a refusal never resolved it: a neutral repository mark, never one forge's.
        leading={<Icon name="git-branch" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
        title={presentProjectSourceAddressRefusal(props.resolution, props.reason, props.machineName)}
        subtitle={presentProjectSourceAddressRefusalCause(props.resolution) ?? ''}
        action={props.onRetry ? { label: t('newApp.retry'), onPress: props.onRetry } : undefined}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => {
  const container = {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.divider,
    borderRadius: HAPPIER_CHOICE_ROW_METRICS.radiusPx,
    paddingVertical: HAPPIER_CHOICE_ROW_METRICS.paddingVerticalPx,
    paddingHorizontal: HAPPIER_CHOICE_ROW_METRICS.paddingHorizontalPx,
  } as const;
  return {
    container,
    inGroup: {
      ...container,
      marginHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
      marginVertical: HAPPIER_PAGE_METRICS.rowPaddingVerticalPx,
    },
  };
});
