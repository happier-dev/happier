import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { glassContentFill } from '@/components/ui/glass/glassSurfacePaint';
import { ToolSectionView } from '../../shell/presentation/ToolSectionView';
import type { ToolViewProps } from '../core/_registry';
import { CodeView } from '@/components/ui/media/CodeView';
import { maybeParseJson } from '@happier-dev/protocol/activity/parseJson';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { toolTextBlock, type ToolDisplayTextProjector } from '../core/toolDisplayTextTypes';
import { ToolFindText, useToolFindState } from '../core/ToolFindText';

const TEXT_ELLIPSIS = '…';


function extractReadContent(result: unknown): { content: string; numLines?: number } | null {
    const parsed = maybeParseJson(result);
    if (typeof parsed === 'string' && parsed.trim().length > 0) {
        return { content: parsed };
    }

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        const file = (obj.file && typeof obj.file === 'object' && !Array.isArray(obj.file)) ? (obj.file as Record<string, unknown>) : null;
        const content = (file && typeof file.content === 'string')
            ? file.content
            : (typeof obj.content === 'string')
                ? obj.content
                : null;
        if (!content) return null;

        const numLines = typeof file?.numLines === 'number' ? (file.numLines as number) : undefined;
        return { content, numLines };
    }

    return null;
}

function truncateLines(text: string, maxLines: number): { text: string; truncated: boolean } {
    if (maxLines <= 0) return { text: '', truncated: text.length > 0 };
    let newlineCount = 0;
    let pos = -1;
    while (newlineCount < maxLines) {
        pos = text.indexOf('\n', pos + 1);
        if (pos === -1) return { text, truncated: false };
        newlineCount += 1;
    }
    const cut = pos > 0 && text.charCodeAt(pos - 1) === 13 ? pos - 1 : pos;
    const prefix = text.slice(0, cut);
    return { text: prefix.includes('\r\n') ? prefix.replace(/\r\n/g, '\n') : prefix, truncated: true };
}

function resolveReadDetails(state: ToolViewProps['tool']['state'], result: unknown, hasResultMedia?: boolean) {
    if (state !== 'completed') return null;
    const extracted = extractReadContent(result);
    if (extracted) return { kind: 'text' as const, content: extracted.content };
    return hasResultMedia ? null : { kind: 'unavailable' as const };
}

export const projectReadDisplayText: ToolDisplayTextProjector = (tool, _metadata, context) => {
    const details = resolveReadDetails(tool.state, tool.result, context?.hasResultMedia);
    if (!details) return [];
    return toolTextBlock('tool-read', details.kind === 'text' ? details.content : t('tools.workflowActivityView.unavailable'));
};

export const ReadView = React.memo<ToolViewProps>(({ tool, detailLevel, messageId, hasResultMedia }) => {
    const find = useToolFindState(messageId);
    const details = React.useMemo(
        () => resolveReadDetails(tool.state, tool.result, hasResultMedia),
        [tool.result, tool.state, hasResultMedia],
    );
    if (!details) return null;
    if (details.kind === 'unavailable') {
        return (
            <ToolSectionView>
                <ToolFindText text={t('tools.workflowActivityView.unavailable')} blockId="tool-read" messageId={messageId} style={styles.unavailable} />
            </ToolSectionView>
        );
    }

    // Protect the UI from extremely large reads; keep `_raw` for debugging.
    const maxLines = detailLevel === 'full' ? 400 : 20;
    const { text, truncated } = find.active ? { text: details.content, truncated: false } : truncateLines(details.content, maxLines);
    return (
        <ToolSectionView fullWidth>
            <View style={styles.container}>
                <CodeView code={text} findRanges={find.ranges('tool-read')} />
                {truncated ? <Text style={styles.more}>{TEXT_ELLIPSIS}</Text> : null}
            </View>
        </ToolSectionView>
    );
});

const styles = StyleSheet.create((theme) => ({
    container: {
        padding: theme.space.s12,
        borderRadius: 8,
        backgroundColor: glassContentFill(theme.colors.surface.inset, theme.colors, { nested: true }),
        gap: theme.space.s6,
    },
    more: {
        fontSize: 12,
        color: theme.colors.text.secondary,
        fontFamily: 'Menlo',
    },
    unavailable: {
        color: theme.colors.text.secondary,
    },
}));
