import { useState, type ReactNode } from 'react';
import { View, type ViewStyle } from 'react-native';

import { HappierSegmentedChoice, type HappierSegmentedChoiceColors } from '../form/SegmentedChoice.js';
import { resolveHappierColumnCountForWidth } from '../layout/columnLayout.js';
import { HappierColumn, HappierColumns } from '../layout/Columns.js';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import type { HappierStyleProp } from '../portableTypes.js';

const layout = { gap: HAPPIER_PAGE_METRICS.sectionHeaderGapPx } satisfies ViewStyle;
const hidden = { display: 'none' } satisfies ViewStyle;
type SidePicker = Readonly<{ label: string; sides: readonly [string, string]; colors: HappierSegmentedChoiceColors }>;
type ComparisonSide = ReactNode | ((showHeading: boolean) => ReactNode);

function renderSide(side: ComparisonSide, showHeading: boolean) {
    return typeof side === 'function' ? side(showHeading) : side;
}

/** Review a draft against a pinned version, with the body supplied by its kind's viewer. */
export function HappierDraftComparison(props: Readonly<{
    children?: ReactNode;
    /** A side can suppress its heading when the picker already labels it. */
    sides?: readonly [ComparisonSide, ComparisonSide];
    /** When space fits only one pane, offer these labels for choosing it. Start on the incoming version. */
    sidePicker?: SidePicker;
    actions?: ReactNode;
    style?: HappierStyleProp;
    testID?: string;
}>) {
    return <View style={[layout, props.style]} testID={props.testID}>
        {props.children}
        {props.sides ? props.sidePicker
            ? <SwitchableComparisonSides sides={props.sides} picker={props.sidePicker} />
            : <HappierColumns columns={2} paddingHorizontal={0}>
                <HappierColumn>{renderSide(props.sides[0], true)}</HappierColumn>
                <HappierColumn>{renderSide(props.sides[1], true)}</HappierColumn>
            </HappierColumns> : null}
        {props.actions}
    </View>;
}

function SwitchableComparisonSides(props: Readonly<{
    sides: readonly [ComparisonSide, ComparisonSide];
    picker: SidePicker;
}>) {
    const [columns, setColumns] = useState(1);
    const [selected, setSelected] = useState(1);
    const sideBySide = columns === 2;
    return <View style={layout} onLayout={event => setColumns(resolveHappierColumnCountForWidth({
        availableWidthPx: event.nativeEvent.layout.width,
        requestedColumns: 2,
    }))}>
        {!sideBySide ? <HappierSegmentedChoice
            accessibilityLabel={props.picker.label}
            segments={props.picker.sides.map((label, index) => ({
                key: String(index), label, selected: selected === index, disabled: false,
            }))}
            onSelect={setSelected}
            colors={props.picker.colors}
            fill
        /> : null}
        <HappierColumns columns={2} activeColumns={columns} paddingHorizontal={0} paddingVertical={0} rowGap={0}>
            {props.sides.map((side, index) => <HappierColumn key={index}>
                <View style={!sideBySide && selected !== index ? hidden : undefined}>{renderSide(side, sideBySide)}</View>
            </HappierColumn>)}
        </HappierColumns>
    </View>;
}
