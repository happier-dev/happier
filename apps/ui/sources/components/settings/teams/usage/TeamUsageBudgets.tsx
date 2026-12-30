import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { UsageMeterGrid, UsageMeterRow } from '@happier-dev/plugin-ui/presentation';
import { sameTeamUsageBudgetSubjectV1, type TeamUsageBudgetChangeV1, type TeamUsageBudgetSubjectV1, type TeamUsageBudgetV1 } from '@happier-dev/protocol/teams/teamUsageBudgetV1';
import type { TeamSharedUsageMemberV1 } from '@happier-dev/protocol/teams/teamUsageSharingV1';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { leadingUsageRows, UsageShowAllRows, usagePartialHistoryLabel } from '@/components/settings/usage/widgets/usageBodyKit';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { formatUsageCalendarDate } from '@/sync/domains/usage/usageCalendarPresentation';
import type { TeamSharedUsageNames } from '@/sync/ops/teams/teamUsageNames';
import { t } from '@/text';
import { formatUsageCost } from '@/utils/format/usageNumbers';

import { isSharingMember, UNKNOWN_VALUE } from './teamSharedUsageModel';
import {
  readTeamUsageBudgetText,
  readTeamUsageBudgetUse,
  resolveTeamUsageBudgetMonth,
  teamUsageBudgetChanges,
  teamUsageBudgetEditLines,
  teamUsageBudgetSubjectId,
  teamUsageBudgetText,
  teamUsageProjectName,
  type TeamUsageBudgetEditLine,
  type TeamUsageBudgetMonth,
  type TeamUsageBudgetUse,
} from './teamUsageBudgetModel';
import { teamUsageBudgetMoney } from './teamUsageBudgetMoney';
import { useTeamPeople, type TeamUsagePeople } from './teamUsagePeople';

type ProjectKeys = Extract<TeamUsageBudgetSubjectV1, { kind: 'project' }>['keys'];

const AVATAR = 22;
const FIELD_WIDTH = 160;

/** A guess about the rest of the month doesn't know its cents. */
const roughMoney = (usd: number) => usd < 10 ? formatUsageCost(usd, 'USD') : teamUsageBudgetMoney(Math.round(usd));

function outlookText(use: TeamUsageBudgetUse | null): string {
  if (use?.kind !== 'used' || !use.outlook) return '';
  switch (use.outlook.kind) {
    case 'over': return t('teams.usage.budget.over', { amount: formatUsageCost(use.outlook.usd, 'USD') });
    case 'on_pace': return t('teams.usage.budget.onPace', { amount: roughMoney(use.outlook.usd) });
    case 'runs_out': return t('teams.usage.budget.runsOut', { date: formatUsageCalendarDate(use.outlook.dayMs, 0, { day: 'numeric', month: 'long' }) });
  }
}

/** What stands before "of $700": the used amount, or in words why there is none. */
function usedText(use: TeamUsageBudgetUse): string {
  if (use.kind === 'not_shared') return t('teams.usage.shared.notShared');
  if (use.kind === 'not_started') return t('teams.usage.budget.startsTomorrow');
  const amount = use.value === null ? UNKNOWN_VALUE : formatUsageCost(use.value, 'USD');
  return use.value !== null && use.bound === 'at_least' ? `${t('usage.board.page.atLeast')} ${amount}` : amount;
}

/** One amount beside what was used of it, in the meter the plan's own limits use; the mark is where even use would stand. */
function TeamUsageBudgetMeter(props: Readonly<{
  id: string;
  label: string;
  monthlyUsd: number;
  /** `null` while the month is read; `undefined` when that failed. */
  use: TeamUsageBudgetUse | null | undefined;
  month: TeamUsageBudgetMonth;
}>) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const { id, label, monthlyUsd, use, month } = props;
  const used = use?.kind === 'used' ? use : null;
  const partial = used && used.value !== null && used.bound === 'partial' ? usagePartialHistoryLabel() : '';
  const unpriced = !used?.unpriced ? ''
    : used.unpriced === 'unpriced' ? t('usage.board.page.factUnpriced') : t('usage.board.page.costRowPartUnpriced');
  const sub = [outlookText(use ?? null), partial, unpriced].filter(Boolean).join(' · ');
  const amount = teamUsageBudgetMoney(monthlyUsd);
  const value = use ? usedText(use) : amount;
  const tail = !use ? '' : used ? ` ${t('teams.usage.budget.ofAmount', { amount })}` : ` · ${amount}`;
  return (
    <UsageMeterRow theme={pluginTheme} layout="stacked" testID={`team-usage-budget-${id}`} label={label} sub={sub} amount
      remainingPct={used && used.value !== null ? Math.min(100, used.value / monthlyUsd * 100) : null}
      value={value} valueTail={tail} valueKnown={use === undefined || (used !== null && used.value !== null)} loading={use === null}
      marker={month.finishedDays / month.days}
      tone={used?.outlook?.kind === 'over' ? 'danger' : used?.outlook?.kind === 'runs_out' ? 'warning' : 'neutral'}
      accessibilityLabel={[label, use === null ? amount : `${value}${tail}`, sub].filter(Boolean).join(', ')}
      neutralFillColor={theme.colors.text.secondary} trackColor={theme.colors.border.default} placeholderColor={theme.colors.surface.pressedOverlay} />
  );
}

/**
 * "Budget this month": what the Team, single members and Projects may use, beside what the shared usage says they did. It
 * only informs. The amounts stand as soon as the page does; what was used of them arrives with the month's own answer.
 */
export function TeamUsageBudgets(props: TeamUsagePeople & Readonly<{
  budgets: readonly TeamUsageBudgetV1[];
  /** Who shares what right now, from the answer the page already shows. */
  members: readonly TeamSharedUsageMemberV1[];
  /** This month's finished days; `null` while they are read. Not needed on the first of a month. */
  monthMembers: readonly TeamSharedUsageMemberV1[] | null;
  onRetryMonth?: () => void;
  names: TeamSharedUsageNames | null;
  /** Only for who may set amounts: saves the changes and answers why that failed, or nothing. */
  onSave?: (changes: readonly TeamUsageBudgetChangeV1[]) => Promise<string | null>;
  month?: TeamUsageBudgetMonth;
}>) {
  const { budgets, members, monthMembers, onRetryMonth, names, onSave } = props;
  const people = useTeamPeople(props);
  const month = props.month ?? resolveTeamUsageBudgetMonth();
  const [drafts, setDrafts] = React.useState<Readonly<Record<string, string>> | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [allProjects, setAllProjects] = React.useState(false);
  const lines = React.useMemo(() => teamUsageBudgetEditLines(budgets, members, names), [budgets, members, names]);
  const changes = drafts ? teamUsageBudgetChanges(lines, drafts) : null;
  const save = async (next: readonly TeamUsageBudgetChangeV1[]) => {
    setSaving(true);
    setError(null);
    const failure = await onSave?.(next) ?? null;
    setSaving(false);
    setError(failure);
    if (!failure) setDrafts(null);
  };
  const lineOf = (budget: TeamUsageBudgetV1) => lines.find((line) => sameTeamUsageBudgetSubjectV1(line.subject, budget.subject));
  const projectLabel = (line: TeamUsageBudgetEditLine | undefined, keys: ProjectKeys) => line?.name ?? line?.repository
    ?? (keys.some((key) => teamUsageProjectName(names, key)) ? t('usage.board.work.unknownProject')
      : !names ? '…' : keys.some(({ accountId }) => names[accountId]?.projects === 'unreadable') ? t('teams.usage.shared.namesUnreadable') : t('teams.usage.shared.namesWaiting'));
  const useOf = (budget: TeamUsageBudgetV1): TeamUsageBudgetUse | null | undefined => {
    const subject = budget.subject.kind === 'project' ? lineOf(budget)?.subject ?? budget.subject : budget.subject;
    const sharing = readTeamUsageBudgetUse({ ...budget, subject }, monthMembers ?? members, month);
    // Who shares is known before the month is; only the amounts wait for it.
    if (monthMembers || sharing.kind !== 'used') return sharing;
    return onRetryMonth ? undefined : null;
  };
  const fieldLabel = (line: TeamUsageBudgetEditLine, keys: ProjectKeys) => {
    const budget = budgets.find((entry) => sameTeamUsageBudgetSubjectV1(entry.subject, line.subject));
    return budget && useOf(budget)?.kind === 'not_shared' ? t('teams.usage.budget.projectGone') : projectLabel(line, keys);
  };
  const meter = (budget: TeamUsageBudgetV1) => {
    const { subject, monthlyUsd } = budget;
    const id = teamUsageBudgetSubjectId(subject);
    const use = useOf(budget);
    if (subject.kind === 'project') {
      if (use?.kind === 'not_shared') return (
        <View key={id} testID={`team-usage-budget-${id}`} style={styles.gone}>
          <Text variant="label" style={styles.goneText}>{t('teams.usage.budget.projectGone')}</Text>
          <Text variant="meta" style={styles.quiet}>{teamUsageBudgetMoney(monthlyUsd)}</Text>
          {onSave ? (
            <RoundButton testID={`team-usage-budget-${id}-remove`} size="small" display="inverted" title={t('common.remove')} disabled={saving}
              onPress={() => void save([{ subject, monthlyUsd: null }])} />
          ) : null}
        </View>
      );
      return <TeamUsageBudgetMeter key={id} id={id} monthlyUsd={monthlyUsd} month={month} use={use}
        label={projectLabel(lineOf(budget), subject.keys)} />;
    }
    return <TeamUsageBudgetMeter key={id} id={id} monthlyUsd={monthlyUsd} month={month} use={use}
      label={subject.kind === 'team' ? t('teams.usage.budget.wholeTeam') : people.name(subject.accountId)} />;
  };
  const team = budgets.filter((budget) => budget.subject.kind === 'team');
  const order = new Map(members.map((member, index) => [member.accountId, index]));
  const single = budgets.flatMap((budget) => budget.subject.kind === 'member' ? [{ budget, at: order.get(budget.subject.accountId) ?? members.length }] : [])
    .sort((left, right) => left.at - right.at).map((entry) => entry.budget);
  const projects = budgets.filter((budget) => budget.subject.kind === 'project');
  const shared = members.filter(isSharingMember).length;
  return (
    <ItemGroup testID="team-usage-budgets" title={t('teams.usage.budget.title')}
      description={[t('teams.usage.budget.description'), ...(budgets.length > 0 ? [t('teams.usage.budget.counts', { shared, total: members.length })] : [])].join(' ')}
      action={!onSave ? undefined : drafts ? (
        <SectionButtonRow>
          <RoundButton testID="team-usage-budgets-cancel" size="small" display="inverted" title={t('common.cancel')} disabled={saving}
            onPress={() => { setDrafts(null); setError(null); }} />
          <RoundButton testID="team-usage-budgets-save" size="small" title={t('teams.usage.budget.save')} loading={saving}
            disabled={saving || !changes || changes.length === 0} onPress={() => { if (changes) void save(changes); }} />
        </SectionButtonRow>
      ) : (
        <RoundButton testID="team-usage-budgets-edit" size="small" display="inverted" title={t(budgets.length > 0 ? 'teams.usage.budget.manage' : 'teams.usage.budget.set')}
          onPress={() => { setDrafts({}); setError(null); }} />
      )}>
      {drafts ? budgetFields({ people, lines, drafts, disabled: saving, projectLabel: fieldLabel, all: allProjects, onToggleAll: () => setAllProjects((current) => !current),
        onChange: (id, text) => { setDrafts((current) => ({ ...current, [id]: text })); setError(null); } }) : (
        <>
          {budgets.length === 0 ? (
            <SectionContentRow><Text variant="meta" style={styles.quiet} testID="team-usage-budgets-none">{t('teams.usage.budget.none')}</Text></SectionContentRow>
          ) : null}
          {onRetryMonth && !monthMembers ? (
            <SectionContentRow>
              <SurfaceStateCard testID="team-usage-budgets-failed" kind="error" size="line" title={t('usage.board.page.readFailedTitle')}
                action={{ label: t('common.retry'), onPress: onRetryMonth }} />
            </SectionContentRow>
          ) : null}
          {team.length > 0 ? <SectionContentRow>{team.map(meter)}</SectionContentRow> : null}
          <TeamUsageBudgetGrid title={t('teams.tabs.members')}>{single.map(meter)}</TeamUsageBudgetGrid>
          <TeamUsageBudgetGrid title={t('teams.usage.shared.projects')}>{projects.map(meter)}</TeamUsageBudgetGrid>
        </>
      )}
      {error ? <SectionButtonRow footnote={error} footnoteTone="danger" footnoteTestID="team-usage-budgets-error">{null}</SectionButtonRow> : null}
    </ItemGroup>
  );
}

function TeamUsageBudgetGrid(props: Readonly<{ title: string; children: readonly React.ReactNode[] }>) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  if (props.children.length === 0) return null;
  return (
    <View>
      <SectionContentRow><Text variant="meta" style={styles.quiet}>{props.title}</Text></SectionContentRow>
      <UsageMeterGrid theme={pluginTheme} columns={2}>{props.children}</UsageMeterGrid>
    </View>
  );
}

/** One field for every amount; an empty one is no budget. Not a component, so that the section sees and divides its rows. */
function budgetFields(input: Readonly<{
  people: ReturnType<typeof useTeamPeople>;
  lines: readonly TeamUsageBudgetEditLine[];
  drafts: Readonly<Record<string, string>>;
  disabled: boolean;
  projectLabel: (line: TeamUsageBudgetEditLine, keys: ProjectKeys) => string;
  onChange: (id: string, text: string) => void;
  /** Every Project is listed, not only the leading ones. */
  all: boolean;
  onToggleAll: () => void;
}>) {
  const { people, lines, drafts, disabled, projectLabel, onChange, all, onToggleAll } = input;
  // Projects that have an amount, or were just given one, always stand; the rest folds as every long usage list does.
  const kept = lines.filter((line) => line.subject.kind !== 'project' || line.cents !== null || drafts[line.id] !== undefined);
  const others = lines.filter((line) => !kept.includes(line));
  const lead = leadingUsageRows(others, all);
  return (
    <>
      {[...kept, ...lead.rows].map((line) => {
        const { id, subject } = line;
        const text = drafts[id] ?? teamUsageBudgetText(line);
        const title = subject.kind === 'team' ? t('teams.usage.budget.wholeTeam') : subject.kind === 'member' ? people.name(subject.accountId)
          : projectLabel(line, subject.keys);
        return (
          <Item key={id} title={title} {...(line.name && line.repository ? { subtitle: line.repository } : {})} accessoryLayout="adaptive" showChevron={false}
            {...(subject.kind === 'member' ? { leftElement: people.avatar(subject.accountId, AVATAR) } : {})}
            rightElement={(
              <FieldTextInput testID={`team-usage-budget-field-${id}`} value={text} onChangeText={(next) => onChange(id, next)} style={styles.field}
                accessibilityLabel={t('teams.usage.budget.field', { name: title })} placeholder={t('teams.usage.budget.noAmount')} editable={!disabled}
                keyboardType="decimal-pad" inputMode="decimal" textAlign="right" selectTextOnFocus leading={<Text style={styles.quiet}>$</Text>}
                staged={drafts[id] !== undefined && drafts[id] !== teamUsageBudgetText(line)}
                error={readTeamUsageBudgetText(text) === undefined ? t('teams.usage.budget.invalid') : null} />
            )} />
        );
      })}
      {lead.hidden > 0 || all ? (
        <SectionContentRow>
          <UsageShowAllRows testID="team-usage-budgets-projects-more" label={t('teams.usage.shared.projects')} total={others.length} hidden={lead.hidden} expanded={all}
            onToggle={onToggleAll} />
        </SectionContentRow>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  quiet: { color: theme.colors.text.secondary },
  gone: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  goneText: { flex: 1, minWidth: 0 },
  field: { width: FIELD_WIDTH },
}));
