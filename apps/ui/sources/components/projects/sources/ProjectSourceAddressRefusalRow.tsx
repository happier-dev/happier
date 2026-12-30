import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_CHOICE_ROW_METRICS, HAPPIER_PAGE_METRICS, HappierInlineStateRow } from '@happier-dev/plugin-ui/presentation';

import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import {
  presentProjectSourceAddressRefusal,
  presentProjectSourceAddressRefusalCause,
  type ProjectSourceAddressResolution,
  type ProjectSourceSaveDisabledReason,
} from './resolveProjectSourceAddress';
import { useRepositoryAccountChoice } from './useRepositoryAccountChoice';

/**
 * A refused address, said once for every place a repository address is typed (New app, Source detail, Open, moving a
 * deployment into a repository): the refusal, its cause when it has words of its own, and Try again, which asks the
 * same address again. Typing the same text again is not a request (a field commits changed text only), so the control
 * is the way to repeat the check. An unknown host that a connected account names is not a wrong address: what is
 * missing is the account for its repositories, so the row says that and opens that choice, then checks again.
 */
export function ProjectSourceAddressRefusalRow(props: Readonly<{
  testID: string;
  /** The Home and Account the address is read for. */
  scope: ServerAccountScope;
  resolution: ProjectSourceAddressResolution;
  reason: ProjectSourceSaveDisabledReason;
  machineName: (machineId: string) => string;
  /** Absent when there is no address to ask again. */
  onRetry?: () => void;
  /** Standing between the rows of a settings group: held in by the rows' own insets. */
  inGroup?: boolean;
}>) {
  const { theme } = useUnistyles();
  const { reason, resolution, onRetry } = props;
  const accountChoice = useRepositoryAccountChoice(props.scope,
    reason === 'projects.sources.addressUnknown' && resolution.kind === 'unknown' ? resolution.address : null);
  const pluginTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
  return (
    <View style={props.inGroup ? styles.inGroup : styles.container}>
      <HappierInlineStateRow
        testID={props.testID}
        theme={pluginTheme}
        placement="list"
        // The host is the Machine's to name and a refusal never resolved it: a neutral repository mark, never one forge's.
        leading={<Icon name="git-branch" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
        title={accountChoice
          ? t('projects.sources.addressNeedsRepositoryAccount', { host: accountChoice.host })
          : presentProjectSourceAddressRefusal(resolution, reason, props.machineName)}
        subtitle={presentProjectSourceAddressRefusalCause(resolution) ?? ''}
        action={accountChoice
          ? { label: t('projects.sources.chooseAccount'), onPress: () => accountChoice.choose(onRetry) }
          : onRetry ? { label: t('newApp.retry'), onPress: onRetry } : undefined}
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
