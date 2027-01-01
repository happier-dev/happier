import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import {
    isSidechainHydrationPendingStatus,
    type SidechainHydrationStatus,
} from '@/hooks/session/useEnsureSidechainsLoaded';

/**
 * Decides whether a sidechain tool surface should render an inline hydration status.
 *
 * A status is shown only for an empty transcript with a resolved sidechain id: while hydration is
 * pending (loading/in_flight/retrying), after it terminally failed (not_ready/error), and once a
 * finished tool's sidechain loaded empty. That last page cannot say whether the messages expired
 * or were never saved, so the line says both. A running tool's empty sidechain is just starting;
 * `idle` (not requested) shows nothing. A Script may have made no calls, so its empty page shows nothing either.
 */
export function shouldShowSidechainHydrationInlineStatus(params: Readonly<{
    messageCount: number;
    sidechainId: string | null;
    status: SidechainHydrationStatus;
    toolFinished: boolean;
    normalizedToolName?: string;
}>): boolean {
    if (!params.sidechainId) return false;
    if (params.messageCount > 0) return false;
    if (params.status === 'loaded') return params.toolFinished && params.normalizedToolName !== 'Script';
    return params.status !== 'idle';
}

/**
 * Shared inline status for sidechain (subagent transcript) tool surfaces. Shows a loader while
 * hydration is pending and a terminal "unavailable" affordance on error/not_ready instead of failing
 * silent. Reuses the app design system (themed `Text`, `ActivitySpinner`, theme tokens) — no
 * hardcoded colors.
 */
export function SidechainHydrationInlineStatus(props: Readonly<{
    status: SidechainHydrationStatus;
    testID: string;
}>): React.ReactElement | null {
    const { theme } = useUnistyles();
    const isPending = isSidechainHydrationPendingStatus(props.status);
    return (
        <View testID={props.testID} style={styles.container}>
            {isPending ? <ActivitySpinner size="small" color={theme.colors.text.secondary} /> : null}
            <Text style={styles.text}>
                {isPending
                    ? t('common.loading')
                    : props.status === 'loaded'
                        ? t('session.subagents.details.empty')
                        : t('common.unavailable')}
            </Text>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    container: {
        minHeight: 28,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        paddingVertical: theme.space.s4,
    },
    text: {
        color: theme.colors.text.secondary,
    },
}));
