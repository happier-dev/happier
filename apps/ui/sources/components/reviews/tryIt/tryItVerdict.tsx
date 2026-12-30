import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { ReviewTryItVerdictV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';

const VERDICT_GLYPHS = {
  failed: 'x-circle',
  could_not_do: 'warning',
  not_run: 'minus-circle',
  passed: 'check-circle',
} as const satisfies Record<ReviewTryItVerdictV1, IconName>;

/** How something ended. Only what needs a person speaks in colour. */
export function TryItVerdictGlyph(props: Readonly<{ verdict: ReviewTryItVerdictV1; size?: number }>) {
  const { theme } = useUnistyles();
  return <Icon name={VERDICT_GLYPHS[props.verdict]} size={props.size ?? ICON_SIZE.sm}
    color={props.verdict === 'failed' ? theme.colors.state.danger.textForeground
      : props.verdict === 'could_not_do' ? theme.colors.state.attention.textForeground : theme.colors.text.secondary} />;
}

/** The words of a result, in the same ink as its glyph. */
export function tryItVerdictInk(verdict: ReviewTryItVerdictV1) {
  return verdict === 'failed' ? styles.failed : verdict === 'could_not_do' ? styles.blocked : null;
}

const styles = StyleSheet.create(theme => ({
  failed: { color: theme.colors.state.danger.textForeground },
  blocked: { color: theme.colors.state.attention.textForeground },
}));
