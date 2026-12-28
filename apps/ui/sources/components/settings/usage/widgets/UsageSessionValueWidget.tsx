import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import {
  formatHappierDataValue,
  HappierPressable,
  OutcomeScatter,
  RankedRows,
} from '@happier-dev/plugin-ui/presentation';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { usePageRowMetrics } from '@/components/ui/lists/useResolvedItemDensity';
import { useWidgetFrameBodyCaption } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { useUsageAgentColor, usageOtherColor, usageSeriesColor } from '../usageAccent';
import { useUnistyles } from 'react-native-unistyles';
import { t } from '@/text';
import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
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
import { partitionUsageWorkMoneyRows, projectUsageSessionValuePlots, readUsageWorkOutcomesEvidence, type UsageWorkSessionRow } from './usageWorkPresentation';
import { UsageOutsideSessions } from './UsageExternalSessionCandidates';
import { UsageWorkAutopsyBody } from './UsageWorkAutopsy';
import {
  UsageWorkMarks,
  UsageWorkSectionTitle,
  usageWorkLinksNotice,
  usageWorkSessionOutcomeLine,
} from './UsageWorkParts';

const SCATTER_MIN_WIDTH_PX = 360;
/** The scatter's identity slots (lab `kitcharts`): three Agents, everything else is Other. */
const SCATTER_AGENT_SLOTS = 3;

/**
 * "Which sessions were worth it": each session's amount beside the merged work it is exactly linked
 * to. It names evidence; it never scores quality, and an unlinked session is "no linked outcome yet",
 * never zero output or abandoned work.
 */
export function UsageSessionValueWidget(props: UsageBodyProps) {
  const theme = useUsagePluginTheme();
  const [expandedGroups, setExpandedGroups] = React.useState<readonly string[]>([]);
  const { theme: appTheme } = useUnistyles();
  const agentColor = useUsageAgentColor();
  const presentation = useWidgetPresentation();
  const rowMetrics = usePageRowMetrics('list');
  // The host page decides it is a Session's own page; a Session filter on the query does not (J-B58).
  const sessionPage = useUsageSessionPageHost() !== null;
  const viewerOwn = useUsageSessionRecipient(usageQuerySingleSession(props.query), props.serverId);
  const outside = <UsageOutsideSessions serverId={props.serverId} query={props.query} testID={`${props.testID}.outside`} />;
  const workPresentation = useUsageWork(props.slice, props.query, props.serverId);
  const { summary, format, datum, basisLabel, captioned, sessionLabel, navigateSession } = workPresentation;
  const merged = (row: UsageWorkSessionRow) =>
    row.outcomes.filter((outcome) => outcome.pullRequest.state === 'merged')
      .length;
  const linksRead = readUsageWorkOutcomesEvidence(props.slice, 'work') === 'observed';
  const outcomeLine = (row: UsageWorkSessionRow) =>
    linksRead || row.outcomes.length > 0 ? usageWorkSessionOutcomeLine(row) : undefined;
  const groups = summary && !props.query.session ? [
    {
      id: 'merged',
      title: t('usage.board.work.linkedMergedTitle'),
      rows: summary.sessions.filter((row) => merged(row) > 0),
    },
    {
      id: 'linked',
      title: t('usage.board.work.linkedOpenTitle'),
      rows: summary.sessions.filter(
        (row) => row.outcomes.length > 0 && merged(row) === 0,
      ),
    },
    {
      id: 'unlinked',
      title: t(linksRead ? 'usage.board.work.unlinkedTitle' : 'usage.board.work.funnelSessions'),
      rows: summary.sessions.filter((row) => row.outcomes.length === 0),
    },
  ].flatMap(group => partitionUsageWorkMoneyRows(group.rows, props.query.metric)
    .map(part => ({ ...group, ...part, key: `${group.id}:${part.key}`, scaleKey: part.key,
      lead: leadingUsageRows(part.rows, expandedGroups.includes(group.id)) }))) : [];
  const openSession = useUsageWorkSessionCommands(groups.flatMap(group => group.lead.rows), sessionLabel, navigateSession, props.serverId);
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
  // One bar scale for every group of one unit, so a small PR-linked Session never draws the full bar a far larger
  // unlinked one draws beneath it (r230 #82). Every row counts, shown or behind Show all, so expanding keeps the scale.
  const barScales = new Map<string, number>();
  for (const group of groups) for (const row of group.rows) if (row.amount !== null && Number.isFinite(row.amount))
    barScales.set(group.scaleKey, Math.max(barScales.get(group.scaleKey) ?? 0, row.amount));
  const width = presentation?.geometry?.width ?? 0;
  const showScatter =
    width >= SCATTER_MIN_WIDTH_PX &&
    presentation?.footprint.height !== 'compact';
  const accent = usageSeriesColor(appTheme, 0);
  const quiet = usageSeriesColor(appTheme, 5);
  const sectionStyle = {
    fontSize: rowMetrics.subtitle.fontSize,
    lineHeight: rowMetrics.subtitle.lineHeight,
  };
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
  return (
    <View style={styles.body} testID={`${props.testID}.value`}>
      {/* The card starts with its rows; its promise is the gallery's description (design clarity 1203 #30). */}
      <UsageWorkAutopsyBody {...props} workPresentation={workPresentation} testID={`${props.testID}.autopsy`} />
      {showScatter ? projectUsageSessionValuePlots(summary.sessions, props.query.metric).map(plot => {
        const usedSlots = slots.filter(agentId => plot.rows.some(row => slotOf(row) === agentId));
        const costliest = plot.rows[0];
        const mostMerged = plot.rows.reduce<(typeof plot.rows)[number] | undefined>(
          (best, row) => merged(row) > (best ? merged(best) : 0) ? row : best, undefined);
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
          yLabel={t('usage.board.work.yMerged')}
          unknownLabel={linksRead ? t('usage.board.work.noOutcome') : format(null)}
          size="full"
          formatX={value => captioned(value, plot.moneyBasis)}
          formatY={count => t('usage.board.work.mergedCount', { count })}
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
          xGuides={
            plot.medianAmount === null
              ? undefined
              : [{ id: 'median', value: plot.medianAmount, label: t('usage.board.work.medianSession') }]
          }
          points={plot.rows.map((row) => {
            const slot = slotOf(row);
            return {
              id: row.sessionId,
              label: sessionLabel(row.sessionId),
              x: row.amount,
              // A witnessed open outcome is zero merged. An unread link set cannot establish a zero.
              y: linksRead || row.outcomes.length > 0 ? merged(row) : null,
              color: slot === null ? other : agentColor(slot),
              annotation: outcomeLine(row),
              labelled: row === costliest || row === mostMerged,
            };
          })}
        />
      ); }) : null}
      {groups.map((group, index) => {
        // A caveat every row shares is said once under the group title.
        const notes = group.rows.map(row => [outcomeLine(row)].filter(Boolean) as string[]);
        const shared = (notes[0] ?? []).filter(note => notes.every(rowNotes => rowNotes.includes(note)));
        // The group title may already be that caveat ("No linked outcome yet"); it is not said twice.
        const said = [...shared.filter(note => note.toLocaleLowerCase() !== group.title.toLocaleLowerCase())];
        const { lead } = group;
        return (
        <View key={group.key} style={styles.group}>
          <UsageWorkSectionTitle quiet>{group.title}</UsageWorkSectionTitle>
          {said.length ? <Text style={[styles.note, sectionStyle]}>{said.join(' · ')}</Text> : null}
          <RankedRows
            theme={theme}
            label={group.title}
            size="tile"
            valueFormatter={value => captioned(value, group.moneyBasis)}
            basis={basisLabel(group.moneyBasis)}
            unknownLabel={format(null)}
            testID={`${props.testID}.${group.id}`}
            leads={Object.fromEntries(
              lead.rows.map((row): [string, React.ReactNode] => [
                row.sessionId,
                <UsageWorkMarks
                  agentIds={row.agentIds}
                  providers={row.providers}
                  serverId={props.serverId}
                  testID={props.testID}
                />,
              ]),
            )}
            barAppearance={{
              fillOpacity: group.id === 'unlinked' ? 0.35 : undefined,
            }}
            barScale={barScales.get(group.scaleKey)}
            rows={lead.rows
              .map((row) => ({
                id: row.sessionId,
                label: sessionLabel(row.sessionId),
                value: row.amount,
                color: group.id === 'unlinked' ? quiet : accent,
                annotation: [outcomeLine(row)]
                  .filter((note): note is string => Boolean(note) && !shared.includes(note!))
                  .join(' · ') || undefined,
              }))}
            rowDatums={lead.rows.map(row => datum(sessionLabel(row.sessionId), row.amount, group.moneyBasis))}
            renderIdentity={(row, visual) => (
              <HappierPressable
                accessibilityRole="button"
                testID={`${props.testID}.open.${row.id}`}
                accessibilityLabel={t('usage.board.work.openSession', {
                  title: row.label,
                })}
                onPress={() => openSession(row.id)}
              >
                {visual}
              </HappierPressable>
            )}
          />
          <UsageShowAllRows
            label={`${t(`usage.widgets.${props.id}`)}: ${group.title}`} total={group.rows.length} hidden={lead.hidden}
            expanded={expandedGroups.includes(group.id)} testID={`${props.testID}.${group.id}.more`}
            onToggle={() => setExpandedGroups(current => current.includes(group.id)
              ? current.filter(id => id !== group.id) : [...current, group.id])} />
        </View>
        );
      })}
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
  note: { ...Typography.default(), color: theme.colors.text.tertiary },
}));
