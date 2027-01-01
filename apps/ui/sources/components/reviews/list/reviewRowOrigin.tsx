import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import type { OpenedReviewListRow } from '@/sync/api/reviews/list';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useSessionDisplayNameProjections } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { readableSessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';

import { reviewRoundReviewerIdentity } from '../reviewRoundReviewers';

export type ReviewRowAsker = Readonly<{ kind: 'session' | 'you'; name: string }>;

const isViewer = (item: OpenedReviewListRow, viewerAccountId: string | undefined) =>
  item.requestedBy?.actorKind === 'person' && item.requestedBy.accountId === viewerAccountId;

/** The Session a Review was asked for in: the agent's own, else the one whose changes the viewer had reviewed. */
function askingSessionId(item: OpenedReviewListRow, viewerAccountId: string | undefined): string | null {
  if (item.requestedBy?.actorKind === 'agent') return item.requestedBy.sessionId;
  return !item.requestedBy || isViewer(item, viewerAccountId) ? item.sourceSessionId ?? null : null;
}

/**
 * Who or what asked for each Review (lab list-home), from the record the list already opened and the Session names this
 * device already has. Another person or an automation is known only by its id here, so such a row names nobody.
 */
export function useReviewRowAskers(items: readonly OpenedReviewListRow[], scope: ServerAccountScope | null): (item: OpenedReviewListRow) => ReviewRowAsker | null {
  const viewerAccountId = scope?.accountId;
  const serverId = scope?.serverId;
  const idsKey = JSON.stringify([...new Set(items.flatMap(item => askingSessionId(item, viewerAccountId) ?? []))].sort());
  const addresses = React.useMemo(() => (JSON.parse(idsKey) as string[]).map(sessionId => ({ sessionId, serverId })), [idsKey, serverId]);
  const names = useSessionDisplayNameProjections(addresses, readableSessionDisplayTitle);
  return React.useMemo(() => {
    const nameById = new Map(addresses.map(({ sessionId }, index) => [sessionId, names[index]]));
    return item => {
      const name = nameById.get(askingSessionId(item, viewerAccountId) ?? '');
      if (name) return { kind: 'session', name };
      return isViewer(item, viewerAccountId) ? { kind: 'you', name: t('sessionsList.library.starter.you') } : null;
    };
  }, [addresses, names, viewerAccountId]);
}

/** The current round's reviewers with a recorded name, once the Review's record is open. */
export function reviewRowReviewers(item: OpenedReviewListRow) {
  const round = item.openedRound;
  return round ? round.reviewerIds.map(id => ({ id, ...reviewRoundReviewerIdentity(round, id) })).filter(reviewer => reviewer.named) : [];
}

/**
 * A wide row's second line (lab list-home): who asked, then the reviewers' marks. Their names are in the row's
 * accessible name. A long Session name gives way; the marks stay whole.
 */
export function ReviewRowOrigin({ asker, reviewers, round }: Readonly<{
  asker: ReviewRowAsker | null;
  reviewers: ReturnType<typeof reviewRowReviewers>;
  round?: string;
}>): React.ReactElement {
  const { theme } = useUnistyles();
  const color = theme.colors.text.secondary;
  const marked = reviewers.filter(reviewer => reviewer.agentId !== null);
  const parts = [
    asker ? <View key="asker" style={styles.asker}>
      {asker.kind === 'session' ? <Icon name="chat-circle" size={ICON_SIZE.xxs} color={color} /> : null}
      <Text variant="meta" style={[styles.name, { color }]} numberOfLines={1}>{asker.name}</Text>
    </View> : null,
    marked.length > 0 ? <View key="reviewers" style={styles.marks}>
      {marked.map(reviewer => <AgentIcon key={reviewer.id} agentId={reviewer.agentId} size={ICON_SIZE.xs} />)}
    </View> : null,
    round ? <Text key="round" variant="meta" style={{ color }} numberOfLines={1}>{round}</Text> : null,
  ].filter(part => part !== null);
  return <View style={styles.line}>
    {parts.map((part, index) => <React.Fragment key={part.key}>
      {index > 0 ? <Text variant="meta" style={{ color: theme.colors.text.tertiary }}>·</Text> : null}
      {part}
    </React.Fragment>)}
  </View>;
}

const styles = StyleSheet.create((theme) => ({
  line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, minWidth: 0 },
  asker: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, minWidth: 0, flexShrink: 1 },
  name: { flexShrink: 1 },
  marks: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, flexShrink: 0 },
}));
