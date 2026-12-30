import type { ReactElement } from 'react';
import { View } from 'react-native';

import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import { HappierText } from '../presentation/text/Text.js';
import { usePluginTheme } from './PluginUiProvider.js';

export type AvatarProps = Readonly<{
  /** The person's accessible name and the seed of a name-based mark. */
  name: string;
  /** A known Account on the surface's Home. The host can resolve its existing face. */
  accountId?: string;
  /** `small` (16) beside a verb in a sentence, `medium` (20) at the end of a row. */
  size?: 'small' | 'medium';
  /** The signed Account presentation carries consent to display the ring. */
  supporter?: boolean;
  testID?: string;
}>;

const AVATAR_SIZE_PX = Object.freeze({ small: 16, medium: 20 });

function monogram(name: string): string {
  const first = [...name.trim()][0];
  return first === undefined ? '?' : first.toUpperCase();
}

/**
 * One person's mark — a pull request's author, a reviewer, an assignee — drawn by Happier's own avatar
 * owner from a display name and, when known, an Account on this Home.
 */
export function Avatar(props: AvatarProps): ReactElement {
  const host = useOptionalPluginUiPresentationHost();
  const theme = usePluginTheme();
  const size = AVATAR_SIZE_PX[props.size ?? 'medium'];
  if (host?.renderAvatar) {
    return <>{host.renderAvatar({ name: props.name, size, supporter: props.supporter, testID: props.testID,
      ...(props.accountId === undefined ? {} : { accountId: props.accountId }) })}</>;
  }
  return (
    <View
      testID={props.testID}
      accessibilityRole="image"
      accessibilityLabel={props.name}
      aria-label={props.name}
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: theme.colors.control,
      }}
    >
      <HappierText variant="micro" accessible={false} style={{ fontSize: Math.round(size * 0.5), lineHeight: size, color: theme.colors.secondaryText }}>
        {monogram(props.name)}
      </HappierText>
    </View>
  );
}
