import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import { ChartDatum, HappierDataRows, HappierDataTable, HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { usePageRowMetrics } from '@/components/ui/lists/useResolvedItemDensity';
import { useDeviceType } from '@/utils/platform/responsive';
import { useWidgetFrameBodyCaption, useWidgetFrameBodyIdentity } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { t } from '@/text';
import { fadeThemeColor } from '@/theme/parseThemeColor';
import { usageAmountBarFill } from '../usageAccent';
import { useUsageDrill, type UsageDrill } from '../usageDrill';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { usageCostKindPhrase } from '../usageCostPresentation';
import { formatUsageCostShort } from '@/utils/format/usageNumbers';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { usageAgentTitle } from '@/sync/domains/usage/usageLabels';
import {
  UsageBodyInsufficient,
  UsageCoverageLine,
  UsageShowAllRows,
  leadingUsageRows,
  useUsagePluginTheme,
  type UsageBodyProps,
  joinUsageCaption, useUsageCardCaptionFacts,
} from './usageBodyKit';
import { useUsageWork } from './useUsageWork';
import { UsageWorkFlowBody } from './UsageWorkFlowBody';
import { USAGE_WORK_FLOW_STYLE_NAME } from './usageRhythmStyle';
import { useUsageWidgetPageHasCoverageDetail } from './usageWidgetBatch';
import { usageWorkProviderIdentities, usageWorkProviderNames } from './UsageWorkProviderMark';
import { readUsageWorkPullRequestState, usageWorkAmountPer } from './usageWorkPresentation';
import type {
  UsageWorkBranchRow,
  UsageWorkIdentities,
  UsageWorkProjectRow,
} from './usageWorkPresentation';
import {
  UsageWorkDisclosure,
  UsageWorkMarks,
  UsageWorkRowLead,
  UsageWorkSectionTitle,
  UsageWorkSessionRows,
  UsageWorkUnpriced,
  UsageWorkUnread,
  usageWorkAllocationReasonLabel,
  usageWorkBranchIdentity,
  usageWorkBranchName,
  usageWorkNotCommittedTag,
  usageWorkPullRequestColor,
  usageWorkPullRequestState,
  usageWorkPullRequestTag,
  usageWorkPullRequestTitle,
  usageWorkPullRequestTitleParts,
  usageWorkShortCommit,
  usageWorkLinksNotice,
  usageWorkLinksReadAt,
  usageWorkPageReadLabel,
  usageWorkRetainedChangeLine,
  useUsageWorkDisclosures,
} from './UsageWorkParts';

/** The ledger tables' bars stand against their amounts (lab d2work). */
const AMOUNT_BAR = { fromFigure: true } as const;

/** How strongly the danger ink colours the bar of a branch closed without a merge (lab d2work). */
const CLOSED_BAR_SHARE = 0.55;

/** A card too narrow for columns: a compact footprint, or a measured width under a phone's. */
const isCompactFootprint = (presentation: ReturnType<typeof useWidgetPresentation>) => presentation?.footprint.width === 'half'
  || presentation?.footprint.width === 'compact' || (presentation?.geometry?.width ?? Number.POSITIVE_INFINITY) < 420;

/** One body per widget: its Style own-input picks the encoding of the same sums. A phone or a narrow card keeps the rows. */
export function UsageProjectLedgerWidget(props: UsageBodyProps) {
  const flow = props.presentation?.style === 'workFlow';
  const presentation = useWidgetPresentation();
  const phone = useDeviceType() === 'phone';
  useWidgetFrameBodyIdentity(React.useMemo(() => flow ? { title: t(USAGE_WORK_FLOW_STYLE_NAME) } : null, [flow]));
  return flow && !phone && !isCompactFootprint(presentation) ? <UsageWorkFlowBody {...props} /> : <UsageProjectLedgerRows {...props} />;
}

/**
 * Projects by what their spend bought. A project opens in place into its linked PRs, its witnessed
 * branches and every Session; the closing lines state that linked plus not linked is the total.
 */
function UsageProjectLedgerRows(props: UsageBodyProps) {
  const theme = useUsagePluginTheme();
  const { theme: appTheme } = useUnistyles();
  const presentation = useWidgetPresentation();
  const phone = useDeviceType() === 'phone';
  const rowMetrics = usePageRowMetrics('list');
  const { summary, format, formatExact, cell, datum, basisCaption, projectLabel, projectPlace, machinePlace, sessionLabel, navigateSession } = useUsageWork(
    props.slice,
    props.query,
    props.serverId,
    { captionsBasis: true, shortMoney: true },
  );
  const drill = useUsageDrill(props.query);
  const pageHasDetail = useUsageWidgetPageHasCoverageDetail();
  const [showAllProjects, setShowAllProjects] = React.useState(false);
  // A Project or branch can hold hundreds of PRs and branches: each detail list leads with its largest and folds the
  // rest behind the same "Show all · n" as the ledger (acceptance r224 #48). Keyed by the list's testID.
  const [openLists, setOpenLists] = React.useState<ReadonlySet<string>>(() => new Set());
  const toggleList = (key: string) => setOpenLists(current => {
    const next = new Set(current);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const listMore = (key: string, label: string, total: number, hidden: number) => (
    <UsageShowAllRows label={label} total={total} hidden={hidden} expanded={openLists.has(key)}
      onToggle={() => toggleList(key)} testID={`${key}.more`} />
  );
  const disclosures = useUsageWorkDisclosures([
    ...leadingUsageRows(summary?.projects ?? [], showAllProjects).rows.map(row => ({
      id: `project:${row.projectKey ?? ''}`,
      title: [projectLabel(row.projectKey), projectPlace(row.projectKey)].filter(Boolean).join(' · '),
    })),
    ...(summary?.branches ?? []).map(row => ({ id: `branch:${row.branch.key}`, title: usageWorkBranchName(row.branch.branch.ref) })),
  ]);
  const { period } = useUsageCardCaptionFacts(props.query);
  useWidgetFrameBodyCaption(joinUsageCaption(period, t('usage.board.work.ledgerCaption'), basisCaption));
  const compact = isCompactFootprint(presentation);
  // Work links not read whole: still reading, settled with some Sessions unread, or failed (one decision, one wording).
  const linksNotice = usageWorkLinksNotice(props.slice, pageHasDetail);
  const linksReadAt = usageWorkLinksReadAt(props.slice);
  const pageState = pageHasDetail && (linksNotice.state === 'partial' || linksNotice.state === 'unavailable')
    ? usageWorkPageReadLabel(summary ? 'partial' : linksNotice.state) : null;
  if (!summary) return <UsageWorkUnread {...props} />;
  if (summary.projects.length === 0)
    return (
      <UsageBodyInsufficient
        testID={`${props.testID}.empty`}
        title={t('usage.board.work.emptyTitle')}
        reason={t('usage.board.work.emptyReason')}
      />
    );
  const density = compact ? 'compact' : 'comfortable';
  const projectMarks = (row: UsageWorkProjectRow) => (
    <UsageWorkMarks fitWidth agentIds={row.agentIds} providers={row.providers} serverId={props.serverId} testID={props.testID} />
  );
  // The amount alone in the figure column; a basis that differs from the whole's is said on the row's quiet line.
  const sameCurrency = (moneyBasis: UsageWorkProjectRow['moneyBasis']) => props.query.metric === 'cost' && moneyBasis !== null
    && summary.moneyBasis !== null && summary.moneyBasis !== undefined && moneyBasis.currency === summary.moneyBasis.currency;
  const compactCell = (value: number | null, moneyBasis: UsageWorkProjectRow['moneyBasis']) =>
    value !== null && sameCurrency(moneyBasis) ? value : cell(value, moneyBasis);
  const compactBasis = (value: number | null, moneyBasis: UsageWorkProjectRow['moneyBasis']) =>
    value !== null && sameCurrency(moneyBasis) && moneyBasis!.kind !== summary.moneyBasis!.kind ? usageCostKindPhrase(moneyBasis!.kind) : null;
  const compactFormat = (value: number) => props.query.metric === 'cost' && summary.moneyBasis
    ? formatUsageCostShort(value, summary.moneyBasis.currency) : format(value);
  const metricLabel = props.query.metric === 'cost' ? t('usage.cost') : t('usage.tokens');
  // The tables end in what the work was worth (lab d2work); tokens keep their own word.
  const worthLabel = props.query.metric === 'cost' ? t('usage.board.work.worthColumn') : metricLabel;
  // Usage with no Session behind it is said for what it is; "0 sessions" reads as a contradiction beside its amount.
  const sessionsLine = (count: number) => count === 0 ? t('usage.board.work.noSessionLine') : t('usage.board.work.sessionCount', { count });
  // A shared Project name keeps its place on the row's second line; the one-string form serves labels that have no second line.
  const projectTestID = (row: UsageWorkProjectRow) => `${props.testID}.project.${row.projectKey ?? 'none'}`;
  const projectWhere = (projectKey: string | null) => [projectLabel(projectKey), projectPlace(projectKey)].filter(Boolean).join(' · ');
  // A table names the computer beside a Project only where two rows would otherwise read the same; the opened row says it always.
  const repeats = (looks: readonly string[]) => new Set(looks.filter((look, index) => looks.indexOf(look) !== index));
  const repeatedProjects = repeats(summary.projects.map(row => projectLabel(row.projectKey)));
  const branchLook = (row: UsageWorkBranchRow) => [usageWorkBranchName(row.branch.branch.ref), ...row.projectKeys.map(projectLabel)].join('\u0000');
  const repeatedBranches = repeats(summary.branches.map(branchLook));
  // Dollars name themselves in a column's head ("$ / session"); another currency, a mix of them or tokens is said in words.
  const dollars = props.query.metric === 'cost' && summary.moneyBasis?.currency === 'USD';
  const caption = {
    fontSize: rowMetrics.subtitle.fontSize,
    lineHeight: rowMetrics.subtitle.lineHeight,
  };
  const title = {
    fontSize: rowMetrics.title.fontSize,
    lineHeight: rowMetrics.title.lineHeight,
  };
  // The PR qualifier is said once for the band: rows carry PR facts only when some project has one.
  const anyLinked = summary.projects.some((row) => row.outcomes.length > 0);
  const allocationRead = linksNotice.state === 'observed';
  const noneLinked = !anyLinked && summary.allocated === 0 && summary.total !== null && summary.total > 0;
  // The Usage page owns progress for its shared Work reads. The ledger still owns off-page progress and the settled result.
  const linksStatus = pageHasDetail && linksNotice.state === 'reading' ? null
    : pageState ?? [linksNotice.title, linksNotice.cause, linksReadAt].filter(Boolean).join(' · ');
  const allocationStatus = !allocationRead ? linksStatus
    : noneLinked ? [t('usage.board.work.noneLinked'), linksNotice.cause, linksReadAt].filter(Boolean).join(' · ') : null;
  // One project's row already is the total, and the page header already says this read state: nothing is left to draw under
  // the row, so no rule or line either (VISUAL-344 D2). The spoken total still carries the state.
  // Any total says no state the page header already says ("All projects · Partial" under "As of … · Partial", USAGE 346 D6).
  const stateSaidAbove = allocationStatus !== null && allocationStatus === pageState;
  const totalSaidAbove = summary.projects.length === 1 && stateSaidAbove;
  const lead = leadingUsageRows(summary.projects, showAllProjects);
  const projects = lead.rows;
  const linkedColumns = anyLinked && allocationRead;
  // The table needs the declared room of a full-width placement, decided before the first paint (a phone never draws
  // it); an unplaced body and every narrower card keep the rows.
  const table = !compact && !phone && presentation?.footprint.width === 'full';
  const ProjectCollection = table ? HappierDataTable : HappierDataRows;
  // The rows say the part in words on their quiet line; in the table the opened project says both parts.
  const notLinkedCell = (row: UsageWorkProjectRow) => row.unallocated === null || row.unallocated > 0
    ? t('usage.board.work.notLinkedPart', { amount: format(row.unallocated, row.unallocatedBasis) }) : '';
  // What one merged PR took of a project, or of the whole (lab d2work "$ / merged PR"): nothing merged has no figure.
  const mergedIn = (rows: readonly UsageWorkProjectRow[]) => new Set(rows.flatMap(row => row.outcomes
    .filter(outcome => outcome.outcome.pullRequest.state === 'merged').map(outcome => outcome.key))).size;
  const perMergedCell = (amount: number | null, moneyBasis: UsageWorkProjectRow['moneyBasis'], merged: number) => {
    const each = usageWorkAmountPer(amount, merged);
    return each === null ? '—' : format(each, moneyBasis);
  };
  const combineDatums = (label: string, values: readonly ReturnType<typeof datum>[]) => {
    const details = values.filter(value => value !== null);
    return details.length === 0 ? null : { label, value: details.map(value => `${value.label}: ${value.value}`).join(' · '),
      subtitle: details.map(value => value.subtitle).filter(Boolean).join(' · ') };
  };
  const branchDatum = (row: UsageWorkBranchRow) => combineDatums(usageWorkBranchName(row.branch.branch.ref), [
    datum(metricLabel, row.amount, row.moneyBasis),
    row.sessions.length < 2 ? null : datum(t('usage.board.work.perSession', { amount: '' }), row.perSession, row.moneyBasis),
  ]);
  const conservationDatum = combineDatums(t('usage.board.work.allProjects'), [
    datum(t('usage.board.work.allProjects'), summary.total),
  ]);
  const withConservationDetail = (visual: React.ReactNode) => conservationDatum
    ? <ChartDatum datum={conservationDatum} testID={`${props.testID}.conservation.detail`}>{visual}</ChartDatum> : visual;
  const sessionRows = (parts: UsageWorkProjectRow['sessions'], testID: string) => (
    <UsageWorkSessionRows
      title={t('usage.board.work.funnelSessions')}
      outcomesRead={allocationRead}
      parts={parts}
      summary={summary}
      format={format}
      cell={cell}
      datum={datum}
      sessionLabel={sessionLabel}
      navigateSession={navigateSession}
      serverId={props.serverId}
      testID={testID}
    />
  );
  // Where a branch ran is where its own Sessions did: two checkouts of one Project can hold a branch of the same name.
  const machinesOf = new Map(summary.sessions.map(session => [session.sessionId, session.machineIds]));
  const branchWhere = (row: UsageWorkBranchRow) => [row.projectKeys.map(projectLabel).join(', '),
    machinePlace(row.sessionIds.flatMap(id => machinesOf.get(id) ?? []))].filter(Boolean).join(' · ');
  const branchProjects = (row: UsageWorkBranchRow) => repeatedBranches.has(branchLook(row)) ? branchWhere(row) : row.projectKeys.map(projectLabel).join(', ');
  const branchHead = (row: UsageWorkBranchRow) =>
    `${t('usage.board.work.commit')} ${usageWorkShortCommit(row.branch.branch.headSha)}`;
  const branchPullRequests = (row: UsageWorkBranchRow) => row.linkedPullRequests.map(usageWorkPullRequestTitle).join(' · ')
    || (allocationRead ? t('usage.board.work.noOutcome') : '');
  // The branch's name, and what its one pull request calls the work (lab d2work "**relay-retry** Retry on 503").
  const branchTitle = (row: UsageWorkBranchRow) => ({ strong: usageWorkBranchName(row.branch.branch.ref),
    ...(row.linkedPullRequests.length === 1 ? { after: row.linkedPullRequests[0]!.title } : {}) });
  // The numbers alone; the titles open with the row. No link says so only once the links are read.
  const branchNumbers = (row: UsageWorkBranchRow) => row.linkedPullRequests
    .map(pullRequest => pullRequest.number ? `#${pullRequest.number}` : pullRequest.title).join(' · ');
  // Rows (lab d2work-P): project · sessions · what each took · its state. Inside a Project the number stands for the project.
  // The commit, the change it kept and the full titles open with the branch's own row.
  const branchCells = (row: UsageWorkBranchRow, inProject: boolean) => [
    usageWorkBranchName(row.branch.branch.ref),
    cell(row.amount, row.moneyBasis),
    inProject ? '' : branchProjects(row),
    sessionsLine(row.sessions.length),
    inProject || row.perSession === null || row.sessions.length < 2 ? ''
      : t('usage.board.work.boughtEach', { count: row.sessions.length, amount: format(row.perSession, row.moneyBasis) }),
    inProject ? branchNumbers(row) : '',
  ];
  const projectTitle = (row: UsageWorkProjectRow) => repeatedProjects.has(projectLabel(row.projectKey)) ? projectWhere(row.projectKey) : projectLabel(row.projectKey);
  const perSessionLabel = t(dollars ? 'usage.board.work.perSessionMoneyColumn' : 'usage.board.work.perSessionColumn');
  const branchColumns = [
    { label: t('usage.board.work.branchColumn') },
    { label: metricLabel, proportion: true },
    { label: t('usage.board.work.projectColumn') },
    { label: t('usage.board.work.sessionsColumn') },
    { label: perSessionLabel },
    { label: t('usage.board.work.prColumn') },
  ];
  const branchTableColumns = [
    { label: t('usage.board.work.branchColumn') },
    { label: t('usage.board.work.projectColumn'), priority: 'secondary' as const },
    { label: t('usage.board.work.agentsColumn'), marks: true },
    { label: t('usage.board.work.sessionsColumn'), quiet: true },
    { label: perSessionLabel, trailing: true },
    { label: t('usage.board.work.prColumn'), tag: true, trailing: true },
    { label: t('usage.board.work.linesKept'), trailing: true, quiet: true },
    { label: worthLabel, proportion: true, quiet: false },
  ];
  // The lines a branch added and still has, as one number; its removals and the commits compared open with the row. Several
  // comparisons have no one number, so they are all said.
  const branchKept = (row: UsageWorkBranchRow) => {
    const atHead = row.retainedChanges.filter(change => change.targetSha === row.branch.branch.headSha);
    const kept = row.retainedChanges.length === 1 ? row.retainedChanges[0]! : atHead.length === 1 ? atHead[0]! : null;
    if (!kept) return usageWorkRetainedChangeLine(row.retainedChanges, row.branch.branch.headSha);
    return kept.status === 'partial' ? `${formatWithCachedNumberFormatter(kept.addedLines)} · ${t('usage.board.work.linesKeptPartial')}` : kept.addedLines;
  };
  const branchTableCells = (row: UsageWorkBranchRow) => [
    usageWorkBranchName(row.branch.branch.ref),
    branchProjects(row),
    identityNames(row),
    row.sessions.length,
    row.perSession === null ? '' : format(row.perSession, row.moneyBasis),
    branchNumbers(row) || (allocationRead && !notCommitted(row) ? '—' : ''),
    branchKept(row),
    cell(row.amount, row.moneyBasis),
  ];
  // A pull request's state leads. Without one the branch says that its checkout holds changes nobody has committed (lab d2work).
  const uncommitted = new Set(summary.uncommittedBranches.map(usageWorkBranchIdentity));
  const notCommitted = (row: UsageWorkBranchRow) => row.linkedPullRequests.length === 0 && uncommitted.has(usageWorkBranchIdentity(row.branch));
  // Several PRs in different states have no one state: their row's detail says each.
  const branchTag = (row: UsageWorkBranchRow) => {
    const first = row.linkedPullRequests[0];
    if (notCommitted(row)) return usageWorkNotCommittedTag();
    return !first || row.linkedPullRequests.some(pullRequest => readUsageWorkPullRequestState(pullRequest) !== readUsageWorkPullRequestState(first))
      ? undefined : usageWorkPullRequestTag(first);
  };
  // Details name the full set witnessed for their own row, independently of the fitted strip: one name per identity
  // (identity decides, never the label), the same in the visible line and the spoken label (review J-B31).
  const identityNames = (row: UsageWorkIdentities) => {
    const agents = row.agentIds.map(id => usageAgentTitle(id));
    return [...agents, ...usageWorkProviderNames(usageWorkProviderIdentities(row.providers), props.serverId, agents)].join(' · ');
  };
  const identityLine = (row: UsageWorkIdentities, testID: string) => {
    const names = identityNames(row);
    return names ? <Text style={[styles.reasonLabel, caption]} testID={`${testID}.identities`}>{names}</Text> : null;
  };
  const withIdentityDatum = (
    row: UsageWorkIdentities & Pick<UsageWorkProjectRow, 'amount' | 'moneyBasis'>,
    label: string,
    exact: ReturnType<typeof datum>,
  ) => {
    const names = identityNames(row);
    if (!names) return exact;
    const value = exact?.value ?? format(row.amount, row.moneyBasis);
    return {
      label,
      value,
      subtitle: [exact?.subtitle, names].filter(Boolean).join(' · '),
      accessibilityLabel: `${label}: ${value} · ${names}`,
    };
  };
  const projectBranches = (row: UsageWorkProjectRow) =>
    leadingUsageRows(row.branches, openLists.has(`${projectTestID(row)}.branches`));
  // What of this project went into PRs, what did not and why (acceptance r224: the parts add back to the row's amount).
  const linkedParts = (row: UsageWorkProjectRow, testID: string) => !linkedColumns ? null : (
    <View style={styles.parts} testID={`${testID}.linked`}>
      {[{ key: 'linked', label: t('usage.board.work.linkedToPrs'), amount: row.allocated, moneyBasis: row.allocatedBasis, reason: false },
        { key: 'unlinked', label: t('usage.board.work.notLinked'), amount: row.unallocated, moneyBasis: row.unallocatedBasis, reason: false },
        ...row.unallocatedReasons.map(part => ({ key: part.reason, label: usageWorkAllocationReasonLabel(part.reason),
          amount: part.amount, moneyBasis: part.moneyBasis, reason: true }))].map(part => (
        <View key={part.key} style={[styles.line, part.reason ? styles.reason : null]}>
          <Text style={[part.reason ? styles.reasonLabel : styles.partLabel, caption]}>{part.label}</Text>
          <Text style={[part.reason ? styles.reasonValue : styles.partValue, caption]}>{formatExact(part.amount, part.moneyBasis)}</Text>
        </View>
      ))}
      {/* The links' own as-of (J-A35): a usage event does not reread them, so they can be older than the amounts. */}
      {linksReadAt ? <Text style={[styles.reasonLabel, caption]}>{`${linksReadAt.charAt(0).toLocaleUpperCase()}${linksReadAt.slice(1)}`}</Text> : null}
    </View>
  );
  const projectDetail = (row: UsageWorkProjectRow, testID: string) => {
    const prs = leadingUsageRows(row.outcomes, openLists.has(`${testID}.prs`));
    const branches = projectBranches(row);
    return <>
      {/* In the table the branches are the rows right above this. */}
      {table && row.branches.length > 0
        ? listMore(`${testID}.branches`, t('usage.board.work.branches'), row.branches.length, branches.hidden) : null}
      {row.projectKey !== null && drill.available('projects') ? (
        <UsageProjectFilterButton drill={drill} projectKey={row.projectKey} projectName={projectWhere(row.projectKey)}
          caption={caption} testID={`${testID}.filter`} />
      ) : null}
      {table && projectPlace(row.projectKey) ? <Text style={[styles.reasonLabel, caption]} testID={`${testID}.place`}>{projectPlace(row.projectKey)}</Text> : null}
      {identityLine(row, testID)}
      {linkedParts(row, testID)}
      {row.outcomes.length > 0 ? (
        <View style={styles.group}>
          <UsageWorkSectionTitle quiet>{t('usage.board.work.linkedPrs')}</UsageWorkSectionTitle>
          <HappierDataRows
            theme={theme}
            label={t('usage.board.work.linkedPrs')}
            testID={`${testID}.prs`}
            density="compact"
            showProportionShares={false}
            valueFormatter={format}
            rowIds={prs.rows.map((outcome) => outcome.key)}
            rowTitles={prs.rows.map((outcome) => usageWorkPullRequestTitleParts(outcome.outcome.pullRequest))}
            rowLeads={prs.rows.map((outcome) => (
              <UsageWorkRowLead
                icon="git-pull-request"
                color={usageWorkPullRequestColor(appTheme.colors, outcome.outcome.pullRequest)}
              />
            ))}
            rowTrails={prs.rows.map((outcome) => (
              <UsageWorkMarks fitWidth
                agentIds={outcome.agentIds}
                providers={outcome.providers}
                serverId={props.serverId}
              />
            ))}
            columns={[
              { label: t('usage.board.work.prLabel') },
              { label: metricLabel, proportion: true },
              { label: t('usage.board.work.funnelSessions') },
            ]}
            rows={prs.rows.map((outcome) => [
              usageWorkPullRequestTitle(outcome.outcome.pullRequest),
              cell(outcome.amount, outcome.moneyBasis),
              t('usage.board.work.prLine', {
                sessions: outcome.sessions.length,
                state: usageWorkPullRequestState(outcome.outcome.pullRequest),
              }),
            ])}
            rowDatums={prs.rows.map(outcome => {
              const label = usageWorkPullRequestTitle(outcome.outcome.pullRequest);
              return withIdentityDatum(outcome, label, datum(label, outcome.amount, outcome.moneyBasis));
            })}
          />
          {listMore(`${testID}.prs`, t('usage.board.work.linkedPrs'), row.outcomes.length, prs.hidden)}
        </View>
      ) : null}
      {row.branches.length > 0 && !table ? (
        <View style={styles.group}>
          <UsageWorkSectionTitle quiet>{t('usage.board.work.branches')}</UsageWorkSectionTitle>
          <HappierDataRows
            theme={theme}
            label={t('usage.board.work.branches')}
            testID={`${testID}.branches`}
            density="compact"
            showProportionShares={false}
            valueFormatter={format}
            rowIds={branches.rows.map((branch) => branch.branch.key)}
            rowTitles={branches.rows.map(row => ({ strong: usageWorkBranchName(row.branch.branch.ref) }))}
            barless
            rowTags={branches.rows.map(branchTag)}
            rowLeads={branches.rows.map(() => (
              <UsageWorkRowLead icon="git-branch" />
            ))}
            rowTrails={branches.rows.map((branch) => (
              <UsageWorkMarks fitWidth
                agentIds={branch.agentIds}
                providers={branch.providers}
                serverId={props.serverId}
              />
            ))}
            columns={branchColumns}
            rows={branches.rows.map((branch) => branchCells(branch, true))}
            rowDatums={branches.rows.map(branch =>
              withIdentityDatum(branch, usageWorkBranchName(branch.branch.branch.ref), branchDatum(branch)))}
          />
          {listMore(`${testID}.branches`, t('usage.board.work.branches'), row.branches.length, branches.hidden)}
        </View>
      ) : null}
      {sessionRows(row.sessions, `${testID}.session`)}
    </>;
  };
  const isOpen = (row: UsageWorkProjectRow) => disclosures.isOpen(`project:${row.projectKey ?? ''}`);
  // An open project continues the table's own columns with its branches (lab d2work); its other details open under them.
  const ledgerRows = projects.flatMap((project): readonly Readonly<{ project: UsageWorkProjectRow; branch?: UsageWorkBranchRow; last: boolean }>[] => {
    const branches = table && isOpen(project) ? projectBranches(project).rows : [];
    return [{ project, last: branches.length === 0 },
      ...branches.map((branch, index) => ({ project, branch, last: index === branches.length - 1 }))];
  });
  // A branch's PR number stands under Merged PRs and its state under what one merged PR took; without that column both share one.
  const projectBranchCells = (row: UsageWorkBranchRow) => [
    usageWorkBranchName(row.branch.branch.ref),
    identityNames(row),
    row.sessions.length,
    ...(anyLinked ? [branchNumbers(row) || (allocationRead && (linkedColumns || !notCommitted(row)) ? '—' : '')] : []),
    ...(linkedColumns ? [''] : []),
    cell(row.amount, row.moneyBasis),
  ];
  return (
    <View style={styles.body} testID={`${props.testID}.ledger`}>
      {/* A wide card is the ledger table (lab d2work): one column per fact, the amount and its bar at the end. A
          narrow card keeps the ranked rows with the facts on each row's quiet line (lab d2work-P). Both are the shared
          collection owner with the same identity, disclosure and detail props. */}
      <ProjectCollection
        theme={theme}
        label={t('usage.board.work.ledgerLabel')}
        testID={`${props.testID}.projects`}
        density={density}
        valueFormatter={compact ? compactFormat : format}
        showProportionShares={false}
        rowIds={ledgerRows.map(({ project, branch }) => `${project.projectKey ?? '\u0000none'}${branch ? `\u0000${branch.branch.key}` : ''}`)}
        subRows={ledgerRows.map(({ branch }) => branch !== undefined)}
        proportionColors={ledgerRows.map(() => usageAmountBarFill(appTheme))}
        proportionAppearance={AMOUNT_BAR}
        rowTitles={ledgerRows.map(({ project, branch }) => branch ? branchTitle(branch)
          : { strong: table ? projectTitle(project) : projectLabel(project.projectKey) })}
        rowTags={ledgerRows.map(({ branch }) => branch ? branchTag(branch) : undefined)}
        // A narrow card's row is one line, name and who worked on it, then the facts beneath; the row itself opens its
        // detail, so it carries no caret (lab d2work-P). The table keeps the caret beside its name.
        rowLeads={ledgerRows.map(({ project, branch }) => branch ? <UsageWorkRowLead icon="git-branch" /> : (
          <UsageWorkRowLead
            expanded={compact ? undefined : isOpen(project)}
            icon="folder"
          />
        ))}
        rowTrails={ledgerRows.map(({ project, branch }) => branch ? <UsageWorkMarks fitWidth agentIds={branch.agentIds}
          providers={branch.providers} serverId={props.serverId} /> : projectMarks(project))}
        columns={!table ? [
          { label: t('usage.board.work.allProjects') },
          { label: metricLabel, proportion: true },
          { label: t('usage.board.work.funnelSessions') },
          ...(linkedColumns ? [{ label: t('usage.board.work.notLinked') }] : []),
        ] : [
          { label: t('usage.board.work.projectColumn') },
          { label: t('usage.board.work.agentsUsedColumn'), marks: true },
          { label: t('usage.board.work.sessionsColumn'), quiet: true },
          ...(anyLinked ? [{ label: t('usage.board.page.mergedPrs'), quiet: true, trailing: true, tag: !linkedColumns }] : []),
          ...(linkedColumns ? [{ label: t(dollars ? 'usage.board.work.perMergedPrMoneyColumn' : 'usage.board.page.perMergedPr'), trailing: true, quiet: false, tag: true }] : []),
          { label: worthLabel, proportion: true, quiet: false },
        ]}
        rows={ledgerRows.map(({ project: row, branch }) => branch ? projectBranchCells(branch) : !table ? [
          projectLabel(row.projectKey),
          compact ? compactCell(row.amount, row.moneyBasis) : cell(row.amount, row.moneyBasis),
          [(allocationRead && anyLinked) || row.outcomes.length > 0
            ? t('usage.board.work.ledgerRowLine', { sessions: row.sessionIds.length, prs: row.outcomes.length })
            : sessionsLine(row.sessionIds.length), compact ? compactBasis(row.amount, row.moneyBasis) : null,
            // Token totals added up from their parts are said once, by the total below, never on a row (USAGE-ACCEPT 1121 #13).
            projectPlace(row.projectKey)].filter(Boolean).join(' · '),
          // Unread links leave each row's unlinked part unknown: the total says so once (acceptance 1122 #57).
          ...(linkedColumns ? [notLinkedCell(row)] : []),
        ] : [
          projectTitle(row),
          identityNames(row),
          row.sessionIds.length,
          ...(anyLinked ? [allocationRead || row.outcomes.length > 0 ? mergedIn([row]) : '—'] : []),
          ...(linkedColumns ? [perMergedCell(row.amount, row.moneyBasis, mergedIn([row]))] : []),
          cell(row.amount, row.moneyBasis),
        ])}
        totalRow={table ? [
          // An unread or partly read set of links is said in the total's own row, never alone under it (78 N11).
          allocationStatus && !stateSaidAbove ? `${t('usage.board.work.allProjects')} · ${allocationStatus}` : t('usage.board.work.allProjects'),
          '',
          new Set(summary.projects.flatMap((row) => row.sessionIds)).size,
          ...(anyLinked ? [mergedIn(summary.projects)] : []),
          ...(linkedColumns ? [perMergedCell(summary.total, summary.moneyBasis ?? null, mergedIn(summary.projects))] : []),
          cell(summary.total, summary.moneyBasis ?? null),
        ] : undefined}
        rowDatums={ledgerRows.map(({ project: row, branch }) => branch
          ? withIdentityDatum(branch, usageWorkBranchName(branch.branch.branch.ref), branchDatum(branch)) : combineDatums(projectWhere(row.projectKey), [
          datum(metricLabel, row.amount, row.moneyBasis),
          allocationRead && anyLinked ? datum(t('usage.board.work.notLinked'), row.unallocated, row.unallocatedBasis) : null,
        ]))}
        renderIdentity={(_cells, visual, index, rowLabel) => {
          const { project: row, branch } = ledgerRows[index]!;
          // The branch's own row, with its commit and Sessions, stands in Branches below.
          if (branch) return visual;
          const id = `project:${row.projectKey ?? ''}`;
          return <HappierPressable accessibilityLabel={rowLabel ?? projectWhere(row.projectKey)} expanded={disclosures.isOpen(id)}
            testID={`${props.testID}.project.${row.projectKey ?? 'none'}.toggle`} onPress={() => disclosures.toggle(id)}>
            {visual}
          </HappierPressable>;
        }}
        renderRow={(_cells, visual, index) => {
          const { project: row, branch, last } = ledgerRows[index]!;
          if (branch && !last) return visual;
          const testID = projectTestID(row);
          return (
            // The project's own row keeps this wrapper while its branches take the detail over, so opening it never remounts
            // the row under the pointer or the focus.
            <UsageWorkDisclosure
              expanded={last && isOpen(row)}
              testID={testID}
              detail={() => projectDetail(row, testID)}
            >
              {visual}
            </UsageWorkDisclosure>
          );
        }}
      />
      <UsageShowAllRows
        label={t('usage.board.work.ledgerLabel')}
        total={summary.projects.length}
        hidden={lead.hidden}
        expanded={showAllProjects}
        onToggle={() => setShowAllProjects((value) => !value)}
        testID={`${props.testID}.projects.more`}
      />
      {/* The total right under the projects it adds up. The table's own last row is that total, so nothing stands under a
          table; each project opens into its linked and unlinked parts. */}
      {table ? null : withConservationDetail(<View
        style={totalSaidAbove ? styles.conservationParts : styles.conservation}
        testID={`${props.testID}.conservation`}
        accessible
        accessibilityLabel={[
          `${t('usage.board.work.allProjects')}: ${format(summary.total)}`,
          ...(allocationStatus ? [allocationStatus] : []),
        ].join(', ')}
      >
        {allocationStatus ? (
          <>
            {/* The status rides the total's own line (78 N11), beside "All projects"; a single project row has no total
                line, so it stands alone. */}
            {summary.projects.length > 1 ? (
              <View style={styles.line}>
                <Text style={[styles.totalLabel, title, styles.totalLabelWithStatus]} numberOfLines={2}>
                  {t('usage.board.work.allProjects')}
                  {stateSaidAbove ? null : <Text style={[styles.reasonLabel, caption]}>{` · ${allocationStatus}`}</Text>}
                </Text>
                <Text style={[styles.totalValue, title]}>{format(summary.total)}</Text>
              </View>
            ) : null}
            {summary.projects.length > 1 || totalSaidAbove ? null : (
              <Text style={[styles.reasonLabel, caption]}>{allocationStatus}</Text>
            )}
          </>
        ) : (
          <View style={styles.line}>
            <Text style={[styles.totalLabel, title]}>{t('usage.board.work.allProjects')}</Text>
            <Text style={[styles.totalValue, title]}>{format(summary.total)}</Text>
          </View>
        )}
      </View>)}
      {summary.branches.length > 0 ? (
        <View style={styles.section}>
          <UsageWorkSectionTitle caption={props.query.metric === 'cost' ? t('usage.board.work.branchesCaption') : undefined}>
            {t('usage.board.work.branchesTitle')}
          </UsageWorkSectionTitle>
          <ProjectCollection
            theme={theme}
            label={t('usage.board.work.branchesTitle')}
            testID={`${props.testID}.branches`}
            density={density}
            showProportionShares={false}
            valueFormatter={format}
            rowIds={summary.branches.map((row) => row.branch.key)}
            // What went into a branch closed without a merge keeps its amount, on a danger bar (lab d2work).
            proportionColors={summary.branches.map(row => row.linkedPullRequests.length > 0
              && row.linkedPullRequests.every(pullRequest => readUsageWorkPullRequestState(pullRequest) === 'closed')
              ? fadeThemeColor(appTheme.colors.state.danger.foreground, CLOSED_BAR_SHARE) : usageAmountBarFill(appTheme))}
            proportionAppearance={AMOUNT_BAR}
            // A phone's one line holds the name and who worked on it (lab d2work-P); what the work is called opens with the row.
            rowTitles={summary.branches.map(row => table ? branchTitle(row) : { strong: usageWorkBranchName(row.branch.branch.ref) })}
            barless={!table}
            rowTags={summary.branches.map(branchTag)}
            // The row itself opens its detail, so a branch carries no caret (lab d2work).
            rowLeads={summary.branches.map(() => <UsageWorkRowLead icon="git-branch" />)}
            rowTrails={summary.branches.map((row) => (
              <UsageWorkMarks fitWidth
                agentIds={row.agentIds}
                providers={row.providers}
                serverId={props.serverId}
              />
            ))}
            columns={table ? branchTableColumns : branchColumns}
            rows={summary.branches.map((row) => table ? branchTableCells(row) : branchCells(row, false))}
            rowDatums={summary.branches.map(branchDatum)}
            renderIdentity={(_cells, visual, index, rowLabel) => {
              const row = summary.branches[index]!;
              const id = `branch:${row.branch.key}`;
              return <HappierPressable accessibilityLabel={rowLabel ?? usageWorkBranchName(row.branch.branch.ref)} expanded={disclosures.isOpen(id)}
                testID={`${props.testID}.branch.${row.branch.key}.toggle`} onPress={() => disclosures.toggle(id)}>
                {visual}
              </HappierPressable>;
            }}
            renderRow={(_cells, visual, index) => {
              const row = summary.branches[index]!;
              const id = `branch:${row.branch.key}`;
              const testID = `${props.testID}.branch.${row.branch.key}`;
              // Everything the one line leaves out: where it ran, its commit, the change it kept and each PR by name.
              const meta = [branchWhere(row), branchHead(row),
                usageWorkRetainedChangeLine(row.retainedChanges, row.branch.branch.headSha), branchPullRequests(row)].filter(Boolean).join(' · ');
              const partlyKept = row.retainedChanges.some(change => change.status === 'partial');
              return (
                <UsageWorkDisclosure
                  expanded={disclosures.isOpen(id)}
                  testID={testID}
                  detail={() => (
                    <>
                      <Text style={[styles.reasonLabel, caption]} testID={`${testID}.meta`}>{meta}</Text>
                      {partlyKept ? <Text style={[styles.reasonLabel, caption]}>{t('usage.board.work.linesKeptMethod')}</Text> : null}
                      {identityLine(row, testID)}
                      {row.commits.length > 0 ? (
                        <View style={styles.group}>
                          <UsageWorkSectionTitle quiet>
                            {t('usage.board.work.commits')}
                          </UsageWorkSectionTitle>
                          <Text
                            style={[styles.commits, caption]}
                            testID={`${testID}.commits`}
                            accessibilityLabel={`${t('usage.board.work.commits')}: ${row.commits.join(', ')}`}
                          >
                            {row.commits.map(usageWorkShortCommit).join('  ')}
                          </Text>
                        </View>
                      ) : null}
                      {sessionRows(row.sessions, `${testID}.session`)}
                    </>
                  )}
                >
                  {visual}
                </UsageWorkDisclosure>
              );
            }}
          />
        </View>
      ) : null}
      {summary.missingMoneyCount > 0 ? <UsageWorkUnpriced count={summary.missingMoneyCount} testID={`${props.testID}.unpriced`} /> : null}
      <UsageCoverageLine
        slice={props.slice}
        sources={['work', 'accounting']}
        onRetry={props.model.refresh}
        testID={`${props.testID}.coverage`}
      />
    </View>
  );
}

function UsageProjectFilterButton({ drill, projectKey, projectName, caption, testID }: Readonly<{
  drill: UsageDrill;
  projectKey: string;
  projectName: string;
  caption: React.ComponentProps<typeof Text>['style'];
  testID: string;
}>) {
  const { theme } = useUnistyles();
  const selected = drill.selected('projects', projectKey);
  const label = t(selected ? 'usage.board.work.filterProjectOn' : 'usage.board.work.filterProject');
  const toggle = drill.toggle.bind(drill, 'projects', projectKey);
  useCurrentUiContextLocalCommands([{ key: 'filter', title: `${label}: ${projectName}`,
    invoke: (_input, caller, invocation) => toggle(caller, invocation),
  }], { contextKey: projectKey });
  return (
    <HappierPressable accessibilityRole="button" testID={testID} selected={selected}
      onPress={() => { void toggle(); }} style={styles.filter}>
      <Icon name="funnel-simple" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
      <Text style={[styles.filterLabel, caption]}>{label}</Text>
    </HappierPressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: 14, minWidth: 0 },
  section: {
    gap: theme.space.s10,
    paddingTop: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
  },
  group: { gap: theme.space.s6, minWidth: 0 },
  filter: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: theme.space.s6, minHeight: 32 },
  filterLabel: { ...Typography.default('semiBold'), color: theme.colors.text.secondary },
  commits: {
    ...Typography.mono(),
    color: theme.colors.text.secondary,
  },
  conservation: {
    gap: theme.space.s4,
    paddingTop: theme.space.s12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
  },
  conservationParts: { gap: theme.space.s4 },
  parts: { gap: theme.space.s4, maxWidth: 420 },
  line: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: theme.space.s12,
  },
  reason: { paddingLeft: theme.space.s12 },
  totalLabel: { ...Typography.default('semiBold'), color: theme.colors.text.primary },
  totalLabelWithStatus: { flexShrink: 1 },
  totalValue: {
    ...Typography.default('semiBold'),
    color: theme.colors.text.primary,
    fontVariant: ['tabular-nums'],
  },
  partLabel: { ...Typography.default(), color: theme.colors.text.secondary, flexShrink: 1 },
  partValue: {
    ...Typography.default(),
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
  reasonLabel: { ...Typography.default(), color: theme.colors.text.tertiary, flexShrink: 1 },
  reasonValue: {
    ...Typography.default(),
    color: theme.colors.text.tertiary,
    fontVariant: ['tabular-nums'],
  },
}));
