import * as React from 'react';
import {
    HAPPIER_STATE_LINE_METRICS,
    HappierTechnicalDetailsDisclosure,
    happierPageTextMetrics,
    type HappierTechnicalDetailsContentProps,
    type HappierTechnicalDetailsLine,
    type HappierTechnicalDetailsTextRender,
} from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { HappierDisclosureToggle } from '@happier-dev/plugin-ui/presentation';
import { View } from 'react-native';

import { CountedDisclosureItem } from '@/components/ui/lists/CountedDisclosureItem';
import { useCoreDisclosureToggleBinding } from '@/components/ui/lists/DisclosureCaret';
import { useItemGroupRowPosition } from '@/components/ui/lists/ItemGroupRowPosition';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

export type TechnicalDetailsLine = HappierTechnicalDetailsLine;

function TechnicalDetailsBody(props: Readonly<{ children: React.ReactNode }>) {
    return <SectionContentRow>{props.children}</SectionContentRow>;
}

/** The state line an inline toggle belongs to: the toggle ends that line, its contents open under both. */
const InlineDetailsLineContext = React.createContext<React.ReactNode>(null);

/** Inside a card, row, dock or banner: the small "Details ›" toggle, its contents opening under it. */
export function InlineDetailsDisclosure(props: Readonly<{ title: string; testID?: string; children: React.ReactNode }>) {
    const disclosure = useCoreDisclosureToggleBinding();
    const [open, setOpen] = React.useState(false);
    const line = React.useContext(InlineDetailsLineContext);
    const toggle = (
        <HappierDisclosureToggle
            testID={props.testID}
            label={props.title}
            open={open}
            onPress={() => setOpen((value) => !value)}
            caret={disclosure.renderCaret(open)}
            renderLabel={disclosure.renderLabel}
            focusColor={disclosure.focusColor}
        />
    );
    return line ? (
        <View style={styles.lineGroup}>
            <View style={styles.lineRow}>
                <View style={styles.line}>{line}</View>
                <View>{toggle}</View>
            </View>
            {open ? props.children : null}
        </View>
    ) : (
        <View>
            {toggle}
            {open ? props.children : null}
        </View>
    );
}

function InlineTechnicalDetailsBody(props: Readonly<{ children: React.ReactNode }>) {
    return <View style={styles.inlineBody}>{props.children}</View>;
}

// Core's text adapter, so the `uiFontScale` local setting applies to the reference lines.
const renderTechnicalDetailsText: HappierTechnicalDetailsTextRender = (input) => input.role === 'value' ? (
    <Text selectable style={styles.value}>{input.text}</Text>
) : (
    <Text style={styles.label}>{input.text}</Text>
);

/**
 * Happier core's binding of the shared disclosure (approvals, Run steps, failure rows and cards): its
 * density-scaled spacing and typography, and its density from where it sits, never from the caller. As a
 * direct row of a section (`ItemGroupRowPosition`) it is the full counted-disclosure row; inside a card,
 * row, dock or banner it is the small inline toggle (UI refinements ruling 2026-11-24). A card inside a
 * section opts out with `ItemGroupRowPositionBoundary`. The caller's title says what it reveals:
 * "Details" for facts a person may want, "Technical details" for codes, ids and diagnostics.
 * The composition is `HappierTechnicalDetailsDisclosure` in `@happier-dev/plugin-ui`.
 */
export function TechnicalDetailsDisclosure({ line = null, ...props }: HappierTechnicalDetailsContentProps & Readonly<{
    /** The state line (`SurfaceStateCard size="line"`) these details belong to; the inline toggle ends it. */
    line?: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    const space = React.useMemo(() => ({ s4: theme.space.s4 }), [theme.space.s4]);
    const sectionRow = useItemGroupRowPosition() !== null;
    const details = (
        <HappierTechnicalDetailsDisclosure
            {...props}
            Disclosure={sectionRow ? CountedDisclosureItem : InlineDetailsDisclosure}
            Body={sectionRow ? TechnicalDetailsBody : InlineTechnicalDetailsBody}
            renderText={renderTechnicalDetailsText}
            space={space}
        />
    );
    // A section's own row stands under the line.
    return sectionRow ? <>{line}{details}</>
        : <InlineDetailsLineContext.Provider value={line}>{details}</InlineDetailsLineContext.Provider>;
}

const LINE_TEXT_EDGE_PX = HAPPIER_STATE_LINE_METRICS.glyphPx + HAPPIER_STATE_LINE_METRICS.gapPx;

const styles = StyleSheet.create((theme) => ({
    /** A toggle that no longer fits beside its sentence, and the opened details, stand on the sentence's text edge. */
    lineGroup: {
        paddingLeft: LINE_TEXT_EDGE_PX,
    },
    lineRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: theme.space.s10,
        rowGap: theme.space.s4,
    },
    line: {
        marginLeft: -LINE_TEXT_EDGE_PX,
        flexShrink: 1,
        minWidth: 0,
    },
    inlineBody: {
        paddingTop: theme.space.s4,
    },
    label: {
        ...happierPageTextMetrics('rowDescription'),
        color: theme.colors.text.tertiary,
    },
    value: {
        ...happierPageTextMetrics('rowDescription'),
        ...Typography.mono(),
        minWidth: 0,
        color: theme.colors.text.secondary,
    },
}));
