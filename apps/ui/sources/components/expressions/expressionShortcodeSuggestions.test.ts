import { describe, expect, it } from 'vitest';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { COMPOSER_EXPRESSION_ATTACHMENT_V1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';

import { findActiveWord } from '@/components/autocomplete/findActiveWord';
import { parseComposerSuggestionQuery } from '@/components/autocomplete/composerSuggestionGrammar';
import {
  DISCUSSION_COMPOSER_SUGGESTION_KINDS,
  resolveComposerSuggestionKindsForTrigger,
  SESSION_COMPOSER_SUGGESTION_KINDS,
} from '@/components/autocomplete/composerSuggestionKinds';
import { projectDiscussionMessageReferences } from '@/components/discussions/discussionTimelineProjection';

import { resolveExpressionShortcodeSuggestions } from './expressionShortcodeSuggestions';

function activeWordAtEnd(content: string) {
  return findActiveWord(
    content,
    { start: content.length, end: content.length },
    DISCUSSION_COMPOSER_SUGGESTION_KINDS,
  )?.activeWord;
}

describe(':shortcode: suggestions', () => {
  it('opens on a word-start colon and stays inert inside words, times and URLs', () => {
    expect(activeWordAtEnd('ship it :shi')).toBe(':shi');
    expect(activeWordAtEnd('Note:')).toBeUndefined();
    expect(activeWordAtEnd('at 12:30')).toBeUndefined();
    expect(activeWordAtEnd('see https://x')).toBeUndefined();
    expect(activeWordAtEnd('@plugin:foo')).toBe('@plugin:foo');
    expect(parseComposerSuggestionQuery(':shi')).toEqual({
      trigger: ':',
      query: 'shi',
    });
  });

  it('is the only kind on `:` for every composer host', () => {
    for (const kinds of [
      DISCUSSION_COMPOSER_SUGGESTION_KINDS,
      SESSION_COMPOSER_SUGGESTION_KINDS,
    ]) {
      expect(
        resolveComposerSuggestionKindsForTrigger(kinds, ':').map(
          (kind) => kind.id,
        ),
      ).toEqual(['expression']);
      expect(
        resolveComposerSuggestionKindsForTrigger(kinds, '@').map(
          (kind) => kind.id,
        ),
      ).not.toContain('expression');
    }
  });

  it('needs two name characters and replaces the token with the emoji itself', () => {
    expect(resolveExpressionShortcodeSuggestions('s', 12)).toEqual([]);
    expect(resolveExpressionShortcodeSuggestions(')', 12)).toEqual([]);
    const [first] = resolveExpressionShortcodeSuggestions('ship', 12);
    expect(first).toMatchObject({
      kind: 'expression',
      text: '🚢',
      label: ':ship:',
    });
    expect(resolveExpressionShortcodeSuggestions('ship:', 12)[0]?.text).toBe(
      '🚢',
    );
    expect(
      resolveExpressionShortcodeSuggestions('thumbs', 12).map(
        (row) => row.text,
      ),
    ).toEqual(['👍', '👎']);
  });

  it('orders installed custom pack emoji before Unicode and pack stickers after Unicode', () => {
    const emojiPack = {
      packId: 'crew-emoji',
      title: 'Crew Emoji',
      pack: {
        kind: 'asset' as const,
        itemType: 'emoji' as const,
        version: '1',
        items: [{ id: 'shipit', label: 'shipit', mediaType: 'image/png' as const, contentBase64: 'Z2lm' }],
      },
    };
    const stickerPack = {
      packId: 'crew-stickers',
      title: 'Crew Stickers',
      pack: {
        kind: 'asset' as const,
        itemType: 'sticker' as const,
        version: '1',
        items: [{ id: 'ship-sticker', label: 'ship-dance', mediaType: 'image/png' as const, contentBase64: 'Z2lm' }],
      },
    };
    const rows = resolveExpressionShortcodeSuggestions('ship', 12, [emojiPack, stickerPack]);
    expect(rows[0]).toMatchObject({ kind: 'expression', text: ':shipit:', label: ':shipit:', description: 'Crew Emoji' });
    const unicodeIndex = rows.findIndex((row) => row.text === '🚢');
    const stickerIndex = rows.findIndex((row) => row.text === ':ship-dance:');
    expect(unicodeIndex).toBeGreaterThan(0);
    expect(stickerIndex).toBeGreaterThan(unicodeIndex);
  });

  it('preserves the immutable pack/asset/version ref on pack shortcode suggestions and applies it via onExpressionAttachment', async () => {
    const emojiPack = {
      packId: 'crew-emoji',
      title: 'Crew Emoji',
      pack: {
        kind: 'asset' as const,
        itemType: 'emoji' as const,
        version: '3',
        items: [{ id: 'shipit', label: 'ship', mediaType: 'image/png' as const, contentBase64: 'Z2lm' }],
      },
    };
    const stickerPack = {
      packId: 'other-stickers',
      title: 'Other Stickers',
      pack: {
        kind: 'asset' as const,
        itemType: 'sticker' as const,
        version: '2',
        items: [{ id: 'ship-sticker', label: 'ship', mediaType: 'image/png' as const, contentBase64: 'Z2lm' }],
      },
    };
    const rows = resolveExpressionShortcodeSuggestions('ship', 12, [emojiPack, stickerPack]);
    const customEmoji = rows.find((row) => row.key.includes('crew-emoji'));
    const customSticker = rows.find((row) => row.key.includes('other-stickers'));
    expect(customEmoji?.expressionRef).toEqual({
      kind: 'pack_asset',
      packId: 'crew-emoji',
      assetId: 'shipit',
      version: '3',
      label: 'ship',
    });
    expect(customSticker?.expressionRef).toEqual({
      kind: 'pack_asset',
      packId: 'other-stickers',
      assetId: 'ship-sticker',
      version: '2',
      label: 'ship',
    });
    const expressionKind = resolveComposerSuggestionKindsForTrigger(DISCUSSION_COMPOSER_SUGGESTION_KINDS, ':')[0]!;
    expect(expressionKind.applySelection).toBeTypeOf('function');
    const attached: Array<{ attachment: unknown; delivery: string }> = [];
    const result = await expressionKind.applySelection!({
      suggestion: customEmoji!,
      inputText: 'hello :shi',
      selection: { start: 10, end: 10 },
      activeWord: { offset: 6, endOffset: 10 },
      onExpressionAttachment: (attachment, delivery) => {
        attached.push({ attachment, delivery });
      },
    });
    expect(result).toEqual({ handled: true, text: 'hello ', cursorPosition: 6 });
    expect(attached).toHaveLength(1);
    expect(attached[0]!.delivery).toBe('draft');
    expect(attached[0]!.attachment).toMatchObject({
      attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1,
      value: { kind: 'pack_asset', packId: 'crew-emoji', assetId: 'shipit', version: '3', label: 'ship' },
    });
    for (const expressionMediaDelivery of ['send', 'draft'] as const) {
      attached.length = 0;
      const selection = {
        suggestion: customSticker!,
        inputText: ':ship',
        selection: { start: 5, end: 5 },
        activeWord: { offset: 0, endOffset: 5 },
        expressionMediaDelivery,
        onExpressionAttachment: (attachment: unknown, delivery: string) => {
          attached.push({ attachment, delivery });
        },
      };
      expect(await expressionKind.applySelection!(selection)).toEqual({ handled: true, text: '', cursorPosition: 0 });
      expect(attached).toEqual([{
        delivery: expressionMediaDelivery,
        attachment: expect.objectContaining({
          attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1,
          value: { kind: 'pack_asset', packId: 'other-stickers', assetId: 'ship-sticker', version: '2', label: 'ship' },
        }),
      }]);
    }
  });
});

describe('posted linked GIF projection', () => {
  const gif = {
    kind: 'linked_gif',
    providerId: 'mediaSource:acme.gifs:gifs',
    vendorId: 'party-parrot',
    label: 'Party parrot',
    attribution: 'Gifly',
  } as const;
  const content = {
    v: 1,
    parts: [
      { t: 'text', text: 'Shipped ' },
      {
        t: 'expression',
        attachment: {
          v: 1,
          instanceId: 'g1',
          attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1,
          key: 'gif',
          value: gif,
          presentation: { label: 'Party parrot', typeLabel: 'GIF' },
        },
      },
    ],
  } as unknown as NonNullable<DiscussionOpenedMessageV1['content']>;

  it('draws below the body in a thread row and reads as its label elsewhere', () => {
    const row = projectDiscussionMessageReferences(
      content,
      {},
      undefined,
      'append',
      'below',
    );
    expect(row.expressions).toEqual([gif]);
    expect(row.text).toBe('Shipped ');
    const preview = projectDiscussionMessageReferences(content);
    expect(preview.expressions).toEqual([]);
    expect(preview.text).toBe('Shipped Party parrot');
  });
});
