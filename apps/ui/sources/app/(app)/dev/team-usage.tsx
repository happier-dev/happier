import * as React from 'react';
import { ScrollView } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { TeamSharedUsageMembers, TeamSharedUsageView } from '@/components/settings/teams/usage/TeamSharedUsageView';
import { accountDisplayProfileFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { teamMembershipFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { TEAM_SHARED_USAGE_FIXTURE_RANGE, teamSharedUsageMemberFixture as member } from '@/dev/testkit/fixtures/teamSharedUsageFixtures';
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
const views = { roster, viewerAccountId: 'nora' };

export default function DevTeamUsage() {
  return (
    <ScrollView contentContainerStyle={styles.content} testID="dev-team-usage">
      <Text>Several people share</Text>
      <TeamSharedUsageView {...views} metric="cost" read={{ range: TEAM_SHARED_USAGE_FIXTURE_RANGE, members: team }} />
      <Text>One person shares</Text>
      <TeamSharedUsageView {...views} metric="tokens" read={{ range: TEAM_SHARED_USAGE_FIXTURE_RANGE, members: [team[1]!, team[2]!, team[5]!] }} />
      <Text>Amounts that are unknown, partial or none</Text>
      <TeamSharedUsageView {...views} metric="cost" read={{ range: TEAM_SHARED_USAGE_FIXTURE_RANGE, members: unsure }} />
      <Text>Members while the first read runs</Text>
      <ItemGroup title={t('teams.tabs.members')}><TeamSharedUsageMembers {...views} members={null} metric="cost" /></ItemGroup>
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { width: '100%', maxWidth: 1080, alignSelf: 'center', padding: theme.space.s16, gap: theme.space.s16 },
}));
