import type { ReactNode } from 'react';
import { View } from 'react-native';

import { resolveHappierUiPalette, useOptionalHappierUiPalette } from '../../../environment/context.js';
import type { HappierUiTheme } from '../../../environment/types.js';
import { HappierListItem } from '../../collection/List.js';
import { HappierPageSheet } from '../../layout/PageSection.js';

/** Several Tasks about one thing, in one box: a press takes that one. Its rows are `HappierTaskChoiceRow`s. */
export function HappierTaskChoiceList({ children, accessibilityLabel, theme }: Readonly<{
  children: ReactNode; accessibilityLabel: string; theme: HappierUiTheme;
}>) {
  const palette = useOptionalHappierUiPalette(theme) ?? resolveHappierUiPalette(theme);
  return (
    <View role="group" accessibilityLabel={accessibilityLabel} aria-label={accessibilityLabel}>
      <HappierPageSheet colors={palette}>{children}</HappierPageSheet>
    </View>
  );
}

export type HappierTaskChoiceRowProps = Readonly<{
  title: string;
  /** The Tasks often share a title: the state, who worked on it and when tell them apart. */
  detail?: string | undefined;
  theme: HappierUiTheme;
  onPress: () => unknown;
  /** Set by the list. */
  showDivider?: boolean;
  testID?: string;
}>;

export function HappierTaskChoiceRow({ title, detail, ...row }: HappierTaskChoiceRowProps) {
  return <HappierListItem {...row} accessibilityRole="button" suppressListItemRole title={title}
    {...(detail === undefined ? {} : { subtitle: detail })} accessibilityLabel={detail === undefined ? title : `${title}, ${detail}`} />;
}
