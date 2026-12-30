import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { useCodeSyntaxHighlighting } from '@/components/ui/code/highlighting/useCodeSyntaxHighlighting';
import { evaluateCodeHighlightingBudget } from '@/components/ui/code/highlighting/evaluateCodeHighlightingBudget';
import { CODE_BLOCK_LINE_HEIGHT, CodeBlockViewFrame } from './CodeBlockViewFrame';
import {
    buildSimpleSyntaxTokenStyles,
    SimpleSyntaxHighlighterWithStyles,
} from '@/components/ui/media/SimpleSyntaxHighlighter';
import { useGlassBackedInk } from '@/components/ui/glass/glassBackedInk';
import { Typography } from '@/constants/Typography';
import { Text } from '@/components/ui/text/Text';
import { FindHighlightedText, sliceFindRanges } from '@/components/ui/text/FindHighlightedText';
import { resolveCodeMonoFontFamily } from '../codeTypography';
import { normalizeHappierCodeLanguage } from '@happier-dev/plugin-ui/presentation';

import type { CodeBlockViewProps } from './codeBlockViewTypes';
import { useDrawnCode } from './useDrawnCode';

export type { CodeBlockViewProps } from './codeBlockViewTypes';

const LINE_ROW_STYLE = { minHeight: CODE_BLOCK_LINE_HEIGHT } as const;
const CONTAINER_NOWRAP_STYLE = { flexShrink: 0 } as const;
const CONTAINER_WRAP_STYLE = {} as const;

export const CodeBlockView = React.memo<CodeBlockViewProps>(({
    code: wholeCode,
    language = null,
    showHeaderRow = true,
    selectable = true,
    wrap = false,
    showCopyButton = false,
    headerLeft,
    headerRight,
    scrollTestID,
    containerStyle,
    findRanges,
    markedLines,
    growing = false,
    firstPartCharacters,
}) => {
    const { drawn: code, rest } = useDrawnCode(wholeCode, findRanges, firstPartCharacters);
    const { theme } = useUnistyles();
    const ink = useGlassBackedInk();
    const normalizedLanguage = normalizeHappierCodeLanguage(language) ?? null;
    const syntax = useCodeSyntaxHighlighting({ language: normalizedLanguage });

    const maxBytes = syntax.maxBytes ?? 0;
    const maxLines = syntax.maxLines ?? 0;
    const maxLineLength = syntax.maxLineLength ?? 0;

    const budget = React.useMemo(() => {
        if (growing) return null;
        return evaluateCodeHighlightingBudget(code, { maxBytes, maxLines, maxLineLength });
    }, [code, growing, maxBytes, maxLineLength, maxLines]);

    const shouldHighlight = !growing
        && syntax.mode !== 'off'
        && Boolean(syntax.language)
        && Boolean(budget?.withinBudget);

    const lines = React.useMemo(
        () => budget
            ? (budget.lines ?? budget.normalizedCode.split('\n'))
            : String(code ?? '').replace(/\r\n/g, '\n').split('\n'),
        [budget, code],
    );

    const monoFontFamily = Typography.mono().fontFamily;
    const keywordColor = theme.colors.syntax.keyword;
    const stringColor = theme.colors.syntax.string;
    const numberColor = theme.colors.syntax.number;
    const commentColor = theme.colors.syntax.comment;
    const defaultColor = theme.colors.syntax.default;
    const primaryColor = theme.colors.text.primary;

    const tokenStyles = React.useMemo(
        () => (shouldHighlight
            ? buildSimpleSyntaxTokenStyles(
                {
                    colors: {
                        text: { primary: primaryColor },
                        syntax: {
                            keyword: keywordColor,
                            string: stringColor,
                            number: numberColor,
                            comment: commentColor,
                            default: defaultColor,
                        },
                    },
                },
                ink,
            )
            : null),
        [commentColor, defaultColor, ink, keywordColor, numberColor, primaryColor, shouldHighlight, stringColor],
    );

    const plainLineTextStyle = React.useMemo(
        () => ({
            fontFamily: resolveCodeMonoFontFamily(),
            fontSize: 14,
            lineHeight: CODE_BLOCK_LINE_HEIGHT,
            color: primaryColor,
            flexShrink: wrap ? undefined : 0,
            alignSelf: wrap ? undefined : 'flex-start' as const,
        }),
        [primaryColor, wrap],
    );

    let lineOffset = 0;

    // A single native Text spanning a wide, long block can measure correctly but
    // paint completely blank on iOS. Keep each line on its own text surface;
    // the frame still owns scrolling and copying the complete original code.
    const content = (
        <View style={wrap ? CONTAINER_WRAP_STYLE : CONTAINER_NOWRAP_STYLE}>
            {lines.map((line, index) => {
                const ranges = sliceFindRanges(findRanges, lineOffset, line.length);
                // Find uses offsets in the original code, including CRLF separators.
                const newline = code.indexOf('\n', lineOffset);
                lineOffset = newline < 0 ? code.length : newline + 1;
                return (
                    <View key={index} style={LINE_ROW_STYLE}>
                        {shouldHighlight && tokenStyles ? (
                            <SimpleSyntaxHighlighterWithStyles
                                code={line}
                                language={syntax.language}
                                selectable={selectable}
                                wrap={wrap}
                                findRanges={ranges}
                                tokenStyles={tokenStyles}
                                monoFontFamily={monoFontFamily}
                            />
                        ) : (
                            <Text selectable={selectable} style={plainLineTextStyle}>
                                {ranges?.length ? <FindHighlightedText text={line} ranges={ranges} selectable={selectable} /> : line}
                            </Text>
                        )}
                    </View>
                );
            })}
        </View>
    );

    return (
        <CodeBlockViewFrame
            code={wholeCode}
            rest={rest}
            language={normalizedLanguage}
            showHeaderRow={showHeaderRow}
            selectable={selectable}
            wrap={wrap}
            showCopyButton={showCopyButton}
            headerLeft={headerLeft}
            headerRight={headerRight}
            scrollTestID={scrollTestID}
            containerStyle={containerStyle}
            markedLines={markedLines}
        >
            {content}
        </CodeBlockViewFrame>
    );
});
