import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { PlanPriceV1 } from '@happier-dev/protocol';
import { HappierMetadata } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { deriveChoiceSelectionInk } from '@/theme/selectionInk';
import { t } from '@/text';

import {
  formatPrice,
  nextPlanUp,
  planShortName,
  planCompareRows,
  planPrintFacts,
  type PlanLadderColumn,
} from '../planSurfaceCopy';

/** The Team offer as the server sends it: Team Free covers up to `freeSeats` members; a paid Team bills every member at the seat price. */
export type PlanLadderTeam = Readonly<{
  freeSeats: number;
  seatPrice: PlanPriceV1 | null;
}>;

export type PlanLadderProps = Readonly<{
  columns: readonly PlanLadderColumn[];
  team: PlanLadderTeam | null;
  /** Phone composition: the plans stack, each with its action under its facts. */
  compact: boolean;
  /** False where plans cannot be bought on this platform; the comparison still shows. */
  purchasable: boolean;
  busyPlanId: string | null;
  /** A plan above the person's: opens its upgrade sheet. */
  onChoosePlan: (planId: string) => void;
  /** A plan below a paid one: the billing portal owns cancelling and downgrades. */
  onMovePlan: (() => void) | null;
  /** The person's plan lapsed (its paid period ended without renewing): their column opens that plan's checkout again. */
  onResubscribe?: (() => void) | null;
  onSetUpTeam: (() => void) | null;
}>;

/** The plans' fine print: how they bill, or why they can't be bought here. */
export function planLadderFootnote(
  params: Readonly<{ purchasable: boolean }>,
): string {
  return params.purchasable
    ? t('planSurface.billedMonthlyCancel')
    : t('planSurface.storePurchaseUnavailable');
}

/**
 * The plans side by side (plans-system r2 print): each plan's name, price and the same few facts as leaders, so the
 * eye runs across; hairlines between plans, no boxes; the person's plan in the lightest selection tint and the next
 * plan up holding the one primary. "Compare all features" opens every limit the server sends as a plain table. Every
 * value is drawn from the plan read; a plan the server did not offer has no column.
 */
export const PlanLadder = React.memo(function PlanLadder(
  props: PlanLadderProps,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const [compareOpen, setCompareOpen] = React.useState(false);
  const facts = React.useMemo(
    () => planPrintFacts(props.columns),
    [props.columns],
  );
  const currentIndex = props.columns.findIndex((column) => column.current);
  const current = currentIndex >= 0 ? props.columns[currentIndex]! : null;
  const upgrade = nextPlanUp(props.columns);
  const currentTint = deriveChoiceSelectionInk(theme.colors.surface.selected);

  const actionFor = (
    column: PlanLadderColumn,
    index: number,
  ): React.ReactNode => {
    if (column.current && props.onResubscribe && props.purchasable) {
      return (
        <RoundButton
          testID={`plan-ladder-resubscribe-${column.id}`}
          size="normal"
          display="default"
          style={styles.actionFull}
          title={t('planSurface.resubscribe')}
          loading={props.busyPlanId === column.id}
          disabled={props.busyPlanId !== null && props.busyPlanId !== column.id}
          onPress={props.onResubscribe}
        />
      );
    }
    if (column.current) {
      return (
        <View
          style={styles.currentAction}
          testID={`plan-ladder-current-${column.id}`}
        >
          <Icon name="check" size={14} color={theme.colors.text.secondary} />
          <Text style={styles.currentText}>{t('planSurface.currentPlan')}</Text>
        </View>
      );
    }
    if (!props.purchasable) return null;
    if (currentIndex >= 0 && index < currentIndex) {
      // Below a paid plan: moving down happens where billing lives.
      return current?.price && props.onMovePlan ? (
        <View style={styles.centerAction}>
          <TextLinkButton
            testID={`plan-ladder-move-${column.id}`}
            tone="strong"
            label={t('planSurface.moveToPlan', { plan: column.name })}
            onPress={props.onMovePlan}
          />
        </View>
      ) : null;
    }
    if (!column.price) return null;
    return (
      <RoundButton
        testID={`plan-ladder-cta-${column.id}`}
        size="normal"
        display={column === upgrade ? 'default' : 'secondary'}
        style={styles.actionFull}
        title={t('planSurface.upgradeToPlan', { plan: planShortName(column.name) })}
        loading={props.busyPlanId === column.id}
        disabled={props.busyPlanId !== null && props.busyPlanId !== column.id}
        onPress={() => props.onChoosePlan(column.id)}
      />
    );
  };

  const cellStyle = (index: number, tinted: boolean) => [
    styles.cell,
    props.compact ? styles.cellStacked : styles.cellSide,
    index > 0
      ? props.compact
        ? styles.cellDividerTop
        : styles.cellDividerStart
      : null,
    tinted ? { backgroundColor: currentTint } : null,
  ];

  return (
    <View testID="plan-ladder">
      <View style={[styles.print, props.compact ? null : styles.printSide]}>
        {props.columns.map((column, index) => (
          <View
            key={column.id}
            style={cellStyle(index, column.current)}
            testID={`plan-ladder-column-${column.id}`}
          >
            <View style={styles.cellHead}>
              <PlanName name={column.name} />
              <Price
                price={column.price}
                unit={t('planSurface.perMonthShort')}
              />
            </View>
            <HappierMetadata
              presentation="leaders"
              theme={pluginTheme}
              title={column.name}
              entries={facts.map((fact) => ({
                label: fact.key,
                value: fact.value(column.limits),
                testID: `plan-ladder-fact-${column.id}-${fact.id}`,
              }))}
            />
            <View style={styles.actionSlot}>{actionFor(column, index)}</View>
          </View>
        ))}
        {props.team ? (
          <View
            style={cellStyle(props.columns.length, false)}
            testID="plan-ladder-column-team"
          >
            <View style={styles.cellHead}>
              <Text style={styles.planName} accessibilityRole="header">
                {t('planSurface.teamTitle')}
              </Text>
              <Price
                price={props.team.seatPrice}
                unit={t('planSurface.perMemberMonth')}
              />
              {/* A paid Team bills every active member (teamSeats.ts); Team Free is the separate unpaid tier. */}
              <Text style={styles.cellLine}>
                {props.team.seatPrice
                  ? t('planSurface.teamAllSeatsBilled')
                  : t('planSurface.teamFreeLine', { count: props.team.freeSeats })}
              </Text>
            </View>
            {props.team.seatPrice && props.team.freeSeats > 0 ? (
              <HappierMetadata
                presentation="leaders"
                theme={pluginTheme}
                title={t('planSurface.teamTitle')}
                entries={[
                  {
                    label: t('planSurface.teamFreeTier'),
                    value: t('planSurface.teamFreeTierValue', {
                      count: props.team.freeSeats,
                    }),
                  },
                ]}
              />
            ) : null}
            <View style={styles.actionSlot}>
              {props.onSetUpTeam ? (
                <RoundButton
                  testID="plan-ladder-team"
                  size="normal"
                  display="secondary"
                  style={styles.actionFull}
                  title={t('planSurface.setUpTeam')}
                  onPress={props.onSetUpTeam}
                />
              ) : null}
            </View>
          </View>
        ) : null}
      </View>

      <Pressable
        testID="plan-ladder-compare-toggle"
        accessibilityRole="button"
        accessibilityState={{ expanded: compareOpen }}
        onPress={() => setCompareOpen((open) => !open)}
        style={styles.disclosure}
      >
        <Icon
          name={compareOpen ? 'caret-down' : 'caret-right'}
          size={14}
          color={theme.colors.text.secondary}
        />
        <Text style={styles.disclosureText}>{t('planSurface.compareAll')}</Text>
      </Pressable>
      {compareOpen ? (
        <CompareTable
          // A phone has room for the person's plan and the next one up.
          columns={
            props.compact
              ? props.columns.filter(
                  (column) => column.current || column === upgrade,
                )
              : props.columns
          }
        />
      ) : null}
    </View>
  );
});

/**
 * A plan's name, with a qualifier after " · " in the quiet tag voice ("Pro · Always-On" reads Pro, then Always-On),
 * so every name leads at the same width.
 */
function PlanName(props: Readonly<{ name: string }>) {
  const split = props.name.indexOf(' · ');
  const lead = split > 0 ? props.name.slice(0, split) : props.name;
  const tag = split > 0 ? props.name.slice(split + 3) : null;
  return (
    <Text style={styles.planName} accessibilityRole="header" accessibilityLabel={props.name} numberOfLines={1}>
      {lead}
      {tag ? <Text style={styles.planTag}>{` · ${tag}`}</Text> : null}
    </Text>
  );
}

function Price(props: Readonly<{ price: PlanPriceV1 | null; unit: string }>) {
  return (
    <Text style={styles.price}>
      {formatPrice(props.price)}
      {props.price && props.price.amountMinor > 0 ? (
        <Text style={styles.priceUnit}>{props.unit}</Text>
      ) : null}
    </Text>
  );
}

/** Every limit the server sends, as plain text: a row name, then each plan's value. */
function CompareTable(
  props: Readonly<{ columns: readonly PlanLadderColumn[] }>,
) {
  const rows = planCompareRows(props.columns);
  return (
    <View style={styles.table} testID="plan-ladder-compare">
      <View style={[styles.tableRow, styles.tableHead]}>
        <View style={styles.tableLabel} />
        {props.columns.map((column) => (
          <Text
            key={column.id}
            style={[styles.tableCell, styles.tableHeadText]}
            numberOfLines={1}
          >
            {planShortName(column.name)}
          </Text>
        ))}
      </View>
      {rows.map((row) => (
        <View
          key={row.id}
          style={styles.tableRow}
          testID={`plan-ladder-compare-${row.id}`}
        >
          <Text style={[styles.tableLabel, styles.tableLabelText]}>
            {row.title}
          </Text>
          {props.columns.map((column) => (
            <Text key={column.id} style={[styles.tableCell, styles.tableValue]}>
              {row.value(column.limits)}
            </Text>
          ))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  print: {
    marginTop: theme.space.s20,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: theme.colors.border.default,
  },
  printSide: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  cell: {
    gap: theme.space.s12,
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s20,
  },
  cellSide: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
  },
  cellStacked: {
    alignSelf: 'stretch',
  },
  cellDividerStart: {
    borderLeftWidth: 1,
    borderLeftColor: theme.colors.border.default,
  },
  cellDividerTop: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.border.default,
  },
  cellHead: {
    gap: theme.space.s2,
  },
  planName: {
    ...Typography.variant('heading'),
    color: theme.colors.text.primary,
  },
  price: {
    ...Typography.variant('title'),
    color: theme.colors.text.primary,
    fontVariant: ['tabular-nums'],
  },
  planTag: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
  priceUnit: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
  },
  cellLine: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
  },
  // The action sits at the foot of every plan, so the actions line up across the row.
  actionSlot: {
    marginTop: 'auto',
    paddingTop: theme.space.s8,
    minHeight: 40,
    justifyContent: 'center',
  },
  actionFull: {
    alignSelf: 'stretch',
  },
  centerAction: {
    flexDirection: 'row',
    justifyContent: 'center',
  },
  currentAction: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.space.s6,
  },
  currentText: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
  },
  disclosure: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s16,
    paddingTop: theme.space.s16,
    paddingBottom: theme.space.s8,
    alignSelf: 'flex-start',
  },
  disclosureText: {
    ...Typography.variant('reading'),
    color: theme.colors.text.primary,
  },
  table: {
    marginHorizontal: theme.space.s16,
    marginBottom: theme.space.s8,
  },
  tableRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: theme.space.s12,
    paddingVertical: theme.space.s8,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border.default,
  },
  tableHead: {
    paddingTop: theme.space.s4,
  },
  tableLabel: {
    flex: 1.4,
    minWidth: 0,
  },
  tableLabelText: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
  },
  tableCell: {
    flex: 1,
    minWidth: 0,
  },
  tableHeadText: {
    ...Typography.variant('body', 'medium'),
    color: theme.colors.text.primary,
  },
  tableValue: {
    ...Typography.variant('body'),
    color: theme.colors.text.primary,
    fontVariant: ['tabular-nums'],
  },
}));
