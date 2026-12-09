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
      viewerToken: string | null;
    }
  >();
  for (const entry of reactions) {
    const key = messageReactionKey(entry.reaction);
    const viewer = entry.actorId === viewerAccountId;
    if (viewer && pending?.operation === 'remove' && pending.key === key)
      continue;
    const pill = pills.get(key) ?? {
      reaction: entry.reaction,
      actorIds: [],
      viewerToken: null,
    };
    if (!pill.actorIds.includes(entry.actorId))
      pill.actorIds.push(entry.actorId);
    if (viewer) pill.viewerToken = entry.equalityToken;
    pills.set(key, pill);
  }
  if (pending?.operation === 'add') {
    const pill = pills.get(pending.key) ?? {
      reaction: pending.reaction,
      actorIds: [],
      viewerToken: null,
    };
    if (!pill.actorIds.includes(viewerAccountId))
      pill.actorIds.push(viewerAccountId);
    pills.set(pending.key, pill);
  }
  return [...pills].map(([key, pill]) => ({
    key,
    reaction: pill.reaction,
    count: pill.actorIds.length,
    actorIds: pill.actorIds,
    mine: pill.actorIds.includes(viewerAccountId),
    viewerToken: pill.viewerToken,
  }));
}
