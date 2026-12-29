import React from 'react';
import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import type { CodeLine } from '@/components/ui/code/model/codeLineTypes';

import { CodeLinesViewCore, type CodeLinesViewProps } from './CodeLinesViewCore';
import { resolveEffectiveSyntaxHighlighting } from './resolveEffectiveSyntaxHighlighting';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { ShikiInlineToken } from '@/components/ui/code/highlighting/shiki/shikiTokenize.web';
import { readShikiTokenizedLines, retainShikiWorker, shikiTokenizeLines } from '@/components/ui/code/highlighting/shiki/shikiTokenize.web';

export function CodeLinesView(props: CodeLinesViewProps) {
    const { theme } = useUnistyles();
    const syntaxLines = props.syntaxHighlightingLines ?? props.lines;

    const effectiveSyntaxHighlighting = React.useMemo(() => {
        return resolveEffectiveSyntaxHighlighting({ lines: syntaxLines, config: props.syntaxHighlighting });
    }, [syntaxLines, props.syntaxHighlighting]);

    const [loadedAdvancedTokensByLine, setLoadedAdvancedTokens] = React.useState<ReadonlyMap<CodeLine, readonly ShikiInlineToken[]> | null>(null);
    const [advancedTokensRevision, setAdvancedTokensRevision] = React.useState(0);

    const isDark = theme.dark === true;
    const shikiEnabled = effectiveSyntaxHighlighting.mode === 'advanced'
        && Platform.OS === 'web'
        && Boolean(effectiveSyntaxHighlighting.language);

    const tokenInputs = React.useMemo(() => {
        if (!shikiEnabled) return null;
        const hasBothSides = syntaxLines.some((line) => line.kind === 'remove')
            && syntaxLines.some((line) => line.kind === 'add' || line.kind === 'context');
        const sides = hasBothSides ? [
            syntaxLines.filter((line) => line.kind !== 'add'),
            syntaxLines.filter((line) => line.kind !== 'remove'),
        ] : [syntaxLines];
        return sides.map((lines) => ({
            lines,
            code: lines.map((line) => line.renderIsHeaderLine ? '' : line.renderCodeText),
        }));
    }, [syntaxLines, shikiEnabled]);

    const indexTokensByLine = React.useCallback((groups: readonly (readonly (readonly ShikiInlineToken[])[] | undefined)[]) => {
        if (!tokenInputs) return null;
        const out = new Map<CodeLine, readonly ShikiInlineToken[]>();
        for (const [groupIndex, { lines }] of tokenInputs.entries()) {
            const tokens = groups[groupIndex];
            if (!tokens) return null;
            // Each side carries its own grammar state. For shared rows the new side takes precedence.
            for (const [index, line] of lines.entries()) {
                if (line.renderIsHeaderLine || line.renderCodeText.length > effectiveSyntaxHighlighting.maxLineLength) continue;
                const row = tokens[index];
                if (row) out.set(line, row);
            }
        }
        return out;
    }, [effectiveSyntaxHighlighting.maxLineLength, tokenInputs]);

    const readReadyTokens = React.useCallback(() => {
        const language = effectiveSyntaxHighlighting.language;
        if (!language || !tokenInputs) return null;
        return indexTokensByLine(tokenInputs.map(({ code }) =>
            readShikiTokenizedLines({ isDark, language, lines: code, colors: theme.colors })?.tokensByLine,
        ));
    }, [effectiveSyntaxHighlighting.language, indexTokensByLine, isDark, theme.colors, tokenInputs]);

    // With the highlighter and grammar already loaded, the lines mount with their colors instead of drawing plain
    // text first and redrawing every line when the tokens arrive.
    const readyAdvancedTokensByLine = React.useMemo(readReadyTokens, [readReadyTokens]);

    const presentationSignal = useLayoutPresentationSignal();
    React.useEffect(() => {
        if (!shikiEnabled) return;
        return followSignal(presentationSignal, (presented) => (presented ? retainShikiWorker() : undefined));
    }, [presentationSignal, shikiEnabled]);

    React.useEffect(() => {
        if (!shikiEnabled) {
            setLoadedAdvancedTokens(null);
            return;
        }
        const syntaxLanguage = effectiveSyntaxHighlighting.language;
        if (!syntaxLanguage) {
            setLoadedAdvancedTokens(null);
            return;
        }
        if (!tokenInputs) return;
        if (readyAdvancedTokensByLine) return;

        return followSignal(presentationSignal, (presented) => {
            if (!presented) return undefined;
            const cached = readReadyTokens();
            if (cached) {
                setLoadedAdvancedTokens(cached);
                setAdvancedTokensRevision((v) => v + 1);
                return undefined;
            }
            let cancelled = false;

            fireAndForget((async () => {
                try {
                    const groups = await Promise.all(tokenInputs.map(({ code }) => shikiTokenizeLines({
                        isDark,
                        language: syntaxLanguage,
                        lines: code,
                        colors: theme.colors,
                    })));

                    if (cancelled) return;
                    setLoadedAdvancedTokens(indexTokensByLine(groups.map((group) => group.tokensByLine)));
                    setAdvancedTokensRevision((v) => v + 1);
                } catch {
                    if (cancelled) return;
                    setLoadedAdvancedTokens(null);
                }
            })());

            return () => {
                cancelled = true;
            };
        });
    }, [
        effectiveSyntaxHighlighting.language,
        indexTokensByLine,
        isDark,
        presentationSignal,
        readReadyTokens,
        readyAdvancedTokensByLine,
        shikiEnabled,
        theme.colors,
        tokenInputs,
    ]);

    // A ready set changes only with the lines, language or theme, which reach the core's rows by themselves.
    const advancedTokensByLine = readyAdvancedTokensByLine ?? loadedAdvancedTokensByLine;

    const getAdvancedTokens = React.useCallback((idx: number) => {
        const line = props.lines[idx];
        return line ? advancedTokensByLine?.get(line) ?? null : null;
    }, [advancedTokensByLine, props.lines]);

    return (
        <CodeLinesViewCore
            {...props}
            advancedTokensRevision={advancedTokensRevision}
            getAdvancedTokens={getAdvancedTokens}
        />
    );
}
