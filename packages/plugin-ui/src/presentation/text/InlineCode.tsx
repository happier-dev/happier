import { useThemeSurfaceBinding } from '../themeSurfaceBinding.js';
import {
  Fragment,
  memo,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Platform } from 'react-native';

import { useOptionalHappierUiTheme } from '../../environment/context.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import type {
  HappierPortableStyle,
  HappierStyleProp,
} from '../portableTypes.js';
import { HappierText } from './Text.js';

/** The chip's own type size and shape; its face, inks and inset come from the host. */
export const HAPPIER_INLINE_CODE_METRICS = Object.freeze({
  fontSizePx: 13,
  radiusPx: 4,
  paddingVerticalPx: 1,
} as const);

export type HappierInlineCodeTextProps = Readonly<{
  style: HappierStyleProp;
  dataSet?: Readonly<Record<string, string>>;
  testID?: string;
  children: ReactNode;
}>;

export type HappierInlineCodeProps = Readonly<{
  /** The host's text owner (core: its Text with the user's font scale); absent, the mounted environment's. */
  Text?: ComponentType<HappierInlineCodeTextProps>;
  /** The host's mono face; absent, the mounted environment's. */
  fontFamily?: string;
  /** The code's ink and its fill (an ink tint in core, so the chip shows on every surface); absent, the environment's. */
  ink?: string;
  fill?: string;
  /** Code inside a larger line, such as a page title, at that line's own scale. */
  fontSizePx?: number;
  /** Code words in a title: they keep the title's ink, and may break onto the next line, so the title is read whole. */
  inTitle?: boolean;
  /** The horizontal inset, the host's `s4` spacing step (density-aware in core). */
  paddingHorizontalPx?: number;
  style?: HappierStyleProp;
  testID?: string;
  children: ReactNode;
}>;

// The portable style has no whiteSpace; react-native-web still receives it.
const WEB_NO_WRAP_STYLE =
  Platform.OS === 'web'
    ? ({ whiteSpace: 'nowrap' } as unknown as HappierPortableStyle)
    : null;

/** The mounted environment's text owner, so the chip follows the surface's text scale. */
function EnvironmentInlineCodeText(props: HappierInlineCodeTextProps): ReactElement {
  return (
    <HappierText
      {...{ dataSet: props.dataSet }}
      style={props.style}
      {...(props.testID === undefined ? {} : { testID: props.testID })}
    >
      {props.children}
    </HappierText>
  );
}

/**
 * A command, flag or identifier set inside a sentence: mono on a quiet ink fill. The prose
 * around it stays localized; the code itself is never translated. On web the chip never breaks inside
 * itself: when it does not fit the line it moves to the next line as one unit (native Text has no such
 * control). Happier core and plugin surfaces draw the chip with this one owner; each host supplies only
 * its text owner, face, inks and inset.
 */
export const HappierInlineCode = memo(function HappierInlineCode(
  props: HappierInlineCodeProps,
): ReactElement {
  const environment = useOptionalHappierUiTheme();
  const Text = props.Text ?? EnvironmentInlineCodeText;
  const fontFamily = props.fontFamily ?? environment?.typography.code.fontFamily;
  const typeStyle = {
    ...(fontFamily ? { fontFamily } : {}),
    fontSize: props.fontSizePx ?? HAPPIER_INLINE_CODE_METRICS.fontSizePx,
  };
  const rootSurface = useThemeSurfaceBinding({ surface: 'inline-code', part: 'root' });
  const textSurface = useThemeSurfaceBinding({ surface: 'inline-code', part: 'text' });
  return (
    <Text
      dataSet={rootSurface.dataSet}
      style={[
        {
          ...typeStyle,
          ...(props.inTitle ? {} : { color: props.ink ?? environment?.colors.text }),
          backgroundColor: props.fill ?? environment?.colors.elevatedSurface,
          borderRadius: HAPPIER_INLINE_CODE_METRICS.radiusPx,
          paddingHorizontal:
            props.paddingHorizontalPx ?? environment?.spacing.xsmall ?? HAPPIER_SPACE_STEPS.s4,
          paddingVertical: HAPPIER_INLINE_CODE_METRICS.paddingVerticalPx,
        },
        props.inTitle ? null : WEB_NO_WRAP_STYLE,
        props.style,
        rootSurface.style,
      ]}
      {...(props.testID === undefined ? {} : { testID: props.testID })}
    >
      <Text dataSet={textSurface.dataSet} style={[typeStyle, textSurface.style]}>{props.children}</Text>
    </Text>
  );
});

/** Code between equal runs of backticks, as Markdown pairs them. */
const INLINE_CODE_SPAN = /(`+)(?!`)(?:([\s\S]*?[^`])\1(?!`))?/g;

/**
 * A one-line text somebody wrote with `code` between backticks (a review finding's title), as inline children for
 * its Text: the code words through `renderCode`, everything else, an unpaired backtick included, as written. Each
 * part comes with its offset in the source text, so Find can keep its own ranges.
 */
export function renderHappierInlineCodeText(
  text: string,
  renderCode: (code: string, start: number) => ReactNode,
  renderText: (plain: string, start: number) => ReactNode = (plain) => plain,
): ReactNode {
  const parts: ReactNode[] = [];
  let end = 0;
  const plain = (to: number) => {
    if (to > end) parts.push(<Fragment key={end}>{renderText(text.slice(end, to), end)}</Fragment>);
  };
  for (const match of text.matchAll(INLINE_CODE_SPAN)) {
    const code = match[2];
    if (code === undefined) continue;
    plain(match.index);
    const start = match.index + match[1]!.length;
    parts.push(<Fragment key={start}>{renderCode(code, start)}</Fragment>);
    end = match.index + match[0].length;
  }
  if (end === 0) return renderText(text, 0);
  plain(text.length);
  return parts;
}
