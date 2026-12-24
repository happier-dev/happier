import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { SectionLeadingColumnProvider } from '@/components/ui/lists/sectionLeadingColumn';
import { usePopoverScrollSourceRef } from '@/components/ui/popover';
import { revealInScrollSource } from '@/components/ui/popover/revealInScrollSource';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

/**
 * The console's one inline "what this change does" card, placed in the page flow right under the
 * row that causes it: a warning mark, the outcome as the title, one line per consequence, and,
 * when the change waits for the owner, its decision underneath (lab `hcFeatures-D` dependents,
 * lab `hcPolicies-W` widening). Nothing on it writes; its actions are the caller's.
 *
 * Its warning mark is its own leading column: the card appearing never moves the titles of the
 * rows around it (the section's shared column is only for rows that are always there).
 */
export const HomeConsequenceNotice = React.memo(function HomeConsequenceNotice(props: Readonly<{
    testID: string;
    title: string;
    lines: readonly string[];
    /** The decision the change is waiting for (Cancel and the named primary), under the text. */
    actions?: React.ReactNode;
    showDivider?: boolean;
    /** The card answers a press made elsewhere on the page (Save, at its end): bring it into view when it appears. */
    revealOnAppear?: boolean;
}>) {
    const { theme } = useUnistyles();
    const hostRef = React.useRef<View>(null);
    const scrollSource = usePopoverScrollSourceRef();
    const reducedMotion = useReducedMotionPreference();
    const revealOnAppear = props.revealOnAppear === true;
    React.useEffect(() => {
        if (revealOnAppear) revealInScrollSource(hostRef.current, scrollSource, { reducedMotion });
    }, [reducedMotion, revealOnAppear, scrollSource]);
    const card = (
        <SectionLeadingColumnProvider>
            <Item
                testID={props.testID}
                title={props.title}
                titleLines={0}
                subtitle={props.lines.join('\n')}
                subtitleLines={0}
                subtitleAccessory={props.actions}
                icon={<Icon name="warning" size={ICON_SIZE.md} color={theme.colors.state.warning.foreground} />}
                accessibilityLiveRegion="polite"
                mode="info"
                showChevron={false}
                showDivider={props.showDivider}
            />
        </SectionLeadingColumnProvider>
    );
    return revealOnAppear
        ? <View ref={hostRef} testID={`${props.testID}.host`} collapsable={false}>{card}</View>
        : card;
});
