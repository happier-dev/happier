import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { SessionSurfaceItemV1 } from '@happier-dev/protocol/sessions/board';

import { useCompactRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

/** Under a page shown by itself: what the page says it is, or that it is always the newest, and when it last changed. */
export function LivePageFacts(props: Readonly<{ source: SessionSurfaceItemV1['source']; changedAt: number; testID: string }>) {
    const { theme } = useUnistyles();
    const sentence = usePageSentence(props.source);
    const age = useCompactRelativeTime(props.changedAt);
    // Nothing stands in for a sentence that is still being read, so the line doesn't change its words.
    const words = sentence === undefined ? null : sentence ?? t('sessionWork.allResults.alwaysNewest');
    return <View testID={props.testID} style={styles.line} accessible accessibilityLabel={words === null ? age : `${words} \u00b7 ${age}`}>
        <Icon name="arrow-clockwise" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
        <Text variant="body" emphasis="medium" style={styles.sentence} numberOfLines={1}>{words ?? '\u00a0'}</Text>
        {words === null ? null : <Text variant="body" style={styles.age}>{` \u00b7 ${age}`}</Text>}
    </View>;
}

/** The page's own sentence; null when it has none, undefined while it is read. */
function usePageSentence(source: SessionSurfaceItemV1['source']): string | null | undefined {
    const page = source.kind === 'hostedHtml' ? source.source : null;
    const [read, setRead] = React.useState<{ page: typeof page; sentence: string | null } | null>(null);
    React.useEffect(() => {
        if (!page) return;
        let current = true;
        const show = (sentence: string | null) => { if (current) setRead({ page, sentence }); };
        // The page's document reader is loaded with the first page, not with the App.
        void import('@happier-dev/protocol/artifacts/artifactHtmlDocumentV1')
            .then(module => show(module.readArtifactHtmlDescriptionV1(page))).catch(() => show(null));
        return () => { current = false; };
    }, [page]);
    return page === null ? null : read?.page === page ? read.sentence : undefined;
}

const styles = StyleSheet.create((theme) => ({
    line: { flexDirection: 'row', alignItems: 'center', minWidth: 0, flexShrink: 1 },
    sentence: { flexShrink: 1, minWidth: 0, marginLeft: theme.space.s8, color: theme.colors.text.primary },
    age: { color: theme.colors.text.secondary },
}));
