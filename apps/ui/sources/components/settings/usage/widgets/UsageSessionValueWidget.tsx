import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import {
  formatHappierDataValue,
  HappierDataRows,
  HappierPressable,
  OutcomeScatter,
} from '@happier-dev/plugin-ui/presentation';
import { useWidgetFrameBodyCaption } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { useUsageAgentColor, usageOtherColor } from '../usageAccent';
import { useUnistyles } from 'react-native-unistyles';
import { t } from '@/text';
import { formatWithCachedNumberFormatter, getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import { useUsageWidgetPageHasCoverageDetail } from './usageWidgetBatch';
import {
  UsageBodyInsufficient,
  isUsagePeriodUnwitnessed,
  UsageCoverageLine,
  usageAgentTitle,
  useUsagePluginTheme,
  type UsageBodyProps,
  leadingUsageRows,
  UsageShowAllRows,
  useUsageSessionPageHost,
  useUsageSessionRecipient,
  usageQuerySingleSession,
  joinUsageCaption, useUsageCardCaptionFacts,
} from './usageBodyKit';
import { useUsageWork, useUsageWorkSessionCommands } from './useUsageWork';
import { projectUsageSessionWorth, readUsageWorkOutcomesEvidence, type UsageWorkSessionRow } from './usageWorkPresentation';
import { UsageOutsideSessions } from './UsageExternalSessionCandidates';
import { UsageWorkAutopsyBody } from './UsageWorkAutopsy';
import {
  UsageWorkMarks,
  UsageWorkSectionTitle,
  usageWorkLinksNotice,
  usageWorkSessionOutcomeWords,
} from './UsageWorkParts';

const SCATTER_MIN_WIDTH_PX = 360;
/** From here on the comparison and its lists stand side by side, a half of the page each (lab `d2work` A). */
const SIDE_BY_SIDE_FROM_PX = 860;
/** The scatter's identity slots (lab `kitcharts`): three Agents, everything else is Other. */
const SCATTER_AGENT_SLOTS = 3;

/** The least y the plot's scale reaches, so a handful of kept lines keep a readable scale. */
const LINES_SCALE_FLOOR = 10;
/** A round top for a scale: the first of 1, 2, 4, 5 or 8 times a power of ten that holds every point. */
function scaleTop(largest: number): number {
  const power = 10 ** Math.floor(Math.log10(largest));
  return ([1, 2, 4, 5, 8].find(step => step * power >= largest) ?? 10) * power;
}
/** The amount axis in four even steps (lab d2work "$0 · $10 · $20 · $30 · $40"): cents only where a step has some. */
const AMOUNT_AXIS_STEPS = [0, 0.25, 0.5, 0.75, 1];
const formatAmountTick = (value: number, currency: string | undefined) => {
  if (currency === undefined) return formatLinesTick(value);
  const digits = Number.isInteger(value) ? 0 : value < 0.1 ? 4 : 2;
  return formatWithCachedNumberFormatter(value, undefined, { style: 'currency', currency, minimumFractionDigits: Math.min(digits, 2), maximumFractionDigits: digits });
};
const formatLines = (value: number) => formatWithCachedNumberFormatter(value);
const formatLinesTick = (value: number) =>
  formatWithCachedNumberFormatter(value, undefined, { notation: 'compact', maximumFractionDigits: 1 });

/**
 * "Which sessions were worth it" (lab d2work): each Session's amount beside the lines of its commits that were kept, and
 * both ends of that comparison by name. It names evidence and never scores quality: a Session nothing was compared for
 * is in the whole list with its own words, never at zero lines.
 */
export function UsageSessionValueWidget(props: UsageBodyProps) {
  const theme = useUsagePluginTheme();
  const [showAll, setShowAll] = React.useState(false);
  const { theme: appTheme } = useUnistyles();
  const agentColor = useUsageAgentColor();
  const presentation = useWidgetPresentation();
  // The host page decides it is a Session's own page; a Session filter on the query does not (J-B58).
  const sessionPage = useUsageSessionPageHost() !== null;
  const viewerOwn = useUsageSessionRecipient(usageQuerySingleSession(props.query), props.serverId);
  const outside = <UsageOutsideSessions serverId={props.serverId} query={props.query} testID={`${props.testID}.outside`} />;
  const workPresentation = useUsageWork(props.slice, props.query, props.serverId,
    // The list reads at a glance; a Session's own page keeps its cents.
    { shortMoney: !props.query.session });
  const { summary, format, cell, datum, basisLabel, captioned, sessionLabel, navigateSession } = workPresentation;
  const linksRead = readUsageWorkOutcomesEvidence(props.slice, 'work') === 'observed';
  const outcomeLine = (row: UsageWorkSessionRow) =>
    linksRead || row.outcomes.length > 0 ? usageWorkSessionOutcomeWords(row) : undefined;
  const worth = React.useMemo(() => summary && !props.query.session
    ? projectUsageSessionWorth(summary.sessions, props.query.metric) : null, [summary, props.query.session, props.query.metric]);
  const ends = worth ? [
    { id: 'most', title: t('usage.board.work.mostWorthTitle'), rows: worth.most },
    { id: 'least', title: t('usage.board.work.leastWorthTitle'), rows: worth.least },
  ].filter(group => group.rows.length > 0) : [];
  const named = new Set(ends.flatMap(group => group.rows.map(row => row.sessionId)));
  const others = worth && summary ? summary.sessions.filter(row => !named.has(row.sessionId)) : [];
  // Under the two ends the rest waits whole behind Show all; without a comparison the list itself leads.
  const lead = ends.length === 0 ? leadingUsageRows(others, showAll) : showAll ? { rows: others, hidden: 0 } : { rows: [], hidden: others.length };
  const openSession = useUsageWorkSessionCommands([...ends.flatMap(group => group.rows), ...lead.rows], sessionLabel, navigateSession, props.serverId);
  // On a Session's own page the hero already reads "This session": the frame adds no caption ("1 session" says nothing)
  // and holds no line for one (fix 19).
  const { period } = useUsageCardCaptionFacts(props.query);
  useWidgetFrameBodyCaption(
    props.query.session !== null ? false
      : summary
        // Grouped in the app's language ("1,325 sessions", r230 #86); the copy owner takes the plural from the integer (J-B56).
        ? t('usage.board.work.valueCaption', { count: summary.sessions.length,
          shown: formatHappierDataValue(summary.sessions.length, getAppFormattingLocale()) })
        : joinUsageCaption(period),
  );
  const pageHasDetail = useUsageWidgetPageHasCoverageDetail();
  if (!summary) {
    const notice = usageWorkLinksNotice(props.slice, pageHasDetail);
    return (
      <View style={styles.body}>
        <UsageBodyInsufficient
          testID={`${props.testID}.workUnavailable`}
          replacesContent={false}
          title={notice.title}
          reason={notice.cause ?? t('usage.board.work.workUnavailableReason')}
        />
        <UsageCoverageLine
          slice={props.slice}
          sources={['work']}
          onRetry={props.model.refresh}
          testID={`${props.testID}.coverage`}
        />
        {outside}
        {/* The body has already said Work is unavailable; the autopsy keeps only its phases. */}
        <UsageWorkAutopsyBody {...props} workPresentation={workPresentation} unavailableSaid testID={`${props.testID}.autopsy`} />
      </View>
    );
  }
  if (summary.sessions.length === 0)
    return (
      // A Session's own page, and a viewer given access reading their own zero, answer in the autopsy's figures: not with a
      // dashboard's empty state (r226 #62, r230 #83). A Session-pinned widget elsewhere keeps the empty line (J-B58).
      // An unread Session is not an empty one: its own figures say the one line for that (D308-1).
      <View>{sessionPage || viewerOwn || isUsagePeriodUnwitnessed(props.slice.accounting) ? null : <UsageBodyInsufficient
        testID={`${props.testID}.empty`}
        replacesContent={false}
        title={t('usage.board.work.emptyTitle')}
        reason={t('usage.board.work.emptyReason')}
      />}{outside}<UsageWorkAutopsyBody {...props} workPresentation={workPresentation} testID={`${props.testID}.autopsy`} /></View>
    );
  const width = presentation?.geometry?.width ?? 0;
  const showScatter =
    width >= SCATTER_MIN_WIDTH_PX &&
    presentation?.footprint.height !== 'compact';
  const slots = summary.agents.slice(0, SCATTER_AGENT_SLOTS).map((row) => row.agentId);
  const other = usageOtherColor(appTheme);
  // A Session several Agents worked on belongs to none of them alone.
  const slotOf = (row: UsageWorkSessionRow) =>
    row.agentIds.length === 1 && slots.includes(row.agentIds[0]!) ? row.agentIds[0]! : null;
  // One Session's page is its autopsy: no ranking of a list of one, no scatter of one point.
  if (props.query.session) return (
    <View style={styles.body} testID={`${props.testID}.value`}>
      <UsageWorkAutopsyBody {...props} workPresentation={workPresentation} testID={`${props.testID}.autopsy`} />
      <UsageCoverageLine slice={props.slice} sources={['work']} onRetry={props.model.refresh} testID={`${props.testID}.coverage`} />
    </View>
  );
  const linesLine = (row: UsageWorkSessionRow) => row.linesKept === null ? null
    : [t('usage.board.work.linesKeptCount', { count: row.linesKept.lines, lines: formatLines(row.linesKept.lines) }),
      row.linesKept.partial ? t('usage.board.work.linesKeptPartial') : null].filter(Boolean).join(' · ');
  // A caveat every other row shares is their title, not a note on each of them.
  const noneLinked = linksRead && others.length > 0 && others.every(row => row.outcomes.length === 0);
  const rowsOf = (id: string, title: string, rows: readonly UsageWorkSessionRow[], saidOutcome: boolean) => (
    <HappierDataRows
      theme={theme}
      label={title}
      testID={`${props.testID}.${id}`}
      density="compact"
      barless
      showProportionShares={false}
      valueFormatter={format}
      rowIds={rows.map(row => row.sessionId)}
      rowLeads={rows.map(row => (
        <UsageWorkMarks agentIds={row.agentIds} providers={row.providers} serverId={props.serverId} testID={props.testID} />
      ))}
      columns={[{ label: title }, { label: props.query.metric === 'cost' ? t('usage.cost') : t('usage.tokens'), proportion: true }, { label: '' }]}
      rows={rows.map(row => [sessionLabel(row.sessionId), cell(row.amount, row.moneyBasis),
        [linesLine(row), saidOutcome ? null : outcomeLine(row)].filter(Boolean).join(' · ')])}
      rowDatums={rows.map(row => datum(sessionLabel(row.sessionId), row.amount, row.moneyBasis))}
      renderIdentity={(_cells, visual, index) => (
        <HappierPressable
          accessibilityRole="button"
          testID={`${props.testID}.open.${rows[index]!.sessionId}`}
          accessibilityLabel={t('usage.board.work.openSession', { title: sessionLabel(rows[index]!.sessionId) })}
          onPress={() => openSession(rows[index]!.sessionId)}
        >
          {visual}
        </HappierPressable>
      )}
    />
  );
  const othersTitle = noneLinked ? t('usage.board.work.unlinkedTitle') : t('usage.board.work.sessionsColumn');
  const plots = showScatter && worth ? worth.plots : [];
  const sideBySide = width >= SIDE_BY_SIDE_FROM_PX && plots.length > 0 && ends.length > 0;
  const comparison = plots.map(plot => {
        const usedSlots = slots.filter(agentId => plot.rows.some(row => slotOf(row) === agentId));
        const costliest = plot.rows.reduce((best, row) => row.amount > best.amount ? row : best);
        const fullest = plot.rows.reduce((best, row) => row.linesKept.lines > best.linesKept.lines ? row : best);
        const top = scaleTop(Math.max(LINES_SCALE_FLOOR, fullest.linesKept.lines));
        const amountTop = costliest.amount > 0 ? scaleTop(costliest.amount) : null;
        return (
        <OutcomeScatter
          key={plot.key}
          theme={theme}
          testID={`${props.testID}.scatter`}
          label={t('usage.board.work.valueLabel')}
          xLabel={
            props.query.metric === 'cost'
              ? t('usage.board.work.xCost')
              : t('usage.board.work.xTokens')
          }
          yLabel={t('usage.board.work.linesKept')}
          size="full"
          formatX={value => captioned(value, plot.moneyBasis)}
          formatY={count => t('usage.board.work.linesKeptCount', { count, lines: formatLines(count) })}
          xDomain={amountTop === null ? undefined : [0, amountTop]}
          xTicks={amountTop === null ? undefined : AMOUNT_AXIS_STEPS.map(step => ({ value: step * amountTop, label: formatAmountTick(step * amountTop, plot.moneyBasis?.currency) }))}
          yDomain={[0, top]}
          yTicks={[0, top / 2, top].map(value => ({ value, label: formatLinesTick(value) }))}
          rate={plot.medianPerLine === null || plot.medianPerLine === 0 ? undefined
            : { yPerX: 1 / plot.medianPerLine, label: t('usage.board.work.medianPerLine', { amount: captioned(plot.medianPerLine, plot.moneyBasis) }) }}
          basis={basisLabel(plot.moneyBasis)}
          annotationLabel={t('usage.board.work.linkedPrs')}
          valuesLabel={t('usage.board.charts.showValues')}
          valuesCollapseLabel={t('usage.board.charts.hideValues')}
          legend={[
            ...usedSlots.map((agentId) => ({
              id: agentId,
              label: usageAgentTitle(agentId),
              color: agentColor(agentId),
            })),
            ...(plot.rows.some((row) => slotOf(row) === null)
              ? [{ id: 'other', label: t('usage.board.work.otherAgents'), color: other }]
              : []),
          ]}
          points={plot.rows.map((row) => {
            const slot = slotOf(row);
            return {
              id: row.sessionId,
              label: sessionLabel(row.sessionId),
              x: row.amount,
              y: row.linesKept.lines,
              color: slot === null ? other : agentColor(slot),
              annotation: outcomeLine(row),
              labelled: row === costliest || row === fullest,
            };
          })}
        />
      ); });
  const lists = <>
      {ends.map((group, index) => (
        <View key={group.id} style={styles.group}>
          <UsageWorkSectionTitle quiet caption={index === 0 && props.query.metric === 'cost' ? t('usage.board.work.worthCaption') : undefined}>
            {group.title}
          </UsageWorkSectionTitle>
          {rowsOf(group.id, group.title, group.rows, false)}
        </View>
      ))}
      {others.length > 0 ? (
        <View style={styles.group}>
          {lead.rows.length > 0 ? <>
            <UsageWorkSectionTitle quiet>{othersTitle}</UsageWorkSectionTitle>
            {rowsOf('sessions', othersTitle, lead.rows, noneLinked)}
          </> : null}
          <UsageShowAllRows
            label={`${t(`usage.widgets.${props.id}`)}: ${othersTitle}`} total={summary.sessions.length} hidden={lead.hidden}
            expanded={showAll} testID={`${props.testID}.sessions.more`}
            onToggle={() => setShowAll(current => !current)} />
        </View>
      ) : null}
  </>;
  return (
    <View style={styles.body} testID={`${props.testID}.value`}>
      {/* The card starts with its rows; its promise is the gallery's description (design clarity 1203 #30). */}
      <UsageWorkAutopsyBody {...props} workPresentation={workPresentation} testID={`${props.testID}.autopsy`} />
      {sideBySide ? <View style={styles.sides} testID={`${props.testID}.sides`}>
        <View style={styles.side}>{comparison}</View>
        <View style={[styles.side, styles.sideLists]}>{lists}</View>
      </View> : <>{comparison}{lists}</>}
      {/* Sessions this view has not counted yet follow the counted ones: Browse is the ledger's next step, not a
          label above its value (sweep 1110 #25). */}
      {outside}
      <UsageCoverageLine
        slice={props.slice}
        sources={['work']}
        onRetry={props.model.refresh}
        testID={`${props.testID}.coverage`}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: 14, minWidth: 0 },
  group: { gap: theme.space.s6 },
  sides: { flexDirection: 'row', gap: theme.space.s16, minWidth: 0 },
  side: { flex: 1, gap: 14, minWidth: 0 },
  // The page's own hairline between two halves, so the lists read as the second cell the lab gives them.
  sideLists: { paddingLeft: theme.space.s16, borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: theme.colors.border.default },
}));
