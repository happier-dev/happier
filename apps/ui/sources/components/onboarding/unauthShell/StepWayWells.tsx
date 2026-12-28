import * as React from 'react';
import { Platform, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { resolveSegmentedTabFit } from '@/components/ui/navigation/segmentedTabFit';
import { t } from '@/text';

import { STEP_ROW_BUTTON_PX, StepRowWayButton, UNAUTH_BACK_TEST_ID } from './stepBack';
import { useUnauthShellLayout } from './useUnauthShellLayout';

/** One way on a step's ways row: a round well, or a row of the row's More menu when the column is too narrow for it. */
export type StepWay = Readonly<{
    /** Distinguishes actions that share an automation selector. */
    id?: string;
    testID: string;
    /** Its name: the well's accessible name and tooltip, and its row's title in More. */
    title: string;
    /** What choosing it does, read after its name. */
    subtitle?: string;
    iconName: IconName;
    disabled?: boolean;
    busy?: boolean;
    /** A way that opens something in place under the row (a pairing link's details) says whether it is open. */
    expanded?: boolean;
    onPress: () => void | Promise<void>;
}>;

/** Back as the row's first way on a computer: the same well as the ways after it. */
export function stepRowBackWay(onPress: () => void, disabled?: boolean): StepWay {
    return {
        testID: UNAUTH_BACK_TEST_ID,
        title: t('common.back'),
        iconName: 'caret-left',
        disabled,
        onPress,
    };
}

/** One way as its round well. */
export function StepWayWell(props: Readonly<{ way: StepWay }>) {
    const { way } = props;
    return (
        <StepRowWayButton testID={way.testID} nativeID={Platform.OS === 'web' ? undefined : way.testID} accessibilityLabel={way.title} accessibilityHint={way.subtitle}
            tooltip={way.title} iconName={way.iconName} disabled={way.disabled} busy={way.busy} expanded={way.expanded}
            onPress={() => way.onPress()} />
    );
}

const MORE_TEST_ID = 'step-ways-more';

function stepWayId(way: StepWay): string {
    return way.id ?? way.testID;
}

/**
 * The ways in on a signed-out step (lab direction A Approve, owner 2026-11-19): one line of 44 px round wells. On a
 * computer the line is centred 20 px apart and may reach past the doors' column evenly (the window above the
 * signed-out compact width always holds it). A phone keeps that line while its column holds it; a longer one spreads
 * across the column, which it measures: it keeps as many wells as fit at least s8 apart (the tab bar's measured fit), and the ways past them fold, from the end of the
 * declared order, into one trailing "…" well that opens the shared menu with each way's glyph and name. Every way stays
 * reachable on the narrowest phone (VISUAL-E round 12: eight wells pushed New account off a 320 px screen).
 */
export function StepWayWells(props: Readonly<{
    ways: readonly StepWay[];
    /** The row's group name for assistive technology. */
    label?: string;
    /** Spread and fit the wells to the column (a phone); omitted, the signed-out shell's composition decides. */
    spread?: boolean;
}>) {
    const { theme } = useUnistyles();
    const compact = useUnauthShellLayout() === 'compact';
    const spread = props.spread ?? compact;
    const [column, setColumn] = React.useState<number | null>(null);
    const [open, setOpen] = React.useState(false);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const width = event.nativeEvent.layout.width;
        setColumn((current) => current === width ? current : width);
    }, []);
    const wells = props.ways.map(() => STEP_ROW_BUTTON_PX);
    const { visibleCount } = resolveSegmentedTabFit({
        // Only a phone's spread row is bound by its column; before it is measured every way stays in place.
        available: spread ? column : null,
        withIcons: wells,
        labelsOnly: wells,
        gap: theme.space.s8,
        more: STEP_ROW_BUTTON_PX,
    });
    const shown = props.ways.slice(0, visibleCount);
    const folded = props.ways.slice(visibleCount);
    const items: DropdownMenuItem[] = folded.map((way) => ({
        id: stepWayId(way),
        testID: `${MORE_TEST_ID}:${way.testID}`,
        title: way.title,
        icon: <Icon name={way.iconName} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
        disabled: way.disabled === true || way.busy === true,
    }));
    const spacedWidth = props.ways.length * STEP_ROW_BUTTON_PX + Math.max(0, props.ways.length - 1) * theme.space.s20;
    const fillsColumn = spread && column !== null && spacedWidth > column;
    const moreLabel = t('settingsAccount.accountServiceMoreWays');
    return (
        <View testID="step-ways-fit" onLayout={onLayout} style={styles.fit}>
            <View role="group" aria-label={props.label} style={[styles.row, fillsColumn ? styles.rowSpread : null]}>
                {shown.map((way) => <StepWayWell key={stepWayId(way)} way={way} />)}
                {folded.length > 0 ? (
                    <DropdownMenu
                        open={open}
                        onOpenChange={setOpen}
                        items={items}
                        selectedId={null}
                        onSelect={(id) => {
                            setOpen(false);
                            void folded.find((way) => stepWayId(way) === id)?.onPress();
                        }}
                        placement="auto-vertical"
                        matchTriggerWidth={false}
                        trigger={({ toggle }) => (
                            <StepRowWayButton testID={MORE_TEST_ID} iconName="dots-three" accessibilityLabel={moreLabel}
                                tooltip={moreLabel} hasPopup="menu" expanded={open} onPress={toggle}
                                disabled={folded.every((way) => way.disabled === true || way.busy === true)} />
                        )}
                    />
                ) : null}
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    // The row's column, measured: the wells' room is the column's width, whatever they need.
    fit: {
        alignSelf: 'stretch',
    },
    row: {
        flexDirection: 'row',
        justifyContent: 'center',
        gap: theme.space.s20,
    },
    // A phone spreads a full row across its column (lab phone Approve), its wells at least the fit's s8 apart.
    rowSpread: {
        justifyContent: 'space-between',
        gap: theme.space.s8,
    },
}));
