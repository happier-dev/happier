import { HappierFormActions } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

import { BareSectionContent } from './BareSectionContent';
import { ItemGroup } from './ItemGroup';
import { useListPresentation } from './listPresentation';
import { useIsInsideItemSection } from './sectionLeadingColumn';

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
    footnote?: string | null;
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
                <Text style={[styles.footnote, props.footnoteTone === 'danger' ? styles.footnoteDanger : null]}>
                    {props.footnote}
                </Text>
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

const styles = StyleSheet.create((theme) => ({
    footnote: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    footnoteDanger: {
        color: theme.colors.state.danger.textForeground,
    },
}));
