import type { PackAssetExpressionRefV1 } from '@happier-dev/protocol/expressions/expressionRefV1';
import type { MessageReactionV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { messageReactionKey } from '@happier-dev/plugin-ui/presentation';

import {
  packAssetKey,
  projectInstalledPackMember,
  type InstalledAssetPackEntry,
} from '@/components/store/catalog/resolveAssetPackPickerData';

import { searchUnicodeEmoji, type UnicodeEmoji } from './unicodeEmojiCatalog';

/** An installed asset pack with the name the picker shows above its section. */
export type ExpressionInstalledPack = InstalledAssetPackEntry;

/** One pick-able pack member: its exact portable reference plus the bytes the cell draws. */
export type PackExpressionItem = Readonly<{
  ref: PackAssetExpressionRefV1;
  uri: string;
  packTitle: string;
}>;

type PackExpressionCandidate = Readonly<{
  ref: PackAssetExpressionRefV1;
  member: ExpressionInstalledPack['pack']['items'][number];
  packTitle: string;
}>;

function projectExpressionItem(candidate: PackExpressionCandidate): PackExpressionItem {
  return {
    ref: candidate.ref,
    uri: `data:${candidate.member.mediaType};base64,${candidate.member.contentBase64}`,
    packTitle: candidate.packTitle,
  };
}

/** A pack's pick-able members, each through the Store's installed-member projection. */
export function packExpressionItems(
  pack: ExpressionInstalledPack,
): readonly PackExpressionItem[] {
  return pack.pack.items.flatMap((member) => {
    const ref = projectInstalledPackMember(pack, member);
    return ref
      ? [projectExpressionItem({ ref, member, packTitle: pack.title })]
      : [];
  });
}

/** Project each installed member once for the pack rows and the exact-version recent picks. */
export function projectExpressionPackBrowse(packs: readonly ExpressionInstalledPack[]) {
  const installed = new Map<string, PackExpressionItem>();
  const groups = packs.map(pack => {
    const items = packExpressionItems(pack);
    for (const item of items) installed.set(packAssetKey(item.ref), item);
    return { packId: pack.packId, title: pack.title, items, uri: items[0]?.uri ?? null };
  });
  return { installed, groups };
}

/** The quick row uses installed emoji recents first, then fills from the surface's defaults. */
export function projectQuickReactions(
  recents: readonly MessageReactionV1[],
  packs: readonly ExpressionInstalledPack[],
  defaults: readonly string[],
) {
  const { installed } = projectExpressionPackBrowse(packs.filter(isEmojiPack));
  const entries = new Map<string, Readonly<{ reaction: MessageReactionV1; assetUri?: string }>>();
  for (const recent of recents) {
    if (recent.kind === 'unicode') {
      entries.set(messageReactionKey(recent), { reaction: recent });
    } else {
      const item = installed.get(packAssetKey(recent));
      if (item) entries.set(messageReactionKey(item.ref), { reaction: item.ref, assetUri: item.uri });
    }
  }
  for (const emoji of defaults) {
    const reaction = { kind: 'unicode', emoji } as const;
    const key = messageReactionKey(reaction);
    if (!entries.has(key)) entries.set(key, { reaction });
  }
  return [...entries].slice(0, defaults.length);
}

/** Custom emoji live in emoji packs; every other image pack the picker offers is a sticker pack. */
export function isEmojiPack(pack: ExpressionInstalledPack): boolean {
  return pack.pack.itemType === 'emoji';
}

export function isStickerPack(pack: ExpressionInstalledPack): boolean {
  return pack.pack.itemType === 'sticker';
}

function normalizeQuery(query: string): string {
  return query
    .trim()
    .replace(/^:+|:+$/g, '')
    .toLowerCase();
}

function searchPacks(
  packs: readonly ExpressionInstalledPack[],
  needle: string,
  limit: number,
): PackExpressionItem[] {
  const prefix: PackExpressionCandidate[] = [];
  const contains: PackExpressionCandidate[] = [];
  for (const pack of packs) {
    for (const member of pack.pack.items) {
      const ref = projectInstalledPackMember(pack, member);
      if (!ref) continue;
      const label = ref.label.toLowerCase();
      const candidate = { ref, member, packTitle: pack.title };
      if (label.startsWith(needle)) prefix.push(candidate);
      else if (label.includes(needle)) contains.push(candidate);
    }
  }
  return [...prefix, ...contains].slice(0, limit).map(projectExpressionItem);
}

export type ExpressionSearchResults = Readonly<{
  customEmoji: readonly PackExpressionItem[];
  unicode: readonly UnicodeEmoji[];
  stickers: readonly PackExpressionItem[];
}>;

const EMPTY_RESULTS: ExpressionSearchResults = Object.freeze({
  customEmoji: [],
  unicode: [],
  stickers: [],
});

/**
 * One search across the person's expressions, in the order `:shortcode:` and the picker show them:
 * custom pack emoji, then Unicode, then pack stickers. Prefix matches lead within each group.
 */
export function searchExpressions(
  query: string,
  packs: readonly ExpressionInstalledPack[],
  limitPerGroup: number,
  group: 'emoji' | 'stickers' | 'all' = 'all',
): ExpressionSearchResults {
  const needle = normalizeQuery(query);
  if (needle.length === 0) return EMPTY_RESULTS;
  return {
    customEmoji: group === 'stickers' ? EMPTY_RESULTS.customEmoji : searchPacks(packs.filter(isEmojiPack), needle, limitPerGroup),
    unicode: group === 'stickers' ? EMPTY_RESULTS.unicode : searchUnicodeEmoji(needle, limitPerGroup),
    stickers: group === 'emoji' ? EMPTY_RESULTS.stickers : searchPacks(packs.filter(isStickerPack), needle, limitPerGroup),
  };
}
