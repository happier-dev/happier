import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SectionGridRule } from '@/components/ui/lists/SectionGridRule';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SkeletonTitle } from '@/components/ui/lists/SkeletonRows';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

/**
 * The plan-limit matrix: limits as rows, plans as columns. One owner for the two places plans are read side by side:
 * "Compare all features" on the plan ladder (`cells="text"`, each value in words) and a Home's Plans page
 * (`cells="fields"`, each cell a control on a sheet row). The matrix owns the head, the label column and the columns'
 * geometry; what stands in a cell is the caller's (`renderCell`).
 *
 * `fields` rows are sheet rows: place the head and the rows directly inside an `ItemGroup`, which parts them with its
 * own dividers. `text` rows part themselves with the hairline the ladder's table always had.
 */
export type PlanLimitMatrixColumn = Readonly<{ id: string; name: string }>;
export type PlanLimitMatrixCells = 'text' | 'fields';
/** `text`: where a limit's name stands. `above` gives the whole width to the plans (a phone). */
export type PlanLimitMatrixLabels = 'beside' | 'above';

/**
 * A field column's width: wide enough for the longest value a limit takes ("250,000", "No limit") in the field box,
 * so three plans stand beside a label in the console's page column and a meta line under a cell never moves its row.
 */
export const PLAN_LIMIT_FIELD_COLUMN_PX = 104;

export function PlanLimitMatrixHead(
  props: Readonly<{
    columns: readonly PlanLimitMatrixColumn[];
    cells?: PlanLimitMatrixCells;
    labels?: PlanLimitMatrixLabels;
    /** Injected by `ItemGroup` for a `fields` head. */
    showDivider?: boolean;
    testID?: string;
  }>,
) {
  if (props.cells === 'fields') {
    return (
      // The head is a line of names, not a row: it keeps the rows' inset and columns at the height of its words.
      <>
      <View testID={props.testID} style={styles.fieldsHead}>
        <View style={styles.fieldsLabel} />
        {props.columns.map((column) => (
          <Text
            key={column.id}
            style={[styles.fieldsColumn, styles.fieldsHeadText]}
            numberOfLines={1}
          >
            {column.name}
          </Text>
        ))}
      </View>
      {props.showDivider === false ? null : <SectionGridRule testID={props.testID ? `${props.testID}:rule` : undefined} />}
      </>
    );
  }
  return (
    <View style={[styles.textRow, styles.textHead]} testID={props.testID}>
      {props.labels === 'above' ? null : <View style={styles.textLabel} />}
      {props.columns.map((column) => (
        <Text
          key={column.id}
          style={[styles.textCell, styles.textHeadText]}
          numberOfLines={1}
        >
          {column.name}
        </Text>
      ))}
    </View>
  );
}

export function PlanLimitMatrixRow(
  props: Readonly<{
    title: string;
    /** `fields`: what the number counts, under the limit's name ("Days kept"). */
    sub?: string;
    /** `fields`: one line under the label that belongs to the row's cell where a cell has no room for it (a phone). */
    note?: React.ReactNode;
    columns: readonly PlanLimitMatrixColumn[];
    cells?: PlanLimitMatrixCells;
    labels?: PlanLimitMatrixLabels;
    renderCell: (column: PlanLimitMatrixColumn) => React.ReactNode;
    /** `fields`: accessible name while skeleton bars cover the measured row label. */
    loadingLabel?: string;
    /** Injected by `ItemGroup` for a `fields` row. */
    showDivider?: boolean;
    testID?: string;
  }>,
) {
  if (props.cells === 'fields') {
    const label = (
      <>
        <Text style={styles.fieldsTitle}>{props.title}</Text>
        {props.sub ? <Text style={styles.fieldsSub}>{props.sub}</Text> : null}
        {props.note}
      </>
    );
    return (
      <SectionContentRow showDivider={props.showDivider} testID={props.testID}>
        <View style={styles.fieldsRow}>
          <View style={styles.fieldsLabel} accessibilityLabel={props.loadingLabel}>
            {props.loadingLabel === undefined ? label : (
              <>
                <View
                  style={styles.invisibleLabel}
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  aria-hidden
                >
                  {label}
                </View>
                <View style={styles.labelSkeleton}>
                  <SkeletonTitle lineHeight={Typography.variant('label').lineHeight} line="title" />
                  {props.sub ? (
                    <SkeletonTitle lineHeight={Typography.variant('body').lineHeight} line="meta" />
                  ) : null}
                </View>
              </>
            )}
          </View>
          {props.columns.map((column) => (
            <View key={column.id} style={styles.fieldsColumn}>
              {props.renderCell(column)}
            </View>
          ))}
        </View>
      </SectionContentRow>
    );
  }
  const values = props.columns.map((column) => (
    <React.Fragment key={column.id}>{props.renderCell(column)}</React.Fragment>
  ));
  if (props.labels === 'above') {
    return (
      <View style={styles.stackedRow} testID={props.testID}>
        <Text style={styles.textLabelText}>{props.title}</Text>
        <View style={styles.stackedValues}>{values}</View>
      </View>
    );
  }
  return (
    <View style={styles.textRow} testID={props.testID}>
      <Text style={[styles.textLabel, styles.textLabelText]}>
        {props.title}
      </Text>
      {values}
    </View>
  );
}

/** A `text` cell: the limit in words, tabular, on its plan's column, sharing the row's baseline; `quiet` where the plan includes none of it. */
export function PlanLimitMatrixValue(props: Readonly<{ children: string; quiet?: boolean }>) {
  return (
    <Text style={[styles.textCell, styles.textValue, props.quiet ? styles.textValueQuiet : null]}>{props.children}</Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  // Inset by margin, not padding: a row's line runs across the text column only (DESIGN.md row dividers).
  textRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: theme.space.s12,
    paddingVertical: theme.space.s8,
    marginHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border.default,
  },
  textHead: {
    paddingTop: theme.space.s4,
    borderTopWidth: 0,
  },
  stackedRow: {
    gap: theme.space.s2,
    paddingVertical: theme.space.s8,
    marginHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border.default,
  },
  stackedValues: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: theme.space.s12,
  },
  textLabel: {
    flex: 1.4,
    minWidth: 0,
  },
  textLabelText: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
  },
  textCell: {
    flex: 1,
    minWidth: 0,
  },
  textHeadText: {
    ...Typography.variant('label', 'semiBold'),
    color: theme.colors.text.primary,
  },
  textValue: {
    ...Typography.variant('body'),
    color: theme.colors.text.primary,
    fontVariant: ['tabular-nums'],
  },
  textValueQuiet: {
    color: theme.colors.text.tertiary,
  },
  fieldsHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
    paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx,
    paddingVertical: theme.space.s8,
  },
  fieldsRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s12,
  },
  fieldsLabel: {
    flex: 1,
    minWidth: 0,
  },
  invisibleLabel: {
    opacity: 0,
  },
  labelSkeleton: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
  fieldsColumn: {
    width: PLAN_LIMIT_FIELD_COLUMN_PX,
    flexShrink: 0,
  },
  // A plan's name ends on its fields' value edge: the fields are right-aligned numbers.
  fieldsHeadText: {
    ...Typography.variant('meta', 'medium'),
    color: theme.colors.text.secondary,
    textAlign: 'right',
    paddingRight: theme.space.s10,
  },
  // A page row's own words: the row title and its description, as `Item` draws them.
  fieldsTitle: {
    ...Typography.variant('label'),
    color: theme.colors.text.primary,
  },
  fieldsSub: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
  },
}));
