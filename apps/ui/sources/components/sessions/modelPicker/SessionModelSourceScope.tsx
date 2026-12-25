import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { DaemonProviderModelProjectionHiddenSourceV1 } from '@happier-dev/protocol/rpc';

import { Icon } from '@/components/ui/icons/Icon';
import { OptionPickerPaneRow } from '@/components/sessions/pickers/OptionPickerPaneRow';
import { SELECTION_LIST_CARD_CONTENT_INSET_PX } from '@/components/ui/selectionList/_constants';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { providerConnectionSourceLabel } from '@/providers/session/resolveSessionRoutePresentation';
import { t } from '@/text';
import type { useInlineLevelFocusReturn } from '@/keyboard/focusReturn';

export type SessionModelHiddenSource =
  DaemonProviderModelProjectionHiddenSourceV1;

/** One model source; null connection means this exact Agent's native models. Local picker state only. */
export type SessionModelBrowseScope = Readonly<{
  label: string;
} & ({ connectionId: string;
  /** A connected account, not a saved connection: the picker's own list already holds its models. */
  connectedAccount?: true;
  /** Added from the picker just now: the chosen model goes on through it when it has the same one. */
  added?: true } | { connectionId: null })>;

export type SessionModelBrowseOrigin = Readonly<{
  connectionId: string;
  attachOrigin: ReturnType<typeof useInlineLevelFocusReturn>['attachOrigin'];
}>;

type SessionModelBrowseSource = Pick<SessionModelHiddenSource,
  'connectionId' | 'providerName' | 'connectionName' | 'connectionRole' | 'connectionDisplayNameMode'>;

export function sessionModelBrowseScope(
  source: SessionModelBrowseSource,
): SessionModelBrowseScope {
  return {
    connectionId: source.connectionId,
    label: providerConnectionSourceLabel(source),
  };
}

/**
 * The sources available to browse, each a row that opens that source in the same pane,
 * so it stays one tap away without changing the session.
 */
export function SessionModelHiddenSources(
  props: Readonly<{
    sources: readonly SessionModelBrowseSource[];
    onBrowse: (scope: SessionModelBrowseScope) => void;
    focusOrigin?: SessionModelBrowseOrigin;
    nativeSource?: Readonly<{ label: string; onSelect: () => void }>;
  }>,
) {
  const { theme } = useUnistyles();
  return (
    <View testID="model-picker-hidden-sources" style={styles.sources}>
      <Text accessibilityRole="header" style={styles.sourcesTitle}>{t('agentInput.model.moreSources')}</Text>
      {props.nativeSource ? <OptionPickerPaneRow
        testID="model-picker-native-source"
        accessibilityLabel={props.nativeSource.label}
        title={props.nativeSource.label}
        trailing={<Icon name="caret-right" size={14} color={theme.colors.text.tertiary} />}
        onPress={props.nativeSource.onSelect}
      /> : null}
      {props.sources.map((source) => {
        const scope = sessionModelBrowseScope(source);
        return (
          <OptionPickerPaneRow
            key={source.connectionId}
            ref={props.focusOrigin?.connectionId === source.connectionId ? props.focusOrigin.attachOrigin : undefined}
            testID={`model-picker-hidden-source:${source.connectionId}`}
            title={scope.label}
            trailing={<Icon name="caret-right" size={14} color={theme.colors.text.tertiary} />}
            accessibilityLabel={t('agentInput.model.browseSource', { source: scope.label })}
            onPress={() => props.onBrowse(scope)}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  sources: { gap: theme.space.s2 },
  sourcesTitle: {
    ...Typography.variant('meta', 'medium'),
    color: theme.colors.text.secondary,
    paddingHorizontal: SELECTION_LIST_CARD_CONTENT_INSET_PX,
    paddingBottom: theme.space.s2,
  },
}));
