import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS, HAPPIER_WORK_PANE_METRICS, HappierPageSectionContext } from '@happier-dev/plugin-ui/presentation';

import { ResultSheet } from '@/components/results/ReturnedResults';
import { WorkSection } from '@/components/sessions/work/WorkSection';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';

/**
 * One group of an Overview, a Session's or a Project's (lab agents-at-work, story 6): its heading with the way to
 * everything it leaves out, and under it one card per thing, on the heading's own edge.
 */
export function OverviewGroup(props: React.PropsWithChildren<Readonly<{
    testID: string;
    title: string;
    all?: Readonly<{ testID: string; label: string; onPress: () => void }>;
}>>) {
    const { testID, title, all } = props;
    return (
        <WorkSection testID={testID} title={title} count={0} countMode="none"
            action={all ? <TextLinkButton testID={all.testID} label={all.label} size="body" onPress={all.onPress} /> : undefined}>
            <View style={styles.cards}>{props.children}</View>
        </WorkSection>
    );
}

/** One thing of a group that isn't a question or a result: a row at a page's size on a card of its own. */
export function OverviewRowCard(props: React.PropsWithChildren) {
    const { theme } = useUnistyles();
    const rowDividerColor = theme.colors.border.default;
    const section = React.useMemo(() => ({ rowDividerColor, rowInsetPx: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx, framed: true }), [rowDividerColor]);
    return <ResultSheet><HappierPageSectionContext.Provider value={section}>{props.children}</HappierPageSectionContext.Provider></ResultSheet>;
}

const styles = StyleSheet.create(theme => ({
    cards: { gap: theme.space.s8, paddingVertical: theme.space.s4, paddingHorizontal: HAPPIER_WORK_PANE_METRICS.rowInsetPx },
}));
