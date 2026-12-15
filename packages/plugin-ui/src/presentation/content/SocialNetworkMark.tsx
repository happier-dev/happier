import { useId, type ReactElement } from 'react';
import { Platform, View } from 'react-native';
import {
  Circle,
  Defs,
  LinearGradient,
  Path,
  Rect,
  Stop,
  Svg,
  Text as SvgText,
} from 'react-native-svg';

import type { HappierUiTheme } from '../../environment/types.js';
import type { HappierSocialNetwork } from './SocialPreview.js';

/** The network's own name, for the mark's accessible name and for a caller that writes it beside the mark. */
export const HAPPIER_SOCIAL_NETWORK_NAMES: Readonly<
  Record<HappierSocialNetwork, string>
> = Object.freeze({
  x: 'X',
  linkedin: 'LinkedIn',
  bluesky: 'Bluesky',
  instagram: 'Instagram',
  facebook: 'Facebook',
  threads: 'Threads',
  mastodon: 'Mastodon',
  devto: 'DEV',
});

export type HappierSocialNetworkMarkProps = Readonly<{
  network: HappierSocialNetwork;
  theme: HappierUiTheme;
  /** The glyph's drawn size; the caller's leading column owns the slot it stands in. */
  size?: number;
  /**
   * The mark names the network for assistive technology (`role="img"`). `decorative` hides it when the text
   * beside it already says the network (a row titled "LinkedIn").
   */
  decorative?: boolean;
  testID?: string;
}>;

const DEFAULT_MARK_PX = 16;

/**
 * A social network's brand mark, standing on its own with no tile (DESIGN.md identity marks; growth-pack-v2 `MK`).
 * Ink marks (X, Threads, DEV) follow the theme's text colour; the others keep their brand colour.
 */
export function HappierSocialNetworkMark(
  props: HappierSocialNetworkMarkProps,
): ReactElement {
  const size = props.size ?? DEFAULT_MARK_PX;
  const ink = props.theme.colors.text;
  const gradientId = `happier-social-ig-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const name = HAPPIER_SOCIAL_NETWORK_NAMES[props.network];
  const semantics = props.decorative
    ? Platform.OS === 'web'
      ? { 'aria-hidden': true as const }
      : {
          accessible: false,
          accessibilityElementsHidden: true,
          importantForAccessibility: 'no-hide-descendants' as const,
        }
    : {
        accessible: true,
        accessibilityRole: 'image' as const,
        accessibilityLabel: name,
        role: 'img' as const,
        'aria-label': name,
      };
  return (
    <View
      testID={props.testID}
      style={{ width: size, height: size }}
      {...semantics}
    >
      <Svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        {...(Platform.OS === 'web' ? { 'aria-hidden': true } : {})}
      >
        {renderGlyph(
          props.network,
          ink,
          props.theme.colors.surface,
          gradientId,
        )}
      </Svg>
    </View>
  );
}

function renderGlyph(
  network: HappierSocialNetwork,
  ink: string,
  surface: string,
  gradientId: string,
): ReactElement {
  switch (network) {
    case 'x':
      return (
        <Path
          fill={ink}
          d="M17.6 3.5h3l-6.6 7.5 7.8 9.5h-6.1l-4.8-5.9-5.4 5.9H2.4l7-7.9L2 3.5h6.2l4.3 5.4 5.1-5.4Zm-1 15.3h1.7L7.5 5.1H5.7l10.9 13.7Z"
        />
      );
    case 'bluesky':
      return (
        <Path
          fill="#1185FE"
          d="M6.3 4.6C8.6 6.3 11 9.7 12 11.6c1-1.9 3.4-5.3 5.7-7 1.6-1.2 4.3-2.2 4.3.9 0 .6-.4 5.2-.6 5.9-.7 2.6-3.4 3.2-5.7 2.8 4.1.7 5.1 3 2.9 5.3-4.3 4.4-6.1-1.1-6.6-2.5L12 16.3l-.1.6c-.5 1.4-2.3 6.9-6.6 2.5-2.2-2.3-1.2-4.6 2.9-5.3-2.3.4-5-.2-5.7-2.8C2.4 10.7 2 6.1 2 5.5c0-3.1 2.7-2.1 4.3-.9Z"
        />
      );
    case 'linkedin':
      return (
        <>
          <Rect
            x={2.5}
            y={2.5}
            width={19}
            height={19}
            rx={3.5}
            fill="#0A66C2"
          />
          <Path
            fill="#FFFFFF"
            d="M7 9.6h2.4V17H7zM8.2 6.1a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1 0-2.8ZM10.9 9.6h2.3v1c.3-.6 1.1-1.2 2.3-1.2 2.4 0 2.9 1.6 2.9 3.7V17H16v-3.5c0-.9 0-2-1.2-2s-1.4.9-1.4 1.9V17h-2.5z"
          />
        </>
      );
    case 'instagram':
      return (
        <>
          <Defs>
            <LinearGradient id={gradientId} x1="0" y1="1" x2="1" y2="0">
              <Stop offset="0" stopColor="#F9A23B" />
              <Stop offset="0.5" stopColor="#E1306C" />
              <Stop offset="1" stopColor="#7B3FE4" />
            </LinearGradient>
          </Defs>
          <Rect
            x={3}
            y={3}
            width={18}
            height={18}
            rx={5.2}
            fill="none"
            stroke={`url(#${gradientId})`}
            strokeWidth={2}
          />
          <Circle
            cx={12}
            cy={12}
            r={4}
            fill="none"
            stroke={`url(#${gradientId})`}
            strokeWidth={2}
          />
          <Circle cx={17.2} cy={6.8} r={1.2} fill="#C13584" />
        </>
      );
    case 'facebook':
      return (
        <>
          <Circle cx={12} cy={12} r={10} fill="#0866FF" />
          <Path
            fill="#FFFFFF"
            d="M13.4 21.9v-7h2.3l.4-2.8h-2.7v-1.8c0-.8.3-1.4 1.4-1.4h1.4V6.4c-.3 0-1.1-.1-2-.1-2 0-3.4 1.2-3.4 3.5v2.3H8.5v2.8h2.3v7Z"
          />
        </>
      );
    case 'threads':
      return (
        <Path
          fill={ink}
          d="M16.7 11.2c-.1-.1-.2-.1-.3-.2-.2-3-1.8-4.7-4.6-4.7-1.7 0-3.1.7-3.9 2l1.5 1c.6-.9 1.6-1.1 2.4-1.1 1 0 1.7.3 2.1.9.3.4.5 1 .6 1.7a11 11 0 0 0-2.4-.1c-2.4.1-4 1.5-3.9 3.5.1 1 .6 1.9 1.4 2.4.7.5 1.6.7 2.6.6 1.3-.1 2.3-.6 3-1.5.5-.7.9-1.6 1-2.7.6.4 1.1.9 1.3 1.5.4 1 .4 2.6-.9 3.9-1.2 1.2-2.6 1.7-4.7 1.7-2.4 0-4.1-.8-5.3-2.2-1.1-1.4-1.6-3.3-1.7-5.8.1-2.5.6-4.4 1.7-5.8 1.1-1.4 2.9-2.2 5.3-2.2 2.4 0 4.2.8 5.4 2.2.6.7 1 1.6 1.3 2.6l1.7-.5c-.4-1.3-.9-2.4-1.7-3.3-1.5-1.8-3.7-2.8-6.6-2.8-2.9 0-5.1 1-6.6 2.8C3.8 7.6 3.1 9.9 3.1 12.9v.1c0 2.9.7 5.2 2 7 1.5 1.8 3.7 2.8 6.6 2.8 2.6 0 4.4-.7 5.9-2.2 2-2 1.9-4.4 1.3-5.9-.5-1-1.3-1.9-2.2-2.5Zm-4.5 4.4c-1.1.1-2.2-.4-2.3-1.4 0-.8.5-1.6 2.3-1.7h.6c.6 0 1.2.1 1.7.2-.2 2.4-1.3 2.8-2.3 2.9Z"
        />
      );
    case 'mastodon':
      return (
        <>
          <Path
            fill="#6364FF"
            d="M20.9 8.6c0-3.9-2.6-5-2.6-5C17 3 14.8 2.8 12.4 2.8h-.1c-2.4 0-4.6.2-5.9.8 0 0-2.6 1.1-2.6 5v3.1c.1 3.8.7 7.6 4.2 8.5 1.6.4 3 .5 4.1.5 2-.1 3.2-.7 3.2-.7l-.1-1.5s-1.4.5-3 .4c-1.6-.1-3.3-.2-3.5-2.2v-.6s1.6.4 3.6.5c1.2.1 2.4-.1 3.6-.2 2.3-.3 4.3-1.7 4.5-3 .4-2 .4-4.8.4-4.8Z"
          />
          <Path
            fill="#FFFFFF"
            d="M17.6 13.6h-2.1V8.5c0-1.1-.5-1.6-1.4-1.6-1 0-1.5.6-1.5 1.9v2.8h-2.1V8.8c0-1.3-.5-1.9-1.5-1.9-.9 0-1.4.5-1.4 1.6v5.1H5.5V8.4c0-1.1.3-1.9.8-2.5.6-.6 1.3-.9 2.2-.9 1.1 0 1.9.4 2.4 1.2l.5.9.5-.9c.5-.8 1.3-1.2 2.4-1.2.9 0 1.7.3 2.2.9.5.6.8 1.5.8 2.5v5.2Z"
          />
        </>
      );
    case 'devto':
      return (
        <>
          <Rect x={2.5} y={4.5} width={19} height={15} rx={2.5} fill={ink} />
          <SvgText
            x={12}
            y={14.6}
            textAnchor="middle"
            fontWeight="800"
            fontSize={7.2}
            letterSpacing={-0.2}
            fill={surface}
          >
            DEV
          </SvgText>
        </>
      );
  }
}
