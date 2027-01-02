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
import { useSectionRowBleedStyle } from '@/components/ui/lists/bareRowBleed';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { Typography } from '@/constants/Typography';
import { deriveChoiceSelectionInk } from '@/theme/selectionInk';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import {
  formatCompactMonthlyAllowance,
  FREE_COLUMN_ID,
  nextPlanUp,
  planAudienceLine,
  planColumnInterval,
  planColumnPrice,
  planShortName,
  planCompareRows,
  planFactLeftToYou,
  planPrintFacts,
  planFactsNote,
  shownPlanPrice,
  yearlyPricePerMonth,
  type PlanInterval,
  type PlanLadderColumn,
  type PlanLadderTeam,
} from '../planSurfaceCopy';
import {
  PlanLimitMatrixHead,
  PlanLimitMatrixRow,
  PlanLimitMatrixValue,
  type PlanLimitMatrixLabels,
} from '../PlanLimitMatrix';

export type PlanLadderProps = Readonly<{
  columns: readonly PlanLadderColumn[];
  team: PlanLadderTeam | null;
  showSupporter: boolean;
  /** Phone composition: the plans stack, each with its action under its facts. */
  compact: boolean;
  /** The preferred period. Columns with one offer keep that period. */
  interval?: PlanInterval;
  /** How the person's own plan bills, and the change already waiting for its next date ("12 Dec 2027"). */
  billing?: Readonly<{ interval: PlanInterval; nextPlan?: Readonly<{ planId: string; interval: PlanInterval; date?: string }>; next?: Readonly<{ interval: PlanInterval; date: string }> }>;
  /** Bills the person's own plan the other way, or keeps it as it is while a change waits; null where it can't be changed here. */
  onSwitchInterval?: ((interval: PlanInterval) => void) | null;
  /** False where plans cannot be bought on this platform; the comparison still shows. */
  purchasable: boolean;
  canChoosePlan?: (planId: string, interval: PlanInterval) => boolean;
  busyPlanId: string | null;
  /** A plan above the person's: opens its upgrade sheet. */
  onChoosePlan: (planId: string, interval: PlanInterval) => void;
  /** A plan below the person's paid plan, shown with its applicable billing period. */
  onMovePlan: ((column: PlanLadderColumn, interval: PlanInterval) => void) | null;
  /** The person's own plan that ended: its column opens that plan's checkout again. */
  resubscribe?: Readonly<{ planId: string; onPress: (interval: PlanInterval) => void }> | null;
  onSetUpTeam: (() => void) | null;
}>;

/** The plans' fine print: how they bill, or why they can't be bought here. */
export function planLadderFootnote(
  params: Readonly<{ purchasable: boolean; yearly?: boolean }>,
): string {
  if (!params.purchasable) return t('planSurface.storePurchaseUnavailable');
  // With two periods on offer every plan says under its price how it bills.
  return params.yearly ? t('planInterval.cancelAnyTime') : t('planSurface.billedMonthlyCancel');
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
  // The plans reach into the margin as the section's rows do, so the first plan's words stand under its title.
  const bleedStyle = useSectionRowBleedStyle();
  const [compareOpen, setCompareOpen] = React.useState(false);
  const facts = React.useMemo(
    () => planPrintFacts(props.columns),
    [props.columns],
  );
  const factsNote = planFactsNote(facts, props.columns.map((column) => column.limits));
  const currentIndex = props.columns.findIndex((column) => column.current);
  const current = currentIndex >= 0 ? props.columns[currentIndex]! : null;
  const upgrade = nextPlanUp(props.columns);
  // One filled button in the ladder: a plan that ended offers itself again, otherwise the next plan up leads.
  const resubscribing = props.columns.some((column) => column.id === props.resubscribe?.planId && !column.full);
  const seat = props.team?.seat ?? null;
  const interval = props.interval ?? 'month';
  const yearlyOffered = props.columns.some((column) => column.yearlyPrice);
  const currentTint = deriveChoiceSelectionInk(theme.colors.surface.selected);

  /** A change already waiting says when it starts, where its button would be. */
  const startsOn = (date: string, testID: string) => (
    <View style={styles.currentAction} testID={testID}>
      <Icon name="calendar" size={14} color={theme.colors.text.secondary} />
      <Text style={styles.currentText}>{t('planInterval.startsOn', { date })}</Text>
    </View>
  );

  const actionFor = (
    column: PlanLadderColumn,
    index: number,
    shown: PlanInterval,
    price: PlanPriceV1 | null,
  ): React.ReactNode => {
    const canChoose = () => props.canChoosePlan?.(column.id, shown) ?? true;
    if (column.id === props.resubscribe?.planId && props.purchasable && !column.full && canChoose()) {
      const { onPress } = props.resubscribe;
      return (
        <RoundButton
          testID={`plan-ladder-resubscribe-${column.id}`}
          size="small"
          display="default"
          style={styles.actionFull}
          title={t('planSurface.resubscribe')}
          loading={props.busyPlanId === column.id}
          disabled={props.busyPlanId !== null && props.busyPlanId !== column.id}
          onPress={() => onPress(shown)}
        />
      );
    }
    if (column.current && price && props.billing && props.onSwitchInterval) {
      const { interval: billed, nextPlan, next } = props.billing;
      const onSwitchInterval = props.onSwitchInterval;
      if (shown !== billed && next?.interval === shown) {
        return startsOn(next.date, 'plan-ladder-interval-starts');
      }
      const keepsPlan = shown === billed && nextPlan !== undefined;
      if (shown !== billed || next || keepsPlan) {
        return (
          <RoundButton
            testID={keepsPlan ? 'plan-ladder-keep-plan' : 'plan-ladder-switch-interval'}
            size="small"
            display="secondary"
            style={styles.actionFull}
            title={keepsPlan ? t('planSurface.keepPlan')
              : shown === billed ? t(billed === 'year' ? 'planInterval.keepYearly' : 'planInterval.keepMonthly')
                : shown === 'year' ? t('planInterval.switchToYearly') : t('planInterval.switchToMonthly')}
            loading={props.busyPlanId === column.id}
            disabled={props.busyPlanId !== null && props.busyPlanId !== column.id}
            onPress={() => onSwitchInterval(shown)}
          />
        );
      }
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
      const { onMovePlan } = props;
      const waiting = props.billing?.nextPlan;
      if (waiting?.date && waiting.planId === column.id && waiting.interval === shown) {
        return startsOn(waiting.date, `plan-ladder-starts-${column.id}`);
      }
      return current && (current.price || current.yearlyPrice) && onMovePlan ? (
        <View style={styles.centerAction}>
          <TextLinkButton
            testID={`plan-ladder-move-${column.id}`}
            tone="strong"
            label={t('planSurface.moveToPlan', { plan: column.name })}
            onPress={() => onMovePlan(column, shown)}
          />
        </View>
      ) : null;
    }
    if (!price) return null;
    if (column.full) {
      // A full plan takes no new subscriptions: it says so where its purchase would be (plan B "Beta full").
      return (
        <View style={styles.currentAction} testID={`plan-ladder-full-${column.id}`}>
          <Text style={styles.currentText}>{t('planSurface.planFull')}</Text>
        </View>
      );
    }
    if (!canChoose()) return null;
    return (
      <RoundButton
        testID={`plan-ladder-cta-${column.id}`}
        size="small"
        display={column === upgrade && !resubscribing ? 'default' : 'secondary'}
        style={styles.actionFull}
        title={t(column === upgrade ? 'planSurface.upgradeToPlan' : 'planSurface.choosePlan', { plan: planShortName(column.name) })}
        loading={props.busyPlanId === column.id}
        disabled={props.busyPlanId !== null && props.busyPlanId !== column.id}
        onPress={() => props.onChoosePlan(column.id, shown)}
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
    <View testID="plan-ladder" style={bleedStyle}>
      <View style={[styles.print, props.compact ? null : styles.printSide]}>
        {props.columns.map((column, index) => {
          const shown = planColumnInterval(column, interval);
          const price = planColumnPrice(column, shown);
          return (
            <View
              key={column.id}
              style={cellStyle(index, column.current)}
              testID={`plan-ladder-column-${column.id}`}
            >
              <View style={styles.cellHead}>
                <PlanName name={column.name} />
                {price || column.id === FREE_COLUMN_ID ? <PlanPrice price={price} /> : null}
                {yearlyOffered ? <PlanBilling column={column} interval={shown} price={price} side={!props.compact} /> : null}
                <PlanAudience id={column.id} side={!props.compact} />
              </View>
              <HappierMetadata
                presentation="leaders"
                theme={pluginTheme}
                title={column.name}
                entries={facts.map((fact) => ({
                  label: fact.key,
                  value: fact.value(column.limits),
                  ...(planFactLeftToYou(fact, column.limits) ? { tone: 'muted' as const } : {}),
                  testID: `plan-ladder-fact-${column.id}-${fact.id}`,
                }))}
              />
              <View style={styles.actionSlot}>{actionFor(column, index, shown, price)}</View>
            </View>
          );
        })}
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
              {yearlyOffered && props.team.seatPrice ? <Text style={styles.cellLine}>{t('planInterval.billedMonthly')}</Text> : null}
              {/* A paid Team bills every active member (teamSeats.ts); Team Free is the separate unpaid tier. Side by
                  side, the line keeps the plans' two-line audience block so every column's facts start on one row, and a
                  full Team says so inside it. */}
              <View style={[styles.audience, props.compact ? null : styles.audienceSide]}>
                <Text style={styles.cellLine}>
                  {props.team.seatPrice
                    ? t('planSurface.teamAllSeatsBilled')
                    : t('planSurface.teamFreeLine', { count: props.team.freeSeats })}
                </Text>
                {props.team.seatPrice && props.team.full ? (
                  <Text style={styles.cellLine} testID="plan-ladder-team-full">{t('planSurface.planFull')}</Text>
                ) : null}
              </View>
            </View>
            {props.team.seatPrice && props.team.freeSeats > 0 ? (
              <HappierMetadata
                presentation="leaders"
                theme={pluginTheme}
                title={t('planSurface.teamTitle')}
                entries={[
                  // A seat's own limits under the keys every plan prints, so the eye runs across to the Team as well.
                  ...(seat ? facts.map((fact) => ({
                    label: fact.key,
                    // A seat brings its own hours, beside those of the member's own plan.
                    value: fact.id === 'cloudComputers' && seat.limits.cloudComputerHoursPerMonth
                      ? t('cloudComputers.factPerMember', { hours: formatWithCachedNumberFormatter(seat.limits.cloudComputerHoursPerMonth) })
                      : fact.value(seat.limits),
                    ...(planFactLeftToYou(fact, seat.limits) ? { tone: 'muted' as const } : {}),
                    testID: `plan-ladder-fact-team-${fact.id}`,
                  })) : []),
                  ...(seat?.limits.hostedAnalyticsEventsPerMonth ? [{
                    label: t('planSurface.factAnalytics'),
                    value: formatCompactMonthlyAllowance(seat.limits.hostedAnalyticsEventsPerMonth),
                  }] : []),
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
                  size="small"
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

      {factsNote ? <Text style={styles.factsNote} testID="plan-ladder-note">{factsNote}</Text> : null}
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
          labels={props.compact ? 'above' : 'beside'}
          personalColumns={props.columns}
          teamSeat={props.team?.seat ?? null}
          showSupporter={props.showSupporter}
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

/**
 * Who the plan is for, under its price (plans-system r2 `.who`). Side by side every head reserves two lines, so the
 * facts below start on one line across the plans; stacked, it takes only what it needs.
 */
function PlanAudience(props: Readonly<{ id: string; side: boolean }>) {
  const line = planAudienceLine(props);
  if (!line) return null;
  return (
    <Text
      testID={`plan-ladder-audience-${props.id}`}
      style={[styles.cellLine, styles.audience, props.side ? styles.audienceSide : null]}
    >
      {line}
    </Text>
  );
}

/** A plan's price in the period on show. A yearly price reads as its monthly share, so the plans still compare. */
function PlanPrice({ price }: Readonly<{ price: PlanPriceV1 | null }>) {
  return (
    <Price
      price={price?.interval === 'year' ? yearlyPricePerMonth(price) : price}
      unit={t('planSurface.perMonthShort')}
    />
  );
}

/**
 * How a plan bills, right under its price, once the Home offers one by the year: the yearly price beside the monthly
 * one, and what is really billed beside the monthly share. The line stands in both views, so switching moves nothing.
 */
function PlanBilling(props: Readonly<{ column: PlanLadderColumn; interval: PlanInterval; price: PlanPriceV1 | null; side: boolean }>) {
  const { column } = props;
  const year = column.yearlyPrice ? shownPlanPrice(column.yearlyPrice)?.amount : undefined;
  // Free bills nothing; side by side its line stays, empty, so the facts below still start on one line.
  if (!props.price && !props.side) return null;
  return (
    <Text style={styles.cellLine} testID={`plan-ladder-billing-${column.id}`}>
      {!props.price ? ' '
        : year === undefined ? t('planInterval.billedMonthly')
          : props.interval === 'year' ? t('planInterval.billedYearly', { price: year })
            : t('planInterval.orYearly', { price: year })}
    </Text>
  );
}

/** A plan's or a seat's price line; none where this app may not show it (native apps name plans without web prices). */
function Price(props: Readonly<{ price: PlanPriceV1 | null; unit: string }>) {
  const shown = shownPlanPrice(props.price);
  if (!shown) return null;
  return (
    <Text style={styles.price}>
      {shown.amount}
      {shown.recurring ? (
        <Text style={styles.priceUnit}>{props.unit}</Text>
      ) : null}
    </Text>
  );
}

/** A leader's lowercase value ("self-host") as a table cell's own words. */
function sentenceStart(value: string): string {
  return value.charAt(0).toLocaleUpperCase() + value.slice(1);
}

/**
 * Every limit the server sends, as plain text: a row name, then each plan's value, in the one plan-limit matrix. On a
 * phone the name stands above its values, so every plan keeps a readable column.
 */
function CompareTable(
  props: Readonly<{
    personalColumns: readonly PlanLadderColumn[];
    teamSeat: PlanLadderColumn | null;
    labels: PlanLimitMatrixLabels;
    showSupporter: boolean;
  }>,
) {
  const personal = props.personalColumns.map((column) => ({ ...column, id: `personal:${column.id}` }));
  const compared = props.teamSeat
    ? [...personal, { ...props.teamSeat, id: `team:${props.teamSeat.id}` }]
    : personal;
  const rows = planCompareRows(compared);
  const columns = compared.map((column) => ({
    id: column.id,
    name: planShortName(column.name),
  }));
  const limits = new Map(compared.map((column) => [column.id, column.limits]));
  const paid = new Set(personal.filter((column) => column.price || column.yearlyPrice).map((column) => column.id));
  return (
    <View style={styles.table} testID="plan-ladder-compare">
      <PlanLimitMatrixHead columns={columns} labels={props.labels} />
      {rows.map((row) => (
        <PlanLimitMatrixRow
          key={row.id}
          testID={`plan-ladder-compare-${row.id}`}
          title={row.title}
          columns={columns}
          labels={props.labels}
          renderCell={(column) => (
            <PlanLimitMatrixValue quiet={planFactLeftToYou(row, limits.get(column.id)!)}>
              {sentenceStart(row.value(limits.get(column.id)!))}
            </PlanLimitMatrixValue>
          )}
        />
      ))}
      {props.showSupporter ? <PlanLimitMatrixRow
        testID="plan-ladder-compare-supporter"
        title={t('planSurface.addOnSupporterTitle')}
        columns={columns}
        labels={props.labels}
        renderCell={(column) => (
          <PlanLimitMatrixValue quiet={!paid.has(column.id)}>
            {paid.has(column.id) ? t('planSurface.included') : '—'}
          </PlanLimitMatrixValue>
        )}
      /> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  print: {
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
    paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx,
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
  factsNote: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx,
    paddingTop: theme.space.s12,
  },
  cellLine: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
  },
  audience: {
    marginTop: theme.space.s2,
  },
  audienceSide: {
    minHeight: 2 * (Typography.variant('body').lineHeight ?? 0),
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
    paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx,
    paddingTop: theme.space.s16,
    paddingBottom: theme.space.s8,
    alignSelf: 'flex-start',
  },
  disclosureText: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
  },
  table: {
    marginBottom: theme.space.s8,
  },
}));
