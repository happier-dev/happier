import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { ThinkingPulseLabel } from '@/components/sessions/transcript/motion/ThinkingPulseLabel';
import { Typography } from '@/constants/Typography';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { TranscriptFoldHeader } from '@/components/sessions/transcript/fold/TranscriptFoldHeader';

export const ThinkingTimelineRow = React.memo(function ThinkingTimelineRow(props: {
    id: string;
    createdAt: number;
    label: string;
    summary: string;
    expandedByDefault: boolean;
    pulseEnabled: boolean;
    chrome?: 'plain' | 'card';
    icon?: IconName;
    headerTestID?: string;
    expanded?: boolean;
    onExpandedChange?: (next: boolean) => void;
    children?: React.ReactNode;
}) {
    const { theme } = useUnistyles();
    const [uncontrolledExpanded, setUncontrolledExpanded] = React.useState<boolean>(props.expandedByDefault);

    const expanded = props.expanded ?? uncontrolledExpanded;
    const setExpanded = props.onExpandedChange ?? setUncontrolledExpanded;
    const chrome: 'plain' | 'card' = props.chrome === 'plain' ? 'plain' : 'card';
    const summaryWithEllipsis = React.useMemo(() => {
        const summary = (props.summary ?? '').trim();
        if (!summary) return '';
        if (summary.endsWith('…') || summary.endsWith('...')) return summary;
        return `${summary}…`;
    }, [props.summary]);

    return (
        <View style={[styles.container, chrome === 'plain' ? styles.containerPlain : styles.containerCard]}>
            <TranscriptFoldHeader
                testID={props.headerTestID ?? 'transcript-thinking-header'}
                expanded={expanded}
                onToggle={() => setExpanded(!expanded)}
                pressFeedback="dim"
                leading={<Icon name={props.icon ?? 'sparkle'} size={16} color={theme.colors.text.secondary} />}
                title={(
                    <>
                        <ThinkingPulseLabel
                            label={props.label}
                            enabled={props.pulseEnabled}
                            style={styles.labelText}
                        />
                        {!expanded && summaryWithEllipsis ? (
                            <Text
                                testID="transcript-thinking-summary-inline"
                                style={styles.summaryInline}
                                numberOfLines={1}
                            >
                                {summaryWithEllipsis}
                            </Text>
                        ) : null}
                    </>
                )}
            />

            {expanded ? (
                <View style={styles.body}>
                    {props.children}
                </View>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    container: {
        // Common layout for both chrome modes.
        marginTop: 0,
        width: '100%',
        alignSelf: 'stretch',
    },
    containerCard: {
        borderRadius: 12,
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s8,
        backgroundColor: theme.colors.input.background,
    },
    containerPlain: {
        paddingVertical: 0,
        paddingHorizontal: 0,
    },
    labelText: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.primary,
    },
    summaryInline: {
        flex: 1,
        minWidth: 0,
        marginLeft: theme.space.s8,
        color: theme.colors.text.secondary,
        fontSize: 13,
        fontStyle: 'italic',
        opacity: 0.95,
    },
    body: {
        marginTop: theme.space.s8,
    },
}));

export default ThinkingTimelineRow;
