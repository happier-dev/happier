import * as React from 'react';
import type { TeamUsageBudgetV1 } from '@happier-dev/protocol/teams/teamUsageBudgetV1';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { TeamSharedUsageMemberDetail } from '@/components/settings/teams/usage/TeamSharedUsageNames';
import { TeamUsageBudgets } from '@/components/settings/teams/usage/TeamUsageBudgets';
import { TeamSharedUsageMembers, TeamSharedUsageView } from '@/components/settings/teams/usage/TeamSharedUsageView';
import { accountDisplayProfileFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { teamMembershipFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { TEAM_SHARED_USAGE_FIXTURE_RANGE, teamSharedUsageMemberFixture as member } from '@/dev/testkit/fixtures/teamSharedUsageFixtures';
import type { TeamSharedUsageNames } from '@/sync/ops/teams/teamUsageNames';
import { t } from '@/text';

/** Development harness: the real Team usage overview with a made-up Team, in the states one Home rarely shows together. */
const people = [['nora', 'Nora Lindqvist', 'owner'], ['jun', 'Jun Watanabe', 'admin'], ['eva', 'Eva Moreau', 'member'],
  ['sam', 'Sam Okafor', 'member'], ['ines', 'Inês Cardoso', 'member'], ['theo', 'Theo Brandt', 'member']] as const;
const roster = people.map(([id, name, role]) => teamMembershipFixture({ id: `m-${id}`, accountId: id, role, account: accountDisplayProfileFixture(name) }));
const team = [
  member({ accountId: 'nora', days: [4.1, 6.3, 2.2, null, null, 7.8, 9.4, 5.1, 8.7, 3.9], agents: { claude: 0.7, codex: 0.3 }, costKind: 'api_equivalent' }),
  member({ accountId: 'jun', days: [2.4, 1.9, 3.8, null, 0.6, 4.2, 5.5, 3.1, 6.0, 2.8], agents: { codex: 0.8, opencode: 0.2 }, costKind: 'api_equivalent' }),
  member({ accountId: 'eva' }),
  member({ accountId: 'sam', days: [1.2, 0.8, 2.6, null, null, 3.3, 1.7, 2.9, 2.1, 1.4], agents: { claude: 0.5, codex: 0.4, gemini: 0.1 }, includeOutside: true,
    costKind: 'api_equivalent', coverage: { status: 'partial', reasons: ['unpriced_tokens'] } }),
  member({ accountId: 'ines', days: [] }),
  member({ accountId: 'theo' }),
];
/** No use, an amount nobody knows, one Agent without a price, and records that may be off either way. */
const unsure = [
  member({ accountId: 'nora', days: [4.1, 6.3, 2.2], agents: { claude: 0.6, codex: 0.4 }, unpricedAgents: ['codex'], coverage: { status: 'partial', reasons: ['unpriced_tokens'] } }),
  member({ accountId: 'jun', days: [2.4, 1.9, 3.8], coverage: { status: 'partial', reasons: ['counter_discontinuity'] } }),
  member({ accountId: 'sam', days: [1.2, 0.8], unpricedAgents: ['codex'], coverage: { status: 'partial', reasons: ['unpriced_tokens'] } }),
  member({ accountId: 'ines', days: [] }),
];
/** Projects of three people, two of them in one repository, one whose App has not written its names yet, and one with totals only. */
const repository = (name: string) => ({ kind: 'github', deployment: 'https://github.com', repository: `invented/${name}` }) as const;
const sessionShares = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`s-${index}`, (12 - index) / 78]));
const named = [
  member({ accountId: 'nora', days: [4.1, 6.3, 2.2, null, null, 7.8, 9.4, 5.1, 8.7, 3.9], costKind: 'api_equivalent',
    projects: { harbor: 0.55, lantern: 0.3, unknown: 0.15 }, sessions: sessionShares }),
  member({ accountId: 'jun', days: [2.4, 1.9, 3.8, null, 0.6, 4.2, 5.5, 3.1, 6.0, 2.8], costKind: 'api_equivalent', projects: { 'harbor-jun': 0.8, sketch: 0.2 } }),
  member({ accountId: 'sam', days: [1.2, 0.8, 2.6, null, null, 3.3], costKind: 'api_equivalent', projects: { 'sam-1': 0.6, 'sam-2': 0.4 } }),
  member({ accountId: 'ines', days: [1.1, 0.4], costKind: 'api_equivalent' }),
  member({ accountId: 'theo' }),
];
const names: TeamSharedUsageNames = {
  nora: { projects: { harbor: { name: 'Harbor', anchor: 'harbor', repository: repository('harbor') }, lantern: { name: 'Lantern', anchor: 'lantern', repository: repository('lantern') } },
    sessions: Object.fromEntries(['Repair the harbor lights', 'Paint the pier', 'Sort the lantern shelf', 'Draw the tide table', null, 'Move the ferry times',
      'Name the new boats', 'Check the ropes', 'Plan the winter storage', 'Write the visitor sign', 'Count the buoys'].map((title, index) => [`s-${index}`, { title, version: 1 }])) },
  jun: { projects: { 'harbor-jun': { name: 'harbor-app', anchor: 'harbor-jun', repository: repository('harbor') }, sketch: { name: 'Sketchbook', anchor: 'sketch' } } },
  sam: { projects: 'waiting' },
};
const unreadable: TeamSharedUsageNames = { nora: { projects: 'unreadable' }, jun: names.jun!, sam: { projects: 'waiting' } };
const views = { roster, viewerAccountId: 'nora' };
/** The 25th of a month: 24 of 31 days are over. */
const month = { startMs: Date.UTC(2026, 11, 1), days: 31, finishedDays: 24 };
const budgets: readonly TeamUsageBudgetV1[] = [
  { subject: { kind: 'team' }, monthlyUsd: 120 },
  { subject: { kind: 'member', accountId: 'nora' }, monthlyUsd: 80 },
  { subject: { kind: 'member', accountId: 'jun' }, monthlyUsd: 35 },
  { subject: { kind: 'member', accountId: 'sam' }, monthlyUsd: 6.5 },
  { subject: { kind: 'member', accountId: 'theo' }, monthlyUsd: 40 },
  { subject: { kind: 'project', keys: [{ accountId: 'nora', key: 'harbor' }] }, monthlyUsd: 60 },
  { subject: { kind: 'project', keys: [{ accountId: 'eva', key: 'gone' }] }, monthlyUsd: 25 },
];
const budgetView = { ...views, budgets, members: named, names, month };
const saves = { onSave: async () => null };

export default function DevTeamUsage() {
  return (
    <ScrollView contentContainerStyle={styles.content} testID="dev-team-usage">
      <View testID="dev-team-usage-projects">
        <Text>Some share Projects and Session titles</Text>
        <TeamSharedUsageView {...views} metric="cost" names={names} read={{ range: TEAM_SHARED_USAGE_FIXTURE_RANGE, members: named }}
          budgets={<TeamUsageBudgets {...budgetView} monthMembers={named} {...saves} />}
          renderMemberDetail={(row) => <TeamSharedUsageMemberDetail {...views} member={row} names={names} sessions={row} titles={names} metric="cost" />} />
      </View>
      <View testID="dev-team-usage-budgets">
        <Text>Budgets while the month is read, when that failed, on the first of a month, and before any is set</Text>
        <TeamUsageBudgets {...budgetView} monthMembers={null} />
        <TeamUsageBudgets {...budgetView} monthMembers={null} onRetryMonth={() => {}} />
        <TeamUsageBudgets {...budgetView} monthMembers={null} month={{ ...month, finishedDays: 0 }} />
        <TeamUsageBudgets {...budgetView} budgets={[]} monthMembers={null} {...saves} />
      </View>
      <Text>A reader without encryption, names that wait, and names that could not be read</Text>
      <TeamSharedUsageView {...views} metric="cost" names={unreadable} read={{ range: TEAM_SHARED_USAGE_FIXTURE_RANGE, members: named }} />
      <TeamSharedUsageView {...views} metric="cost" names={null} onRetryNames={() => {}} read={{ range: TEAM_SHARED_USAGE_FIXTURE_RANGE, members: named }} />
      <Text>Several people share</Text>
      <TeamSharedUsageView {...views} metric="cost" names={null} read={{ range: TEAM_SHARED_USAGE_FIXTURE_RANGE, members: team }} />
      <Text>One person shares</Text>
      <TeamSharedUsageView {...views} metric="tokens" names={null} read={{ range: TEAM_SHARED_USAGE_FIXTURE_RANGE, members: [team[1]!, team[2]!, team[5]!] }} />
      <Text>Amounts that are unknown, partial or none</Text>
      <TeamSharedUsageView {...views} metric="cost" names={null} read={{ range: TEAM_SHARED_USAGE_FIXTURE_RANGE, members: unsure }} />
      <Text>Members while the first read runs</Text>
      <ItemGroup title={t('teams.tabs.members')}><TeamSharedUsageMembers {...views} members={null} metric="cost" /></ItemGroup>
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { width: '100%', maxWidth: 1080, alignSelf: 'center', padding: theme.space.s16, gap: theme.space.s16 },
}));
