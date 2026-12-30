import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';

import { useSessionWorkSources } from '@/components/sessions/work/sessionWorkSources';
import { ITEM_SUBTITLE_TEXT_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { Text } from '@/components/ui/text/Text';

import { describeUsageLimitHelpers } from './usageLimitHelpers';

/** The limit card's one sentence about the helpers, or null in a chat that has none. */
export function useUsageLimitHelpersLine(leadAgentId: string | null): string | null {
    const projection = useSessionWorkSources()?.projection;
    return React.useMemo(() => projection ? describeUsageLimitHelpers(projection, leadAgentId) : null, [leadAgentId, projection]);
}

export function UsageLimitHelpersLine({ line }: Readonly<{ line: string }>) {
    return <Text testID="session-usageLimit-helpers" selectable style={styles.line}>{line}</Text>;
}

const styles = StyleSheet.create(theme => ({
    line: { ...ITEM_SUBTITLE_TEXT_METRICS.compact, color: theme.colors.text.primary, marginVertical: theme.space.s4 },
}));
