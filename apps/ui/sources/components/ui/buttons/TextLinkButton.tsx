import {
  HappierTextLinkButton,
  happierPageTextMetrics,
  type HappierTextLinkButtonProps,
} from '@happier-dev/plugin-ui/presentation';
import { HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE } from '@happier-dev/plugin-ui/environment';
import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';

/** A link's glyph (lab `.links` g14). */
const LINK_GLYPH_PX = 14;
import { Typography } from '@/constants/Typography';

/** Size and line of an existing type step (row meta, a button's label); the weight stays the link's own. */
function resolveStepMetrics(role: 'meta' | 'label') {
  const { fontSize, lineHeight, letterSpacing } = Typography.variant(role);
  return { fontSize, lineHeight, letterSpacing };
}

function TextLinkButtonText(props: React.ComponentProps<HappierTextLinkButtonProps['Text']>) {
  return <Text numberOfLines={props.numberOfLines} testID={props.testID} style={props.style as React.ComponentProps<typeof Text>['style']}>{props.children}</Text>;
}

/**
 * An operation written as words inside or beside a sentence: a tertiary choice ("Don't show again"),
 * a disclosure ("More" / "Less"), the one contextual recovery ending a status line ("Ask Happier").
 *
 * It is a button, not navigation: semibold ink (secondary, or primary for `strong`) that underlines on hover, the
 * shared press dip, and the keyboard focus ring. The text keeps its line height, so it sits on the
 * baseline of the sentence it ends; the press frame reaches the pointer minimum (the platform's touch
 * minimum under a finger) above and below the line without taking layout. The focus ring and press dip stay on the words.
 */
export const TextLinkButton = React.memo(function TextLinkButton(
  props: Readonly<{
    label: string;
    /** A regular, permanently underlined link in the surrounding sentence's ink; `prose` breaks across lines with its words. */
    presentation?: 'standalone' | 'inline' | 'prose';
    /** An inline link that is the sentence's subject (a title): semibold, over a faint underline. */
    emphasis?: 'semiBold';
    onPress: () => unknown;
    /**
     * `quiet` reads as part of the sentence; `strong` is the sentence's one recovery; `accent` is the
     * active-state link that closes a band the user's own search opened (Find's note link colour).
     * `link` uses the destination link color. `danger` takes something away (Turn off a link). `attention` leads to what
     * still needs the person, beside the action it holds up.
     */
    tone?: 'quiet' | 'strong' | 'accent' | 'link' | 'danger' | 'attention';
    /**
     * `meta` ends a compact meta or status line (the composer's status row) at the row-meta step. `body`: a quiet link
     * on its own line among a sheet's lines, in regular body words (f-c1 "Compare plans · More platforms"). `label`: a
     * flow's quiet way on under its actions, at the size of the flow's secondary button label (RoundButton `label`).
     */
    size?: 'row' | 'meta' | 'body' | 'label';
    /** A glyph before the words, drawn at 14 px in their ink. */
    icon?: IconName;
    /** A destination's leaving-the-app glyph follows its words. */
    trailingIcon?: IconName;
    accessibilityLabel?: string;
    /** A disclosure says whether what it controls is open. */
    expanded?: boolean;
    disabled?: boolean;
    testID?: string;
    nativeID?: HappierTextLinkButtonProps['nativeID'];
    /** The free space above and below the line its hit area may take (the line's own padding). Omitted, it reaches the whole target. */
    verticalReach?: number;
    /** Lets a surface land keyboard focus on this link (a question's safe answer). */
    controlRef?: HappierTextLinkButtonProps['controlRef'];
  }>,
) {
  const { theme } = useUnistyles();
  const strong = props.tone === 'strong';
  const accent = props.tone === 'link' ? theme.colors.text.link
    : props.tone === 'danger' ? theme.colors.state.danger.textForeground
    : props.tone === 'attention' ? theme.colors.state.attention.textForeground
    : props.tone === 'accent' ? theme.colors.text.primary : undefined;
  const ink = accent ?? (strong ? theme.colors.text.primary : theme.colors.text.secondary);
  const { icon, trailingIcon, emphasis, ...rest } = props;
  return (
    <HappierTextLinkButton
      {...rest}
      {...(icon ? { leading: <Icon name={icon} size={LINK_GLYPH_PX} color={ink} /> } : {})}
      {...(trailingIcon ? { trailing: <Icon name={trailingIcon} size={LINK_GLYPH_PX} color={ink} /> } : {})}
      // A short word ("Reset") is still a full target for a mouse, not only for a finger.
      minimumTargetSize={HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE}
      Text={TextLinkButtonText}
      labelStyle={{
        ...Typography.default(emphasis ?? (props.presentation === 'inline' || props.presentation === 'prose' || props.size === 'body' ? 'regular' : 'semiBold')),
        ...(emphasis ? { textDecorationColor: theme.colors.border.strong } : null),
        ...(props.size === 'meta' || props.size === 'label' ? resolveStepMetrics(props.size) : happierPageTextMetrics('rowDescription')),
        color: ink,
      }}
      hoverColor={accent ?? theme.colors.text.primary}
      focusColor={theme.colors.border.focus}
    />
  );
});
