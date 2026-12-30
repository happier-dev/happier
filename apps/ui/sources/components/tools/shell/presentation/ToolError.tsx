import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import * as React from 'react';
import { resolveToolErrorDisplay } from './resolveToolInlineErrorDisplay';
import { Text } from '@/components/ui/text/Text';
import { Icon } from '@/components/ui/icons/Icon';
import { FindHighlightedText } from '@/components/ui/text/FindHighlightedText';
import { useTranscriptFindRow } from '@/components/sessions/transcript/find/TranscriptFindContext';
import { useTranscriptRowLayoutMutation } from '@/components/sessions/transcript/measurement/TranscriptRowLayoutMutationContext';


export function ToolError(props: { message: string; messageId?: string; blockId?: string; unclamped?: boolean }) {
    const { theme } = useUnistyles();
    const { isToolUseError, text: displayMessage } = resolveToolErrorDisplay(props.message);
    const find = useTranscriptFindRow(props.messageId);
    const ranges = props.blockId === undefined ? undefined : find?.ranges(props.blockId);
    const reveal = find?.reveal;
    const revealId = reveal && reveal.blockId === props.blockId ? reveal.requestId : undefined;
    const [expanded, setExpanded] = React.useState(false);
    const mutateLayout = useTranscriptRowLayoutMutation();
    React.useEffect(() => {
        if (revealId === undefined) return;
        mutateLayout({ reason: 'expand', sourceId: `tool-error:${props.messageId}:${props.blockId}` });
        setExpanded(true);
    }, [mutateLayout, props.blockId, props.messageId, revealId]);
    
    return (
        <View testID="tool-error-body" style={[styles.errorContainer, isToolUseError && styles.toolUseErrorContainer, (expanded || props.unclamped) ? styles.unclamped : styles.clamped]}>
            {isToolUseError && (
                <Icon name="warning" size={16} color={theme.colors.state.warning.foreground} />
            )}
            <Text style={[styles.errorText, isToolUseError && styles.toolUseErrorText]}>
                {ranges?.length ? <FindHighlightedText text={displayMessage} ranges={ranges} /> : displayMessage}
            </Text>
        </View>
    )
}

const styles = StyleSheet.create((theme) => ({
    errorContainer: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s8,
        backgroundColor: theme.colors.state.danger.background,
        borderRadius: 6,
        padding: theme.space.s12,
        borderWidth: 1,
        borderColor: theme.colors.state.danger.border,
        marginBottom: theme.space.s12,
    },
    clamped: {
        maxHeight: 115,
        overflow: 'hidden',
    },
    unclamped: {
        overflow: 'visible',
    },
    toolUseErrorContainer: {
        backgroundColor: theme.colors.state.danger.background,
        borderColor: theme.colors.state.danger.border,
    },
    errorText: {
        fontSize: 13,
        color: theme.colors.state.danger.textForeground,
        flex: 1,
    },
    toolUseErrorText: {
        color: theme.colors.state.danger.textForeground,
    },
}));
