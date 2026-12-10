import type {
  MessageReactionV1,
  OpenedMessageReactionV1,
} from '@happier-dev/protocol/expressions/reactionsV1';

import { packAssetKey } from '@/components/store/catalog/resolveAssetPackPickerData';

/** One pill: an expression, everyone who reacted with it, and the viewer's own fact when they did. */
export type MessageReactionPillModel = Readonly<{
  key: string;
  reaction: MessageReactionV1;
  count: number;
  actorIds: readonly string[];
  /** True while the viewer's reaction is shown, including an add the server has not answered yet. */
  mine: boolean;
  /** The viewer's settled fact, which a removal names; null while only an add is in flight. */
  viewerToken: string | null;
}>;

/** The viewer's one in-flight change, shown before the server answers and dropped once it does. */
export type MessageReactionPendingChange = Readonly<
  | { key: string; operation: 'add'; reaction: MessageReactionV1 }
  | { key: string; operation: 'remove' }
>;

/** Pack emoji are the same expression across label edits: equality is the exact asset, as the server's token is. */
export function messageReactionKey(reaction: MessageReactionV1): string {
  return reaction.kind === 'unicode'
    ? `unicode:${reaction.emoji}`
    : `pack_asset:${packAssetKey(reaction)}`;
}

export function summarizeMessageReactions(
  reactions: readonly OpenedMessageReactionV1[],
  viewerAccountId: string,
  pending: MessageReactionPendingChange | null,
): readonly MessageReactionPillModel[] {
  const pills = new Map<
    string,
    {
      reaction: MessageReactionV1;
      actorIds: string[];
      actorIdSet: Set<string>;
      viewerToken: string | null;
    }
  >();
  for (const entry of reactions) {
    const key = messageReactionKey(entry.reaction);
    const viewer = entry.actorId === viewerAccountId;
    if (viewer && pending?.operation === 'remove' && pending.key === key)
      continue;
    let pill = pills.get(key);
    if (!pill) {
      pill = {
        reaction: entry.reaction,
        actorIds: [],
        actorIdSet: new Set<string>(),
        viewerToken: null,
      };
      pills.set(key, pill);
    }
    if (!pill.actorIdSet.has(entry.actorId)) {
      pill.actorIdSet.add(entry.actorId);
      pill.actorIds.push(entry.actorId);
    }
    if (viewer) pill.viewerToken = entry.equalityToken;
  }
  if (pending?.operation === 'add') {
    let pill = pills.get(pending.key);
    if (!pill) {
      pill = {
        reaction: pending.reaction,
        actorIds: [],
        actorIdSet: new Set<string>(),
        viewerToken: null,
      };
      pills.set(pending.key, pill);
    }
    if (!pill.actorIdSet.has(viewerAccountId)) {
      pill.actorIdSet.add(viewerAccountId);
      pill.actorIds.push(viewerAccountId);
    }
  }
  return [...pills].map(([key, pill]) => ({
    key,
    reaction: pill.reaction,
    count: pill.actorIds.length,
    actorIds: pill.actorIds,
    mine: pill.actorIdSet.has(viewerAccountId),
    viewerToken: pill.viewerToken,
  }));
}
