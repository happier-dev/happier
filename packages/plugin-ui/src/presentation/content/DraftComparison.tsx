import type { ReactNode } from 'react';
import { View, type ViewStyle } from 'react-native';

import { HappierColumn, HappierColumns } from '../layout/Columns.js';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import type { HappierStyleProp } from '../portableTypes.js';

const layout = { gap: HAPPIER_PAGE_METRICS.sectionHeaderGapPx } satisfies ViewStyle;

/** Review a draft against a pinned version, with the body supplied by its kind's viewer. */
export function HappierDraftComparison(props: Readonly<{
    children?: ReactNode;
    sides?: readonly [ReactNode, ReactNode];
    actions?: ReactNode;
    style?: HappierStyleProp;
    testID?: string;
}>) {
    return <View style={[layout, props.style]} testID={props.testID}>
        {props.children}
        {props.sides ? <HappierColumns columns={2} paddingHorizontal={0}>
            <HappierColumn>{props.sides[0]}</HappierColumn>
            <HappierColumn>{props.sides[1]}</HappierColumn>
        </HappierColumns> : null}
        {props.actions}
    </View>;
}
