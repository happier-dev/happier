import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';

/** What a table that keeps its first column in view gives its rows; `scrollRef` goes on its horizontal scroller. */
export type PinnedTableColumn = Readonly<{ scrollRef?: undefined }>;

const PIN: PinnedTableColumn = {};
const pinned = { position: 'sticky', left: 0, zIndex: 1 } as unknown as ViewStyle;

/** The browser keeps the column in place by itself. */
export function usePinnedTableColumn(): PinnedTableColumn {
    return PIN;
}

export function PinnedTableCell({ style, children }: Readonly<{ pin: PinnedTableColumn; style: StyleProp<ViewStyle>; children: React.ReactNode }>) {
    return <View style={[style, pinned]}>{children}</View>;
}
