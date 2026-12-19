import type { ReactElement } from 'react';
import { View } from 'react-native';

/** Page rows keep their keyed cells when a details pane changes the column count. */
export function CatalogDirectory(props: Readonly<{
  rows: readonly ReactElement[];
  columns: number;
  columnGapPx: number;
  rowGapPx?: number;
  lineTestID?: string;
}>): ReactElement {
  // A lone row keeps the first cell, so its + stays on its column's edge with every other section's (DESIGN-ACCEPT-STORE-S10-1218 fix 1).
  const columns = Math.max(1, props.columns);
  const halfGap = columns > 1 ? props.columnGapPx / 2 : 0;
  const cellStyle = { width: `${100 / columns}%`, minWidth: 0, paddingHorizontal: halfGap } as const;
  return (
    <View testID={columns > 1 ? props.lineTestID : undefined}
      style={[WRAP_STYLE, { marginHorizontal: -halfGap, rowGap: props.rowGapPx ?? 0 }]}>
      {props.rows.map((row, index) => <View key={row.key ?? index} style={cellStyle}>{row}</View>)}
    </View>
  );
}

const WRAP_STYLE = { flexDirection: 'row', flexWrap: 'wrap' } as const;
