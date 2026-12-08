import React from 'react';
import { Platform, View, type TextStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { Typography } from '@/constants/Typography';
import {
  tokenizeSimpleSyntaxText,
  type SimpleSyntaxTokenType,
} from '@/components/ui/code/tokenization/simpleSyntaxTokenizer';
import { Text } from '@/components/ui/text/Text';
import { TextSpan } from '@/components/ui/text/TextSpan';
import { useGlassBackedInk } from '@/components/ui/glass/glassBackedInk';
import { FindHighlightedText, sliceFindRanges } from '@/components/ui/text/FindHighlightedText';
import type { FindTextRange } from '@happier-dev/plugin-ui/presentation';


export type SimpleSyntaxTokenStyles = Readonly<Record<SimpleSyntaxTokenType, TextStyle>>;

interface SimpleSyntaxHighlighterProps {
  code: string;
  language: string | null;
  selectable: boolean;
  /**
   * When true, long lines soft-wrap (`pre-wrap` + `break-word` on web) instead
   * of preserving single-line `pre` layout for horizontal scroll containers.
   * Used by wrapping code blocks (e.g. onboarding command cards, spec §2 /
   * F-W13-1) where the full content must be readable without scrolling.
   */
  wrap?: boolean;
  findRanges?: readonly FindTextRange[];
  /** Defaults to the code-block size (14/20); compact surfaces such as hover cards pass a smaller pair. */
  fontSize?: number;
  lineHeight?: number;
}

const WRAP_CONTAINER_STYLE = { width: '100%' as const };
const NOWRAP_CONTAINER_STYLE = { flexShrink: 0, alignSelf: 'flex-start' as const };
const NOWRAP_TEXT_STYLE: TextStyle = { flexShrink: 0 };
const WEB_WRAP_TEXT_STYLE = { whiteSpace: 'pre-wrap', wordBreak: 'break-word' } as unknown as TextStyle;
const WEB_NOWRAP_TEXT_STYLE = { whiteSpace: 'pre', display: 'inline-block' } as unknown as TextStyle;

export function buildSimpleSyntaxTokenStyles(
  theme: any,
  ink: (color: string | undefined) => string | undefined,
): SimpleSyntaxTokenStyles {
  const fallback = theme.colors.text.primary ?? '#111';
  return {
    keyword: { color: ink(theme.colors.syntax.keyword ?? fallback), fontWeight: '600' },
    string: { color: ink(theme.colors.syntax.string ?? fallback), fontWeight: '400' },
    number: { color: ink(theme.colors.syntax.number ?? fallback), fontWeight: '400' },
    comment: { color: ink(theme.colors.syntax.comment ?? fallback), fontWeight: '400' },
    default: { color: ink(theme.colors.syntax.default ?? fallback), fontWeight: '400' },
  };
}

/**
 * Pure line renderer that consumes pre-resolved syntax styles so multi-line blocks
 * (CodeBlockView on native) resolve theme and glass-backed inks once per block rather than per line.
 */
export const SimpleSyntaxHighlighterWithStyles = React.memo(function SimpleSyntaxHighlighterWithStyles({
  code,
  language,
  selectable,
  wrap = false,
  findRanges,
  fontSize = 14,
  lineHeight = 20,
  tokenStyles,
  monoFontFamily,
}: SimpleSyntaxHighlighterProps & Readonly<{
  tokenStyles: SimpleSyntaxTokenStyles;
  monoFontFamily: string | undefined;
}>) {
  const webTextWrapStyle: TextStyle | null = Platform.OS === 'web'
    ? (wrap ? WEB_WRAP_TEXT_STYLE : WEB_NOWRAP_TEXT_STYLE)
    : null;

  const tokens = React.useMemo(() => tokenizeSimpleSyntaxText({ text: code, language }), [code, language]);
  const textStyle = React.useMemo(
    () => [
      {
        fontFamily: monoFontFamily,
        fontSize,
        lineHeight,
      },
      wrap ? null : NOWRAP_TEXT_STYLE,
      webTextWrapStyle,
    ],
    [fontSize, lineHeight, monoFontFamily, webTextWrapStyle, wrap],
  );
  let offset = 0;

  return (
    <View style={wrap ? WRAP_CONTAINER_STYLE : NOWRAP_CONTAINER_STYLE}>
      <Text selectable={selectable} style={textStyle}>
        {tokens.map((token, index) => {
          const ranges = sliceFindRanges(findRanges, offset, token.text.length);
          offset += token.text.length;
          return (
            <TextSpan key={index} style={tokenStyles[token.type]}>
              {ranges?.length ? <FindHighlightedText text={token.text} ranges={ranges} selectable={selectable} /> : token.text}
            </TextSpan>
          );
        })}
      </Text>
    </View>
  );
});

export const SimpleSyntaxHighlighter: React.FC<SimpleSyntaxHighlighterProps> = React.memo((props) => {
  const { theme } = useUnistyles();
  // Tokens are spans of the line's one app Text: resolve their ink here, once, as that Text resolves its own.
  const ink = useGlassBackedInk();
  const monoFontFamily = Typography.mono().fontFamily;
  const keywordColor = theme.colors.syntax.keyword;
  const stringColor = theme.colors.syntax.string;
  const numberColor = theme.colors.syntax.number;
  const commentColor = theme.colors.syntax.comment;
  const defaultColor = theme.colors.syntax.default;
  const fallbackColor = theme.colors.text.primary;
  const tokenStyles = React.useMemo(
    () => buildSimpleSyntaxTokenStyles(
      { colors: { text: { primary: fallbackColor }, syntax: { keyword: keywordColor, string: stringColor, number: numberColor, comment: commentColor, default: defaultColor } } },
      ink,
    ),
    [commentColor, defaultColor, fallbackColor, ink, keywordColor, numberColor, stringColor],
  );

  return (
    <SimpleSyntaxHighlighterWithStyles
      {...props}
      tokenStyles={tokenStyles}
      monoFontFamily={monoFontFamily}
    />
  );
});
