import type { DiscussionOpenedMessageV1 } from '@happier-dev/plugin-sdk/actions';

type OpenedMessageReactionV1 = NonNullable<DiscussionOpenedMessageV1['reactions']>[number];
type MessageReactionV1 = OpenedMessageReactionV1['reaction'];
type PackAsset = Extract<MessageReactionV1, { kind: 'pack_asset' }>;

/** One pill for one expression, with the viewer's settled token for a removal. */
export type MessageReactionPillModel = Readonly<{
  key: string;
  reaction: MessageReactionV1;
  count: number;
  actorIds: readonly string[];
  mine: boolean;
  viewerToken: string | null;
}>;

export type MessageReactionPendingChange = Readonly<
  | { key: string; operation: 'add'; reaction: MessageReactionV1 }
  | { key: string; operation: 'remove' }
>;

/** A pack expression's identity excludes its display label. */
export function packAssetKey({ packId, assetId, version }: Pick<PackAsset, 'packId' | 'assetId' | 'version'>): string {
  return JSON.stringify([packId, assetId, version]);
}

export function messageReactionKey(reaction: MessageReactionV1): string {
  return reaction.kind === 'unicode'
    ? `unicode:${reaction.emoji}`
    : `pack_asset:${packAssetKey(reaction)}`;
}

export function resolveMessageReactionToggle(pills: readonly MessageReactionPillModel[], reaction: MessageReactionV1) {
  const key = messageReactionKey(reaction);
  const own = pills.find(pill => pill.key === key && pill.mine && pill.viewerToken);
  const change = own?.viewerToken
    ? { operation: 'remove', equalityToken: own.viewerToken } as const
    : { operation: 'add', reaction } as const;
  return { key, change };
}

export function summarizeMessageReactions(
  reactions: readonly OpenedMessageReactionV1[],
  viewerAccountId: string | null,
  pending: MessageReactionPendingChange | null,
): readonly MessageReactionPillModel[] {
  const pills = new Map<string, {
    reaction: MessageReactionV1;
    actorIds: Set<string>;
    viewerToken: string | null;
  }>();
  const addPill = (key: string, reaction: MessageReactionV1) => {
    const pill = { reaction, actorIds: new Set<string>(), viewerToken: null };
    pills.set(key, pill);
    return pill;
  };
  for (const entry of reactions) {
    const key = messageReactionKey(entry.reaction);
    const viewer = entry.actorId === viewerAccountId;
    if (viewer && pending?.operation === 'remove' && pending.key === key) continue;
    const pill = pills.get(key) ?? addPill(key, entry.reaction);
    pill.actorIds.add(entry.actorId);
    if (viewer) pill.viewerToken = entry.equalityToken;
  }
  if (viewerAccountId !== null && pending?.operation === 'add') {
    const pill = pills.get(pending.key) ?? addPill(pending.key, pending.reaction);
    pill.actorIds.add(viewerAccountId);
  }
  return [...pills].map(([key, pill]) => ({
    key,
    reaction: pill.reaction,
    count: pill.actorIds.size,
    actorIds: [...pill.actorIds],
    mine: viewerAccountId !== null && pill.actorIds.has(viewerAccountId),
    viewerToken: pill.viewerToken,
  }));
}
