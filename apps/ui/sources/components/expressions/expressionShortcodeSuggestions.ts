import * as React from 'react';

import type { AutocompleteSuggestion } from '@/components/autocomplete/autocompleteTypes';
import { packAssetKey } from '@/components/store/catalog/resolveAssetPackPickerData';
import { MediaPicture } from '@/components/ui/media/MediaPicture';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import {
  searchExpressions,
  type ExpressionInstalledPack,
  type PackExpressionItem,
} from './expressionCatalog';

/**
 * `:` opens shortcode suggestions only once two name characters follow it, so `:)`, `:D`, a lone colon
 * and a closing `:ship:` colon in prose stay inert. The detector already requires a boundary before the
 * `:`, which keeps `Note:`, `12:30` and `https://` quiet.
 */
const SHORTCODE_QUERY = /^[\p{L}\p{N}_+-]{2,}:?$/u;
const PACK_ICON_SIZE = Object.freeze({ width: 18, height: 18 });
const NO_PACKS: readonly ExpressionInstalledPack[] = Object.freeze([]);

export function isExpressionShortcodeQuery(query: string): boolean {
  return SHORTCODE_QUERY.test(query);
}

function projectPackShortcodeRow(
  item: PackExpressionItem,
  group: string,
  itemType: 'emoji' | 'sticker',
): AutocompleteSuggestion {
  const token = `:${item.ref.label}:`;
  return {
    kind: 'expression',
    key: `pack:${packAssetKey(item.ref)}`,
    text: token,
    label: token,
    description: item.packTitle,
    group,
    expressionRef: item.ref,
    expressionItemType: itemType,
    icon: React.createElement(MediaPicture, {
      kind: 'image',
      uri: item.uri,
      size: PACK_ICON_SIZE,
      fit: 'contain',
      accessibilityLabel: item.ref.label,
    }),
  };
}

/**
 * `:shortcode:` rows, ordered by `searchExpressions`: installed custom pack emoji first, then Unicode
 * (which replaces the token with the emoji itself), then installed pack stickers.
 */
export function resolveExpressionShortcodeSuggestions(
  query: string,
  limit: number,
  installedPacks: readonly ExpressionInstalledPack[] = NO_PACKS,
): readonly AutocompleteSuggestion[] {
  if (!isExpressionShortcodeQuery(query)) return [];
  const needle = query.replace(/:$/, '').toLowerCase();
  const results = searchExpressions(needle, installedPacks, limit);
  const emojiGroup = t('agentInput.expressions.typeEmoji');
  const stickerGroup = t('agentInput.expressions.typeSticker');
  return [
    ...results.customEmoji.map((item) => projectPackShortcodeRow(item, emojiGroup, 'emoji')),
    ...results.unicode.map((entry): AutocompleteSuggestion => ({
      kind: 'expression',
      key: `unicode:${entry.emoji}`,
      text: entry.emoji,
      label: `:${entry.shortcodes.find((code) => code.startsWith(needle)) ?? entry.shortcodes[0]}:`,
      description: entry.name,
      group: emojiGroup,
      icon: React.createElement(Text, { variant: 'body' }, entry.emoji),
    })),
    ...results.stickers.map((item) => projectPackShortcodeRow(item, stickerGroup, 'sticker')),
  ].slice(0, limit);
}
