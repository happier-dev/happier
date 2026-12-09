import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import { ToolSectionView } from '../../shell/presentation/ToolSectionView';
import { ToolViewProps } from '../core/_registry';
import { ToolDiffView } from '@/components/tools/shell/presentation/ToolDiffView';
import { trimIdent } from '@/utils/strings/trimIdent';
import { useSetting } from '@/sync/domains/state/storage';

import { Text } from '@/components/ui/text/Text';
import type { ToolDisplayTextProjector } from '../core/toolDisplayTextTypes';
import { useToolFindState } from '../core/ToolFindText';
import { buildToolFileDiffLines, projectToolDiffLines } from './toolDiffDisplayText';

const TEXT_ARROW = '→';

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

function extractDiffItem(value: unknown): Record<string, unknown> | null {
    const record = asRecord(Array.isArray(value) ? value[0] : value);
    if (!record) return null;
    if (record.type === 'diff' || 'oldText' in record || 'old_string' in record || 'newText' in record || 'new_string' in record) {
        return record;
    }
    return null;
}

function extractResultDiff(result: unknown): Record<string, unknown> | null {
    if (Array.isArray(result)) return extractDiffItem(result);
    const record = asRecord(result);
    if (!record) return null;
    return extractDiffItem(record)
        ?? extractDiffItem(record.output)
        ?? extractDiffItem(record.content)
        ?? extractDiffItem(record.result)
        ?? extractDiffItem(asRecord(record._raw)?.output);
}

function readString(record: Record<string, unknown> | null, keys: readonly string[]): string | null {
    for (const key of keys) {
        if (typeof record?.[key] === 'string') return record[key];
    }
    return null;
}

function extractEditStrings(input: unknown, result: unknown): { old: string; next: string; filePath: string | null; unifiedDiff: string | null } {
    const inputRecord = asRecord(input);
    const toolCallRecord = asRecord(inputRecord?.toolCall);
    const inputDiff = extractDiffItem(toolCallRecord?.content)
        ?? extractDiffItem(inputRecord?.input)
        ?? inputRecord;
    const resultDiff = extractResultDiff(result);
    return {
        old: readString(inputDiff, ['oldText', 'old_string'])
            ?? readString(resultDiff, ['oldText', 'old_string'])
            ?? '',
        next: readString(inputDiff, ['newText', 'new_string'])
            ?? readString(resultDiff, ['newText', 'new_string'])
            ?? '',
        filePath: readString(inputDiff, ['path', 'file_path', 'filePath', 'filepath'])
            ?? readString(resultDiff, ['path', 'file_path', 'filePath', 'filepath']),
        unifiedDiff: readString(inputDiff, ['diff']),
    };
}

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

function readEditDisplay(input: unknown, result: unknown) {
    const extracted = extractEditStrings(input, result);
    return { oldString: trimIdent(extracted.old || ''), newString: trimIdent(extracted.next || ''),
        filePath: extracted.filePath, unifiedDiff: extracted.unifiedDiff };
}

export const projectEditDisplayText: ToolDisplayTextProjector = (tool) => {
    const { oldString, newString, unifiedDiff } = readEditDisplay(tool.input, tool.result);
    return projectToolDiffLines(buildToolFileDiffLines({ oldText: oldString, newText: newString, unifiedDiff }), 'tool-edit');
};

export const EditView = React.memo<ToolViewProps>(({ tool, detailLevel, sessionId, serverId, messageId }) => {
    const find = useToolFindState(messageId);
    const showLineNumbersInToolViews = useSetting('showLineNumbersInToolViews');
    
    const { oldString, newString, filePath, unifiedDiff } = React.useMemo(
        () => readEditDisplay(tool.input, tool.result),
        [tool.input, tool.result],
    );

    if (detailLevel === 'title' && !find.active) {
        const from = truncateOneLine(oldString, 48);
        const to = truncateOneLine(newString, 48);
        return (
            <ToolSectionView>
                <Text style={styles.summaryText} numberOfLines={1}>
                    {unifiedDiff !== null ? filePath : `${from} ${TEXT_ARROW} ${to}`}
                </Text>
            </ToolSectionView>
        );
    }

    const isFull = detailLevel === 'full';
    const maxLines = isFull ? 400 : 20;
    const truncatedOld = find.active ? oldString : truncateLines(oldString, maxLines);
    const truncatedNew = find.active ? newString : truncateLines(newString, maxLines);
    const showLineNumbers = isFull ? true : !!showLineNumbersInToolViews;

    return (
        <>
            <ToolSectionView fullWidth>
                <ToolDiffView 
                    messageId={messageId}
                    findBlockPrefix="tool-edit"
                    sessionId={sessionId}
                    serverId={serverId}
                    filePath={filePath}
                    unifiedDiff={unifiedDiff}
                    oldText={truncatedOld} 
                    newText={truncatedNew} 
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
