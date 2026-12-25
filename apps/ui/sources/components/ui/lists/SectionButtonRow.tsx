import { HappierFormActions } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

import { BareSectionContent } from './BareSectionContent';
import { ItemGroup } from './ItemGroup';
import { useListPresentation } from './listPresentation';
import { useIsInsideItemSection } from './sectionLeadingColumn';
import { SectionRowBleedContext } from './bareRowBleed';
import { PAGE_LIST_METRICS } from './pageListMetrics';

/**
 * Core's adapter over the shared action cluster (`HappierFormActions`, public as `Form.Actions`): a
 * sheetless row of buttons at the end of a page section — a form's Save and Cancel, or the quiet
 * leave-and-destroy actions that close a page. It always stands on the section column: inside a section it takes
 * that section's edge, and on a page outside any section it is its own bare section (`ItemGroup surface="none"`),
 * so a caller can never leave it on the page container's edge or flush under the block above. A page's own
 * actions (Export, Add) belong in the page header's action slot, not in a row under the title. The layout, the far-edge `trailing` slot and the footnote's announcement are the
 * shared owner's; this adapter only draws the footnote in core typography. Submission state stays with
 * the buttons and their caller.
 */
export function SectionButtonRow(props: Readonly<{
    children: React.ReactNode;
    trailing?: React.ReactNode;
    /** One line under the buttons: the consequence of the destructive action, or a form's error. */
    footnote?: React.ReactNode;
    footnoteTone?: 'secondary' | 'danger';
    footnoteTestID?: string;
    testID?: string;
}>) {
    const presentation = useListPresentation();
    const insideSection = useIsInsideItemSection();
    const standsAlone = presentation === 'page' && !insideSection;
    const row = (
        <BareSectionContent>
        <HappierFormActions
            testID={props.testID}
            trailing={props.trailing}
            footnote={props.footnote ? (
                <SectionFootnote tone={props.footnoteTone}>{props.footnote}</SectionFootnote>
            ) : null}
            footnoteTone={props.footnoteTone}
            footnoteTestID={props.footnoteTestID}
        >
            {props.children}
        </HappierFormActions>
        </BareSectionContent>
    );
    return standsAlone ? <ItemGroup surface="none">{row}</ItemGroup> : row;
}

/** The footnote's text stands where the section's titles and its rows' text do, not on the buttons' edge. */
function SectionFootnote(props: Readonly<{ children: React.ReactNode; tone?: 'secondary' | 'danger' }>) {
    const page = useListPresentation() === 'page';
    const rowBleedPx = React.useContext(SectionRowBleedContext);
    const textInsetPx = page && rowBleedPx > 0 ? Math.max(0, PAGE_LIST_METRICS.rowPaddingHorizontalPx - rowBleedPx) : 0;
    return (
        <Text style={[styles.footnote, textInsetPx > 0 ? { paddingHorizontal: textInsetPx } : null, props.tone === 'danger' ? styles.footnoteDanger : null]}>
            {props.children}
        </Text>
    );
}

const styles = StyleSheet.create((theme) => ({
    footnote: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    footnoteDanger: {
        color: theme.colors.state.danger.textForeground,
    },
}));
