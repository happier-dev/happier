import * as React from 'react';
import type { TextStyle } from 'react-native';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { TextSpan } from '@/components/ui/text/TextSpan';
import { useGlassBackedInk } from '@/components/ui/glass/glassBackedInk';
import { SimpleSyntaxHighlighter } from '@/components/ui/media/SimpleSyntaxHighlighter';
import { useCodeSyntaxHighlighting } from '@/components/ui/code/highlighting/useCodeSyntaxHighlighting';
import { evaluateCodeHighlightingBudget } from '@/components/ui/code/highlighting/evaluateCodeHighlightingBudget';
import type { ShikiInlineToken } from '@/components/ui/code/highlighting/shiki/shikiTokenize.web';
import {
    readShikiTokenizedLines,
    resolveHappierShikiThemeId,
    retainShikiWorker,
    shikiTokenizeLines,
} from '@/components/ui/code/highlighting/shiki/shikiTokenize.web';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { resolveCodeMonoFontFamily } from '../codeTypography';
import { FindHighlightedText, sliceFindRanges } from '@/components/ui/text/FindHighlightedText';

import type { CodeBlockViewProps } from './codeBlockViewTypes';
import { useDrawnCode } from './useDrawnCode';
import { CODE_BLOCK_LINE_HEIGHT, CodeBlockViewFrame } from './CodeBlockViewFrame';

// A browser also breaks a line after a hyphen, which splits `--bind` into `-` and `-bind`. Each word is
// one unbreakable unit, so a wrapped command breaks only at whitespace; a word wider than the block still folds.
const wholeWordStyle = { display: 'inline-block', maxWidth: '100%', overflowWrap: 'anywhere' } as unknown as TextStyle;

// Each word is a span of the block's one app Text, which owns typography, scaling and selectability.
function WholeWords(props: Readonly<{ text: string }>) {
    return (
        <>
            {props.text.split(/(\s+)/).map((part, index) => (part && !/^\s/.test(part)
                ? <TextSpan key={index} style={wholeWordStyle}>{part}</TextSpan>
                : part))}
        </>
    );
}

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
    const isDark = theme.dark === true;
    // Tokens are spans of the block's one app Text: resolve their ink here, once, as that Text resolves its own.
    const ink = useGlassBackedInk();

    const syntax = useCodeSyntaxHighlighting({ language });

    const maxBytes = syntax.maxBytes ?? 0;
    const maxLines = syntax.maxLines ?? 0;
    const maxLineLength = syntax.maxLineLength ?? 0;

    const budget = React.useMemo(() => {
        return evaluateCodeHighlightingBudget(code, { maxBytes, maxLines, maxLineLength });
    }, [code, maxBytes, maxLineLength, maxLines]);

    const shikiEnabled = Platform.OS === 'web'
        && !growing
        && syntax.mode === 'advanced'
        && Boolean(syntax.language)
        && budget.withinBudget;

    const simpleEnabled = syntax.mode === 'simple'
        && !growing
        && Boolean(syntax.language)
        && budget.withinBudget;

    const [loadedTokensState, setLoadedTokensState] = React.useState<Readonly<{
        key: string;
        tokensByLine: readonly (readonly ShikiInlineToken[])[];
    }> | null>(null);

    const lines = budget.lines;
    const themeId = React.useMemo(
        () => (shikiEnabled ? resolveHappierShikiThemeId({ isDark, colors: theme.colors }) : null),
        [isDark, shikiEnabled, theme.colors],
    );
    const shikiRequestKey = shikiEnabled && lines && syntax.language && themeId
        ? `${themeId}\u0000${syntax.language}\u0000${code}`
        : null;
    // Cached blocks mount directly with their colors in O(1) without a plain first pass;
    // uncached blocks render plain text immediately with identical typography/wrapping while the worker highlights off-thread.
    const readyTokensByLine = React.useMemo(() => shikiEnabled && lines && syntax.language
        ? readShikiTokenizedLines({ isDark, language: syntax.language, lines, colors: theme.colors })?.tokensByLine ?? null
        : null, [isDark, lines, shikiEnabled, syntax.language, theme.colors]);
    const loadedTokensByLine = shikiRequestKey && loadedTokensState?.key === shikiRequestKey
        ? loadedTokensState.tokensByLine
        : null;
    const tokensByLine = readyTokensByLine ?? loadedTokensByLine;

    const presentationSignal = useLayoutPresentationSignal();
    React.useEffect(() => {
        if (!shikiEnabled) return;
        return followSignal(presentationSignal, (presented) => (presented ? retainShikiWorker() : undefined));
    }, [presentationSignal, shikiEnabled]);
    const hasFindRanges = Boolean(findRanges?.length);
    // Shiki consumes normalized lines; Find's ranges retain the original UTF-16 source offsets.
    const sourceLineOffsets = React.useMemo(() => {
        if (!shikiEnabled || !hasFindRanges) return null;
        let offset = 0;
        return code.split('\n').map(line => {
            const start = offset;
            offset += line.length + 1;
            return start;
        });
    }, [code, shikiEnabled, hasFindRanges]);

    React.useEffect(() => {
        if (!shikiEnabled || !shikiRequestKey) {
            setLoadedTokensState(null);
            return;
        }
        const lang = syntax.language;
        if (!lang || !lines) {
            setLoadedTokensState(null);
            return;
        }
        if (readyTokensByLine) return;

        return followSignal(presentationSignal, (presented) => {
            if (!presented) return undefined;
            const cached = readShikiTokenizedLines({ isDark, language: lang, lines, colors: theme.colors });
            if (cached) {
                setLoadedTokensState((prev) => (prev?.key === shikiRequestKey ? prev : { key: shikiRequestKey, tokensByLine: cached.tokensByLine }));
                return undefined;
            }
            let cancelled = false;
            fireAndForget((async () => {
                try {
                    const { tokensByLine: out } = await shikiTokenizeLines({ isDark, language: lang, lines, colors: theme.colors });
                    if (cancelled) return;
                    setLoadedTokensState({ key: shikiRequestKey, tokensByLine: out });
                } catch {
                    if (cancelled) return;
                    setLoadedTokensState((prev) => (prev?.key === shikiRequestKey ? null : prev));
                }
            })());

            return () => {
                cancelled = true;
            };
        });
    }, [isDark, lines, presentationSignal, readyTokensByLine, shikiEnabled, shikiRequestKey, syntax.language, theme.colors]);

    const webWhitespaceStyle: TextStyle | null = React.useMemo(() => {
        // React Native Web supports CSS `white-space` and `word-break`, but React Native's `TextStyle` typing does not.
        return ({
            whiteSpace: wrap ? 'pre-wrap' : 'pre',
            wordBreak: 'break-word',
        } as unknown as TextStyle);
    }, [wrap]);

    const content = shikiEnabled && lines && tokensByLine ? (
        <View collapsable={false}>
                    <Text
                        selectable={selectable}
                        style={[
                            {
                                fontFamily: resolveCodeMonoFontFamily(),
                                fontSize: 14,
                                lineHeight: CODE_BLOCK_LINE_HEIGHT,
                                color: theme.colors.text.primary,
                    },
                    webWhitespaceStyle,
                ]}
            >
                {tokensByLine.map((row, rowIndex) => {
                    let offset = sourceLineOffsets?.[rowIndex] ?? 0;
                    return (
                        <React.Fragment key={rowIndex}>
                            {row.map((token, tokenIndex) => {
                                const ranges = sliceFindRanges(findRanges, offset, token.text.length);
                                offset += token.text.length;
                                return (
                                    <TextSpan key={tokenIndex} style={{ color: ink(token.color) }}>
                                        {ranges?.length ? <FindHighlightedText text={token.text} ranges={ranges} selectable={selectable} /> : token.text}
                                    </TextSpan>
                                );
                            })}
                            {rowIndex < tokensByLine.length - 1 ? '\n' : null}
                        </React.Fragment>
                    );
                })}
            </Text>
        </View>
    ) : simpleEnabled ? (
        <SimpleSyntaxHighlighter
            code={code}
            language={syntax.language}
            selectable={selectable}
            wrap={wrap}
            findRanges={findRanges}
        />
    ) : shikiEnabled || growing ? (
        <View collapsable={false}>
            <Text
                selectable={selectable}
                style={[
                    {
                        fontFamily: resolveCodeMonoFontFamily(),
                        fontSize: 14,
                        lineHeight: CODE_BLOCK_LINE_HEIGHT,
                        color: theme.colors.text.primary,
                    },
                    webWhitespaceStyle,
                ]}
            >
                {findRanges?.length ? <FindHighlightedText text={code} ranges={findRanges} selectable={selectable} /> : code}
            </Text>
        </View>
    ) : (
        <Text
            selectable={selectable}
            style={[
                {
                    fontFamily: resolveCodeMonoFontFamily(),
                    fontSize: 14,
                    lineHeight: CODE_BLOCK_LINE_HEIGHT,
                    color: theme.colors.text.primary,
                },
                webWhitespaceStyle,
            ]}
        >
            {findRanges?.length ? <FindHighlightedText text={code} ranges={findRanges} selectable={selectable} /> : wrap ? <WholeWords text={code} /> : code}
        </Text>
    );

    return (
        <CodeBlockViewFrame
            code={wholeCode}
            rest={rest}
            language={language}
            showHeaderRow={showHeaderRow}
            selectable={selectable}
            wrap={wrap}
            showCopyButton={showCopyButton}
            headerLeft={headerLeft}
            headerRight={headerRight}
            scrollTestID={scrollTestID}
            containerStyle={containerStyle}
            markedLines={markedLines}
            currentFindStart={findRanges?.find(range => range.current)?.start}
        >
            {content}
        </CodeBlockViewFrame>
    );
});
