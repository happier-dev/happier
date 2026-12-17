import * as React from 'react';
import { themeSurfaceDataSet } from '@happier-dev/plugin-ui';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import { Pressable, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { WrapLinesToggleButton } from '@/components/ui/code/WrapLinesToggleButton';
import { useMarkdownCodeBlockWrap } from './MarkdownCodeBlockWrapState';
import { DiffFilesListView } from '@/components/ui/code/diff/DiffFilesListView';
import { useDiffFilesExpansionState } from '@/components/ui/code/diff/useDiffFilesExpansionState';
import { buildDiffBlocks, buildDiffFileEntries, type DiffFileEntry } from '@/components/ui/code/model/diff/diffViewModel';
import { useSetting } from '@/sync/domains/state/storage';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { t } from '@/text';
import type { FindTextRange } from '@happier-dev/plugin-ui/presentation';

function normalizeFenceLanguage(language: string | null | undefined): string | null {
    const raw = typeof language === 'string' ? language.trim().toLowerCase() : '';
    return raw ? raw : null;
}

function isDiffFenceLanguage(language: string | null): boolean {
    if (!language) return false;
    return language === 'diff' || language === 'patch';
}

type MarkdownCodeBlockProps = Readonly<{
    content: string;
    language: string | null;
    unclosed?: boolean;
    selectable: boolean;
    findRanges?: readonly FindTextRange[];
}>;

const MarkdownPlainCodeBlock = React.memo((props: MarkdownCodeBlockProps) => {
    const [wrapLines, setWrapLines] = useMarkdownCodeBlockWrap();
    const showWrapControls = useSetting('showChatCodeBlockWrapControls');
    const headerRight = React.useMemo(
        () => (showWrapControls !== false ? <WrapLinesToggleButton wrapLines={wrapLines} onChange={setWrapLines} /> : null),
        [setWrapLines, showWrapControls, wrapLines],
    );

    return (
        <CodeBlockView
            code={props.content}
            language={props.language}
            selectable={props.selectable}
            wrap={wrapLines}
            headerRight={headerRight}
            showCopyButton={true}
            scrollTestID="markdown-code-block-scroll"
            findRanges={props.findRanges}
            growing={props.unclosed}
        />
    );
});

const MarkdownDiffCodeBlock = React.memo((props: MarkdownCodeBlockProps) => {
    const tokenizationMaxBytesSetting = useSetting('filesDiffTokenizationMaxBytes');
    const tokenizationMaxBytes = typeof tokenizationMaxBytesSetting === 'number'
        ? tokenizationMaxBytesSetting
        : (settingsDefaults.filesDiffTokenizationMaxBytes as number);

    const canRenderDiff = typeof props.content === 'string' && props.content.length <= tokenizationMaxBytes;
    const [mode, setMode] = React.useState<'diff' | 'code'>(canRenderDiff ? 'diff' : 'code');

    const [wrapLines, setWrapLines] = useMarkdownCodeBlockWrap();
    const wrapLinesInDiffs = useSetting('wrapLinesInDiffs');
    const showWrapControls = useSetting('showChatCodeBlockWrapControls');
    const showLineNumbersInToolViews = useSetting('showLineNumbersInToolViews');
    const fileListVirtualizationMinFilesSetting = useSetting('filesDiffFileListVirtualizationMinFiles');

    const showLineNumbers = showLineNumbersInToolViews === true;
    const showPrefix = showLineNumbers;

    const blocks = React.useMemo(() => {
        if (!canRenderDiff) return [];
        return buildDiffBlocks({ unified_diff: props.content });
    }, [canRenderDiff, props.content]);

    const files: DiffFileEntry[] = React.useMemo(() => {
        if (!canRenderDiff) return [];
        return buildDiffFileEntries(blocks);
    }, [blocks, canRenderDiff]);

    const effectiveMode: 'diff' | 'code' = React.useMemo(() => {
        if (!canRenderDiff) return 'code';
        if (files.length === 0) return 'code';
        return mode;
    }, [canRenderDiff, files.length, mode]);

    const fileListVirtualizationMinFiles = typeof fileListVirtualizationMinFilesSetting === 'number' && fileListVirtualizationMinFilesSetting > 0
        ? fileListVirtualizationMinFilesSetting
        : (settingsDefaults.filesDiffFileListVirtualizationMinFiles as number);
    const virtualizeFileList = files.length >= fileListVirtualizationMinFiles;

    const { expandedKeys, toggleExpanded } = useDiffFilesExpansionState({
        files,
        defaultExpanded: files.length <= 1,
    });

    const codeView = (
        <CodeBlockView
            code={props.content}
            language={props.language}
            selectable={props.selectable}
            wrap={wrapLines}
            headerRight={showWrapControls !== false ? <WrapLinesToggleButton wrapLines={wrapLines} onChange={setWrapLines} /> : null}
            showCopyButton={true}
            scrollTestID="markdown-code-block-scroll"
            findRanges={props.findRanges}
        />
    );

    if (!canRenderDiff || props.findRanges?.length || files.length === 0) return codeView;

    return (
        <View {...(effectiveMode === 'diff' ? { dataSet: themeSurfaceDataSet('code-block', 'root', 'default') } : {})} style={effectiveMode === 'diff' ? themeSurfaceStyles.surface({ surface: 'code-block', part: 'root', state: 'default' }) : undefined}>
            <View {...{ dataSet: themeSurfaceDataSet('code-block', 'header', 'default') }} style={[styles.toggleRow, themeSurfaceStyles.surface({ surface: 'code-block', part: 'header', state: 'default' })]}>
                <Pressable
                    testID="markdown-code-block-toggle:diff"
                    accessibilityRole="button"
                    onPress={() => setMode('diff')}
                    style={[styles.toggleButton, effectiveMode === 'diff' ? styles.toggleButtonActive : null]}
                >
                    <Text style={[styles.toggleText, effectiveMode === 'diff' ? styles.toggleTextActive : null]}>
                        {t('markdown.diffLabel')}
                    </Text>
                </Pressable>
                <Pressable
                    testID="markdown-code-block-toggle:code"
                    accessibilityRole="button"
                    onPress={() => setMode('code')}
                    style={[styles.toggleButton, effectiveMode === 'code' ? styles.toggleButtonActive : null]}
                >
                    <Text style={[styles.toggleText, effectiveMode === 'code' ? styles.toggleTextActive : null]}>
                        {t('markdown.codeLabel')}
                    </Text>
                </Pressable>
            </View>

            {effectiveMode === 'diff' ? (
                <View {...{ dataSet: themeSurfaceDataSet('code-block', 'body', 'default') }} style={themeSurfaceStyles.surface({ surface: 'code-block', part: 'body', state: 'default' })}>
                <DiffFilesListView
                    files={files}
                    expandedKeys={expandedKeys}
                    onToggleExpanded={toggleExpanded}
                    canRenderInlineDiffs={true}
                    wrapLines={wrapLinesInDiffs !== false}
                    showLineNumbers={showLineNumbers}
                    showPrefix={showPrefix}
                    virtualizeFileList={virtualizeFileList}
                    virtualizedListLayout="intrinsic"
                />
                </View>
            ) : codeView}
        </View>
    );
});

export const MarkdownCodeBlock = React.memo((props: MarkdownCodeBlockProps) => {
    const normalizedLanguage = normalizeFenceLanguage(props.language);
    // A partial patch would be re-parsed as a diff on every chunk; it reads as code until its fence closes.
    if (props.unclosed || !isDiffFenceLanguage(normalizedLanguage)) {
        return <MarkdownPlainCodeBlock {...props} />;
    }
    return <MarkdownDiffCodeBlock {...props} />;
});

const styles = StyleSheet.create((theme) => ({
    toggleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 8,
        paddingTop: 8,
        paddingBottom: 4,
    },
    toggleButton: {
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 8,
        backgroundColor: theme.colors.surface.inset,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
    },
    toggleButtonActive: {
        backgroundColor: theme.colors.surface.elevated,
        borderColor: theme.colors.text.link ?? theme.colors.border.default,
    },
    toggleText: {
        fontSize: 12,
        color: theme.colors.text.secondary,
        fontWeight: '600',
    },
    toggleTextActive: {
        color: theme.colors.text.primary,
    },
}));
