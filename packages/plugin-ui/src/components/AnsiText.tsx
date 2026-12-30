import { useMemo, type ReactElement, type ReactNode } from 'react';

import { useOptionalHappierUiPalette } from '../environment/context.js';
import {
  tokenizeAnsiText,
  type AnsiTextStyle,
  type AnsiTextToken,
} from '../presentation/content/ansiTokens.js';
import type { FindTextRange } from '../presentation/find/findTypes.js';
import type { HappierPortableStyle } from '../presentation/portableTypes.js';
import { resolveHappierToneTextColor } from '../presentation/semantics.js';
import { HappierText } from '../presentation/text/Text.js';
import type { PluginUiThemeV1 } from '@happier-dev/plugin-sdk/ui';
import { usePluginTheme } from './PluginUiProvider.js';

export type AnsiTextProps = Readonly<{
  /** Raw terminal text. Ignored when `tokens` are given. */
  text?: string;
  /**
   * Already-tokenized text and its plain form (a log index keeps both per line), so a re-render never
   * tokenizes again. `plainText` is what selection, copy and Find ranges address.
   * Supply `plainText` on its own for a literal log message with no ANSI interpretation.
   */
  tokens?: readonly AnsiTextToken[];
  plainText?: string;
  /** Find's matches in `plainText`, half-open UTF-16 offsets; the current one draws on top. */
  ranges?: readonly FindTextRange[];
  /** Body for prose output; code (the default) for a terminal log. */
  variant?: 'code' | 'body';
  tone?: 'neutral' | 'secondary' | 'danger';
  selectable?: boolean;
  numberOfLines?: number;
  testID?: string;
}>;

/** The sixteen standard terminal colours, as the tokenizer names them, onto the theme's own inks. */
type ThemeInk = keyof PluginUiThemeV1['colors'];
const STANDARD_INK: Readonly<Record<string, ThemeInk>> = Object.freeze({
  '#000000': 'text',
  '#800000': 'danger',
  '#008000': 'success',
  '#808000': 'warning',
  '#000080': 'info',
  '#800080': 'accent',
  '#008080': 'info',
  '#c0c0c0': 'secondaryText',
  '#808080': 'mutedText',
  '#ff0000': 'danger',
  '#00ff00': 'success',
  '#ffff00': 'warning',
  '#0000ff': 'info',
  '#ff00ff': 'accent',
  '#00ffff': 'info',
  '#ffffff': 'text',
});

function ink(
  theme: PluginUiThemeV1,
  color: string | undefined,
): string | undefined {
  if (color === undefined) return undefined;
  const role = STANDARD_INK[color];
  // 256-colour and truecolor output keeps the colour the program asked for.
  return role === undefined ? color : theme.colors[role];
}

function styleOf(
  theme: PluginUiThemeV1,
  style: AnsiTextStyle,
  tone: NonNullable<AnsiTextProps['tone']>,
): HappierPortableStyle | null {
  const textInk = ink(theme, style.foreground);
  const surfaceInk = ink(theme, style.background);
  const foreground = style.inverse ? surfaceInk ?? theme.colors.surface : textInk;
  const background = style.inverse ? textInk ?? resolveHappierToneTextColor(theme, tone) : surfaceInk;
  const decoration = style.underline
    ? style.strikethrough ? 'underline line-through' : 'underline'
    : style.strikethrough ? 'line-through' : undefined;
  const next: HappierPortableStyle = {
    ...(foreground === undefined ? {} : { color: foreground }),
    ...(background === undefined ? {} : { backgroundColor: background }),
    ...(style.bold ? { fontWeight: '600' } : {}),
    ...(style.italic ? { fontStyle: 'italic' } : {}),
    ...(style.dim ? { opacity: 0.7 } : {}),
    ...(decoration === undefined
      ? {}
      : { textDecorationLine: decoration }),
  };
  return Object.keys(next).length === 0 ? null : next;
}

const EMPTY_FIND_RANGES: readonly FindTextRange[] = Object.freeze([]);

/**
 * Normalizes Find ranges once into sorted, disjoint, non-empty intervals where `current` wins on overlap.
 * Already-sorted disjoint ranges (the common Find output) pass through in a single O(R) scan with no copy.
 */
function normalizeFindRanges(ranges: readonly FindTextRange[] | undefined): readonly FindTextRange[] {
  if (!ranges || ranges.length === 0) return EMPTY_FIND_RANGES;
  let alreadyNormalized = true;
  let prevEnd = -Infinity;
  for (let i = 0; i < ranges.length; i += 1) {
    const range = ranges[i]!;
    if (range.end <= range.start || range.start < prevEnd) {
      alreadyNormalized = false;
      break;
    }
    prevEnd = range.end;
  }
  if (alreadyNormalized) return ranges;

  const events: { pos: number; deltaAll: number; deltaCurrent: number }[] = [];
  for (let i = 0; i < ranges.length; i += 1) {
    const range = ranges[i]!;
    if (range.end <= range.start) continue;
    if (range.current) {
      events.push({ pos: range.start, deltaAll: 0, deltaCurrent: 1 });
      events.push({ pos: range.end, deltaAll: 0, deltaCurrent: -1 });
    } else {
      events.push({ pos: range.start, deltaAll: 1, deltaCurrent: 0 });
      events.push({ pos: range.end, deltaAll: -1, deltaCurrent: 0 });
    }
  }
  if (events.length === 0) return EMPTY_FIND_RANGES;
  events.sort((a, b) => a.pos - b.pos);

  const merged: FindTextRange[] = [];
  let activeAll = 0;
  let activeCurrent = 0;
  let i = 0;
  while (i < events.length) {
    const pos = events[i]!.pos;
    while (i < events.length && events[i]!.pos === pos) {
      activeAll += events[i]!.deltaAll;
      activeCurrent += events[i]!.deltaCurrent;
      i += 1;
    }
    if (i < events.length && (activeAll > 0 || activeCurrent > 0)) {
      const nextPos = events[i]!.pos;
      if (nextPos > pos) {
        const current = activeCurrent > 0;
        const prev = merged[merged.length - 1];
        if (prev && prev.end === pos && prev.current === current) {
          merged[merged.length - 1] = { start: prev.start, end: nextPos, current };
        } else {
          merged.push({ start: pos, end: nextPos, current });
        }
      }
    }
  }
  return merged;
}

/**
 * Terminal output as safe styled text (plan 02 §7): SGR colours and weights from the shared read-only tokenizer,
 * drawn in the theme's inks so a red error reads in light and dark. It never renders HTML, never follows OSC
 * effects and never emulates a terminal; what a reader selects or copies is the plain text. Find's matches mark
 * the plain-text offsets on top of the colours.
 */
export function AnsiText({
  text,
  tokens,
  plainText,
  ranges,
  variant = 'code',
  tone = 'neutral',
  selectable = true,
  numberOfLines,
  testID,
}: AnsiTextProps): ReactElement {
  const theme = usePluginTheme();
  const palette = useOptionalHappierUiPalette(theme);
  const tokenized = useMemo(
    () =>
      tokens !== undefined
        ? {
            tokens,
            plainText: plainText ?? tokens.map((token) => token.text).join(''),
          }
        : text === undefined && plainText !== undefined
          ? { plainText, tokens: [{ text: plainText, start: 0, end: plainText.length, style: {} }] }
          : tokenizeAnsiText(text ?? ''),
    [tokens, plainText, text],
  );
  const base = tokenized.tokens[0]?.start ?? 0;
  const marks = useMemo(
    () => ({
      all: { backgroundColor: palette?.findMatch ?? theme.colors.control },
      current: {
        backgroundColor: palette?.findMatchCurrent ?? theme.colors.accent,
        color: palette?.findMatchCurrentForeground ?? theme.colors.onAccent,
      },
    }),
    [palette, theme],
  );
  const normalizedRanges = useMemo(() => normalizeFindRanges(ranges), [ranges]);
  const children: ReactNode[] = [];
  let rangeIndex = 0;
  let prevTokenEnd = -Infinity;

  const pushPiece = (
    tokenText: string,
    tokenStart: number,
    from: number,
    to: number,
    style: HappierPortableStyle | null,
    mark: HappierPortableStyle | null,
  ) => {
    const piece = tokenText.slice(from - tokenStart, to - tokenStart);
    children.push(
      mark || style ? (
        <HappierText
          key={`${from}`}
          style={[style, mark]}
          {...(mark === marks.current
            ? { testID: 'find-match-current' }
            : {})}
        >
          {piece}
        </HappierText>
      ) : (
        piece
      ),
    );
  };

  for (const token of tokenized.tokens) {
    const style = styleOf(theme, token.style, tone);
    const start = token.start - base;
    const end = token.end - base;
    if (start < prevTokenEnd) rangeIndex = 0;
    prevTokenEnd = end;

    while (rangeIndex < normalizedRanges.length && normalizedRanges[rangeIndex]!.end <= start) {
      rangeIndex += 1;
    }
    if (rangeIndex >= normalizedRanges.length || normalizedRanges[rangeIndex]!.start >= end) {
      children.push(
        style ? (
          <HappierText key={start} style={style}>
            {token.text}
          </HappierText>
        ) : (
          token.text
        ),
      );
      continue;
    }

    // Walk overlapping sorted disjoint ranges in O(T + R); current precedence is already resolved.
    let cursor = start;
    let idx = rangeIndex;
    while (idx < normalizedRanges.length) {
      const hit = normalizedRanges[idx]!;
      if (hit.start >= end) break;
      const hitFrom = Math.max(start, hit.start);
      const hitTo = Math.min(end, hit.end);
      if (hitFrom > cursor) {
        pushPiece(token.text, start, cursor, hitFrom, style, null);
      }
      if (hitTo > hitFrom) {
        pushPiece(token.text, start, hitFrom, hitTo, style, hit.current ? marks.current : marks.all);
      }
      cursor = hitTo;
      if (hit.end <= end) {
        idx += 1;
        rangeIndex = idx;
      } else {
        break;
      }
    }
    if (cursor < end) {
      pushPiece(token.text, start, cursor, end, style, null);
    }
  }
  return (
    <HappierText
      variant={variant}
      tone={tone}
      selectable={selectable}
      {...(numberOfLines === undefined ? {} : { numberOfLines })}
      {...(testID === undefined ? {} : { testID })}
    >
      {children.length === 0 ? tokenized.plainText : children}
    </HappierText>
  );
}
