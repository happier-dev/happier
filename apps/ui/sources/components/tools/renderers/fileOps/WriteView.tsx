import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import { ToolViewProps } from '../core/_registry';
import { ToolSectionView } from '../../shell/presentation/ToolSectionView';
import { knownTools } from '@/components/tools/catalog';
import { ToolDiffView } from '@/components/tools/shell/presentation/ToolDiffView';
import { useSetting } from '@/sync/domains/state/storage';

import type { ToolDisplayTextProjector } from '../core/toolDisplayTextTypes';
import { useToolFindState } from '../core/ToolFindText';
import { Text } from '@/components/ui/text/Text';
import { buildToolFileDiffLines, projectToolDiffLines } from './toolDiffDisplayText';


function truncateLines(text: string, maxLines: number): string {
    if (maxLines <= 0) return '';
    let newlineCount = 0;
    let pos = -1;
    while (newlineCount < maxLines) {
        pos = text.indexOf('\n', pos + 1);
        if (pos === -1) return text;
        newlineCount += 1;
    }
    const cut = pos > 0 && text.charCodeAt(pos - 1) === 13 ? pos - 1 : pos;
    const prefix = text.slice(0, cut);
    return prefix.includes('\r\n') ? prefix.replace(/\r\n/g, '\n') : prefix;
}

function truncateOneLine(text: string, maxChars: number): string {
    const newlineIndex = text.indexOf('\n');
    const end = newlineIndex === -1
        ? text.length
        : (newlineIndex > 0 && text.charCodeAt(newlineIndex - 1) === 13 ? newlineIndex - 1 : newlineIndex);
    if (end <= maxChars) return newlineIndex === -1 ? text : text.slice(0, end);
    return `${text.slice(0, maxChars - 1)}…`;
}

function readWriteInput(input: unknown) {
    let contents: string = '<no contents>';
    let filePath: string | null = null;
    const parsed = knownTools.Write.input.safeParse(input);
    if (parsed.success && typeof parsed.data.content === 'string') {
        contents = parsed.data.content;
        filePath = typeof parsed.data.file_path === 'string' ? parsed.data.file_path : null;
    }

    return { contents, filePath };
}

export const projectWriteDisplayText: ToolDisplayTextProjector = (tool) => projectToolDiffLines(buildToolFileDiffLines({ oldText: '', newText: readWriteInput(tool.input).contents }), 'tool-write');

export const WriteView = React.memo<ToolViewProps>(({ tool, detailLevel, sessionId, serverId, messageId }) => {
    const find = useToolFindState(messageId);
    const showLineNumbersInToolViews = useSetting('showLineNumbersInToolViews');
    const { contents, filePath } = React.useMemo(() => readWriteInput(tool.input), [tool.input]);
    if (detailLevel === 'title' && !find.active) {
        return (
            <ToolSectionView>
                <Text style={styles.summaryText} numberOfLines={1}>{truncateOneLine(contents, 80)}</Text>
            </ToolSectionView>
        );
    }

    const isFull = detailLevel === 'full';
    const maxLines = isFull ? 400 : 20;
    const truncated = find.active ? contents : truncateLines(contents, maxLines);
    const showLineNumbers = isFull ? true : !!showLineNumbersInToolViews;

    return (
        <>
            <ToolSectionView fullWidth>
                <ToolDiffView 
                    messageId={messageId}
                    findBlockPrefix="tool-write"
                    sessionId={sessionId}
                    serverId={serverId}
                    filePath={filePath}
                    oldText={''} 
                    newText={truncated} 
                    showLineNumbers={showLineNumbers}
                    showPlusMinusSymbols={showLineNumbers}
                />
            </ToolSectionView>
        </>
    );
});

const styles = StyleSheet.create((theme) => ({
    summaryText: {
        fontSize: 13,
        color: theme.colors.text.secondary,
    },
}));
