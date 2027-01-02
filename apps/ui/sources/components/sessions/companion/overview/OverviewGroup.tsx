import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS, HAPPIER_WORK_PANE_METRICS, HappierPageSectionContext } from '@happier-dev/plugin-ui/presentation';

import { ResultSheet } from '@/components/results/ReturnedResults';
import { WorkSection } from '@/components/sessions/work/WorkSection';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';

type OverviewGroupWay = Readonly<{ testID: string; label: string; onPress: () => void }>;

/**
 * One group of an Overview, a Session's or a Project's (lab agents-at-work, story 6): its heading with the way to
 * everything it leaves out, and under it one card per thing, on the heading's own edge.
 */
export function OverviewGroup(props: React.PropsWithChildren<Readonly<{
    testID: string;
    title: string;
    /** Beside the title, for a group whose cards don't show how many there are. */
    count?: string;
    all?: OverviewGroupWay;
    /** The way to earlier answers, on the first group of an Overview. */
    history?: OverviewGroupWay;
}>>) {
    const { testID, title } = props;
    const ways = [props.all, props.history].filter(way => way !== undefined);
    return (
        <WorkSection testID={testID} title={title} count={props.count ?? 0} countMode={props.count === undefined ? 'none' : 'quiet'}
            action={ways.length > 0 ? <View style={styles.ways}>{ways.map(way => (
                <TextLinkButton key={way.testID} testID={way.testID} label={way.label} size="body" onPress={way.onPress} />
            ))}</View> : undefined}>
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
    ways: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16 },
    cards: { gap: theme.space.s8, paddingVertical: theme.space.s4, paddingHorizontal: HAPPIER_WORK_PANE_METRICS.rowInsetPx },
}));
