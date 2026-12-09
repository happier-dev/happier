import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { glassContentFill } from '@/components/ui/glass/glassSurfacePaint';
import type { ToolViewProps } from '../core/_registry';
import { ToolSectionView } from '../../shell/presentation/ToolSectionView';
import { CodeView } from '@/components/ui/media/CodeView';
import { maybeParseJson } from '@happier-dev/protocol/activity/parseJson';
import { extractStdStreams } from "@happier-dev/session-core/tools";
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { toolTextBlock, type ToolDisplayTextProjector } from '../core/toolDisplayTextTypes';
import { ToolFindText, useToolFindState } from '../core/ToolFindText';


type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as UnknownRecord;
}

function truncate(text: string, maxChars: number): string {
    if (text.length <= maxChars) return text;
    return text.slice(0, Math.max(0, maxChars - 1)) + '…';
}

function stringifyShort(value: unknown): string {
    if (value == null) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    try {
        return JSON.stringify(value);
    } catch {
        return String(value);
    }
}

function formatSubtitleFromParsed(parsedInput: unknown): string {
    const inputObj = asRecord(parsedInput);
    if (!inputObj) return '';
    const parts: string[] = [];
    for (const k in inputObj) {
        if (!Object.prototype.hasOwnProperty.call(inputObj, k) || k.startsWith('_')) continue;
        parts.push(`${k}=${truncate(stringifyShort(inputObj[k]), 60)}`);
        if (parts.length === 3) break;
    }
    if (parts.length === 0) return '';
    return truncate(parts.join(' '), 140);
}

function getResultTextFromParsed(parsed: unknown): string | null {
    const obj = asRecord(parsed);
    if (!obj) return typeof parsed === 'string' ? parsed : null;
    const streams = extractStdStreams(parsed);
    const streamOutput = [streams?.stdout, streams?.stderr].find((value) =>
        typeof value === 'string' && value.trim().length > 0
    );
    if (streamOutput) return streamOutput;
    const candidates = [obj.text, obj.message, obj.result, obj.output];
    for (const c of candidates) {
        if (typeof c === 'string' && c.trim()) return c;
    }
    return null;
}

function getUnknownToolFullDisplay(tool: ToolViewProps['tool']) {
    const parsedInput = maybeParseJson(tool.input);
    const hasCompletedResult = tool.state === 'completed' && tool.result != null;
    const parsedResult = hasCompletedResult ? maybeParseJson(tool.result) : null;
    const resultText = hasCompletedResult ? getResultTextFromParsed(parsedResult) : null;
    return {
        subtitle: formatSubtitleFromParsed(parsedInput),
        input: JSON.stringify(parsedInput, null, 2) ?? '',
        output: hasCompletedResult ? (resultText ?? JSON.stringify(parsedResult, null, 2) ?? '') : '',
        resultText,
    };
}

export const projectUnknownDisplayText: ToolDisplayTextProjector = (tool) => {
    const display = getUnknownToolFullDisplay(tool);
    return [
        ...toolTextBlock('tool-body-title', tool.name),
        ...toolTextBlock('tool-body-subtitle', display.subtitle),
        ...toolTextBlock('tool-input-label', t('toolView.input')),
        ...toolTextBlock('tool-input', display.input),
        ...toolTextBlock('tool-output-label', tool.state === 'completed' && tool.result != null ? t('toolView.output') : null),
        ...toolTextBlock('tool-output', tool.state === 'completed' && tool.result != null ? display.output : null),
    ];
};

export const UnknownToolView = React.memo<ToolViewProps>(({ tool, detailLevel, messageId }) => {
    const find = useToolFindState(messageId);
    if (detailLevel === 'title') return null;

    if (detailLevel === 'summary' && !find.active) {
        const subtitle = formatSubtitleFromParsed(maybeParseJson(tool.input));
        const resultText = tool.state === 'completed' && tool.result != null
            ? getResultTextFromParsed(maybeParseJson(tool.result))
            : null;
        return (
            <ToolSectionView>
                <View style={styles.container}>
                    {subtitle ? (
                        <Text style={styles.subtitle} numberOfLines={2}>
                            {subtitle}
                        </Text>
                    ) : null}
                    {resultText ? <CodeView code={truncate(resultText, 800)} /> : null}
                </View>
            </ToolSectionView>
        );
    }

    const { subtitle, input, output: resultCode } = getUnknownToolFullDisplay(tool);

    return (
        <ToolSectionView fullWidth>
            <View style={styles.container}>
                <ToolFindText style={styles.title} numberOfLines={2} text={tool.name} blockId="tool-body-title" messageId={messageId} />
                {subtitle ? (
                    <ToolFindText style={styles.subtitle} numberOfLines={3} text={subtitle} blockId="tool-body-subtitle" messageId={messageId} />
                ) : null}
                <View style={styles.section}>
                    <ToolFindText style={styles.sectionTitle} text={t('toolView.input')} blockId="tool-input-label" messageId={messageId} />
                    <CodeView code={input} findRanges={find.ranges('tool-input')} />
                </View>
                {tool.state === 'completed' && tool.result != null ? (
                    <View style={styles.section}>
                        <ToolFindText style={styles.sectionTitle} text={t('toolView.output')} blockId="tool-output-label" messageId={messageId} />
                        <CodeView code={resultCode} findRanges={find.ranges('tool-output')} />
                    </View>
                ) : null}
            </View>
        </ToolSectionView>
    );
});

const styles = StyleSheet.create((theme) => ({
    container: {
        padding: theme.space.s12,
        borderRadius: 8,
        backgroundColor: glassContentFill(theme.colors.surface.inset, theme.colors, { nested: true }),
        gap: theme.space.s10,
    },
    title: {
        fontSize: 12,
        color: theme.colors.text.secondary,
        fontFamily: 'Menlo',
    },
    subtitle: {
        fontSize: 12,
        color: theme.colors.text.secondary,
        fontFamily: 'Menlo',
    },
    section: {
        gap: theme.space.s6,
    },
    sectionTitle: {
        fontSize: 12,
        color: theme.colors.text.secondary,
        fontFamily: 'Menlo',
    },
}));
