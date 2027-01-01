import { View } from 'react-native';
import type { ReactNode } from 'react';
import type { HappierUiTheme } from '../../environment/types.js';
import { HappierDataRows, type HappierDataRowTitle, type HappierDataRowsProps } from './DataRows.js';
import { useHappierDataTextStyles } from './dataText.js';
import { HappierText } from '../text/Text.js';

export type RankedRowsProps = Readonly<{
  theme: HappierUiTheme; label: string;
  rows: readonly Readonly<{ id: string; label: string; value: number | null; color?: string; annotation?: string }>[];
  basis?: string; unknownLabel?: string; size?: 'inline' | 'tile' | 'full'; testID?: string;
  barAppearance?: HappierDataRowsProps['proportionAppearance'];
  /** One bar scale shared with sibling lists: the amount a full bar stands for (see `HappierDataRows`). */
  barScale?: number;
  renderRow?: (row: RankedRowsProps['rows'][number], visual: ReactNode) => ReactNode;
  renderIdentity?: (row: RankedRowsProps['rows'][number], visual: ReactNode) => ReactNode;
  rowDatums?: HappierDataRowsProps['rowDatums'];
  /** Visible amount ink ("317M"); exact values stay in each row's accessible label. */
  valueFormatter?: (value: number) => string;
  /** The supplied whole; each known row then shows its share of it. Never inferred from the rows. */
  total?: number | null;
  /** Leading identity marks by row id (an agent or machine glyph). */
  leads?: Readonly<Record<string, ReactNode>>;
  /** Draw places, facts beside the name and the bar under them (see `HappierDataRows.ranked`). */
  ranked?: boolean;
  /** The amount at the row's end over its own short bar, the marks leading the quiet line (see `HappierDataRows.amountAside`). */
  amountAside?: boolean;
  /** The name, a full bar, the amount and the row's share on one line (see `HappierDataRows.barBeside`). */
  barBeside?: boolean;
  /** Each row's own share, in row order, in place of its share of `total` (a step's share of the step before it). */
  rowShares?: HappierDataRowsProps['rowShares'];
  /** How a row's label is drawn by row id: its strong part among quiet words (see `HappierDataRows.rowTitles`). */
  titles?: Readonly<Record<string, HappierDataRowTitle>>;
  /** Further identity marks by row id, drawn straight after the row's title. */
  trails?: Readonly<Record<string, ReactNode>>;
}>;

/** Source-ordered rows: the caller owns ranking, units and any aggregation. */
export function RankedRows(props: RankedRowsProps) {
  const text = useHappierDataTextStyles(props.theme);
  return <View accessibilityLabel={[props.label, props.basis].filter(Boolean).join(', ')}>
    {props.basis ? <HappierText style={[text.caption, { marginBottom: props.theme.spacing.small }]}>{props.basis}</HappierText> : null}
    <HappierDataRows theme={props.theme} label={props.label} testID={props.testID}
      rowIds={props.rows.map(row => row.id)} proportionColors={props.rows.map(row => row.color ?? props.theme.colors.accent)} showProportionShares={false}
      proportionAppearance={props.barAppearance} proportionScale={props.barScale} valueFormatter={props.valueFormatter}
      rowLeads={props.leads ? props.rows.map(row => props.leads![row.id]) : undefined}
      rowTrails={props.trails ? props.rows.map(row => props.trails![row.id]) : undefined}
      rowShares={props.rowShares ?? (props.total !== undefined && props.total !== null && Number.isFinite(props.total) && props.total > 0
        ? props.rows.map(row => row.value !== null && Number.isFinite(row.value) && row.value >= 0 ? row.value / props.total! : null) : undefined)}
      density={props.size === 'inline' || props.size === 'tile' ? 'compact' : 'comfortable'}
      ranked={props.ranked} amountAside={props.amountAside} barBeside={props.barBeside}
      rowTitles={props.titles ? props.rows.map(row => props.titles![row.id]) : undefined}
      renderRow={props.renderRow ? (_row, visual, index) => props.renderRow!(props.rows[index]!, visual) : undefined}
      renderIdentity={props.renderIdentity ? (_row, visual, index) => props.renderIdentity!(props.rows[index]!, visual) : undefined}
      rowDatums={props.rowDatums}
      columns={[{ label: props.label }, { label: props.basis ?? props.label, proportion: true }, { label: '' }]}
      rows={props.rows.map(row => [row.label, row.value !== null && Number.isFinite(row.value) ? row.value : props.unknownLabel ?? 'Unknown',
        row.annotation ?? ''])} />
  </View>;
}
