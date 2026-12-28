import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import { ToolSectionView } from '../../shell/presentation/ToolSectionView';
import { ToolViewProps } from '../core/_registry';
import { ToolDiffView } from '@/components/tools/shell/presentation/ToolDiffView';
import { trimIdent } from '@happier-dev/protocol/strings/trimIdent';
import { useSetting } from '@/sync/domains/state/storage';

import { Text } from '@/components/ui/text/Text';
import type { ToolDisplayTextProjector } from '../core/toolDisplayTextTypes';
import { useToolFindState } from '../core/ToolFindText';
import { buildToolFileDiffLines, projectToolDiffLines, projectToolFileDiffDisplayText } from './toolDiffDisplayText';
import { buildDiffFileEntries, type DiffBlockInput } from '@/components/ui/code/model/diff/diffViewModel';
import { ToolFileDiffListView } from './ToolFileDiffListView';

const TEXT_ARROW = '→';

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

function readDiffRecord(value: unknown): Record<string, unknown> | null {
    const record = asRecord(value);
    if (!record) return null;
    if (record.type === 'diff' || 'oldText' in record || 'old_string' in record || 'newText' in record || 'new_string' in record) {
        return record;
    }
    return null;
}

function readDiffRecords(value: unknown): Record<string, unknown>[] | null {
    if (!Array.isArray(value)) {
        const record = readDiffRecord(value);
        return record ? [record] : null;
    }
    const records = value.map(readDiffRecord).filter(record => record !== null);
    return records.length > 0 ? records : null;
}

function extractResultDiffs(result: unknown): Record<string, unknown>[] | null {
    const record = asRecord(result);
    return readDiffRecords(result)
        ?? readDiffRecords(record?.output)
        ?? readDiffRecords(record?.content)
        ?? readDiffRecords(record?.result)
        ?? readDiffRecords(asRecord(record?._raw)?.output);
}

function readAcpDiffBlocks(records: readonly Record<string, unknown>[] | null): DiffBlockInput[] {
    if (!records || records.length < 2) return [];
    return records.flatMap(({ type, path, oldText, newText }) => (
        type === 'diff' && typeof path === 'string' && typeof newText === 'string'
            ? [{ filePath: path, oldText: typeof oldText === 'string' ? oldText : '', newText }]
            : []
    ));
}

function readString(record: Record<string, unknown> | null, keys: readonly string[]): string | null {
    for (const key of keys) {
        if (typeof record?.[key] === 'string') return record[key];
    }
    return null;
}

function readEditDisplay(input: unknown, result: unknown) {
    const inputRecord = asRecord(input);
    const inputDiffs = readDiffRecords(asRecord(inputRecord?.toolCall)?.content)
        ?? readDiffRecords(inputRecord?.input);
    const acpDiffs = readDiffRecords(asRecord(inputRecord?._acp)?.content);
    const resultDiffs = extractResultDiffs(result);
    const outputBlocks = readAcpDiffBlocks(resultDiffs);
    const blocks = outputBlocks.length > 1 ? outputBlocks : readAcpDiffBlocks(acpDiffs ?? inputDiffs);
    const inputDiff = inputDiffs?.[0] ?? inputRecord;
    const resultDiff = resultDiffs?.[0] ?? acpDiffs?.[0] ?? null;
    return {
        files: blocks.length > 1 ? buildDiffFileEntries(blocks) : null,
        oldString: readString(inputDiff, ['oldText', 'old_string'])
            ?? readString(resultDiff, ['oldText', 'old_string'])
            ?? '',
        newString: readString(inputDiff, ['newText', 'new_string'])
            ?? readString(resultDiff, ['newText', 'new_string'])
            ?? '',
        filePath: readString(inputDiff, ['path', 'file_path', 'filePath', 'filepath'])
            ?? readString(resultDiff, ['path', 'file_path', 'filePath', 'filepath']),
        unifiedDiff: readString(inputDiff, ['diff']),
    };
}

function truncateOneLine(text: string, maxChars: number): string {
    const newlineIndex = text.indexOf('\n');
    const end = newlineIndex === -1
        ? text.length
        : (newlineIndex > 0 && text.charCodeAt(newlineIndex - 1) === 13 ? newlineIndex - 1 : newlineIndex);
    if (end <= maxChars) return newlineIndex === -1 ? text : text.slice(0, end);
    return `${text.slice(0, maxChars - 1)}…`;
}

export const projectEditDisplayText: ToolDisplayTextProjector = (tool) => {
    const { files, oldString, newString, unifiedDiff } = readEditDisplay(tool.input, tool.result);
    if (files) return projectToolFileDiffDisplayText(files, 'tool-edit');
    return projectToolDiffLines(buildToolFileDiffLines({ oldText: oldString, newText: newString, unifiedDiff }), 'tool-edit');
};

export const EditView = React.memo<ToolViewProps>(({ tool, detailLevel, sessionId, serverId, messageId }) => {
    const find = useToolFindState(messageId);
    const showLineNumbersInToolViews = useSetting('showLineNumbersInToolViews');
    
    const { files, oldString, newString, filePath, unifiedDiff } = React.useMemo(
        () => readEditDisplay(tool.input, tool.result),
        [tool.input, tool.result],
    );

    if (files) {
        return <ToolFileDiffListView files={files} detailLevel={detailLevel} sessionId={sessionId} serverId={serverId} messageId={messageId} findBlockPrefix="tool-edit" />;
    }

    if (detailLevel === 'title' && !find.active) {
        const from = truncateOneLine(trimIdent(oldString), 48);
        const to = truncateOneLine(trimIdent(newString), 48);
        return (
            <ToolSectionView>
                <Text style={styles.summaryText} numberOfLines={1}>
                    {unifiedDiff !== null ? filePath : `${from} ${TEXT_ARROW} ${to}`}
                </Text>
            </ToolSectionView>
        );
    }

    const isFull = detailLevel === 'full';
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
                    oldText={oldString}
                    newText={newString}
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
