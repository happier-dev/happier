import type {
  LinkedGifExpressionRefV1,
  PackAssetExpressionRefV1,
} from '@happier-dev/protocol/expressions/expressionRefV1';
import type { MessageReactionV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import {
  buildComposerExpressionAttachmentV1,
  type PortableComposerAttachmentV1,
} from '@happier-dev/protocol/runtime/input/composerAttachmentV1';

import { randomUUID } from '@/platform/randomUUID';

/** A reaction pick is directly a `MessageReactionV1`: Unicode or an exact pack emoji. */
export type ReactionExpressionChoice = MessageReactionV1;

/** A compose pick: Unicode is text at the caret; the rest become one portable expression attachment. */
export type ComposeExpressionChoice =
  | ReactionExpressionChoice
  | LinkedGifExpressionRefV1;

/** Custom emoji join the draft. Stickers and GIFs are standalone messages. */
export type ExpressionAttachmentDelivery = 'draft' | 'send';

export function resolveExpressionAttachmentDelivery(
  defaultDelivery: ExpressionAttachmentDelivery,
  mediaDelivery: ExpressionAttachmentDelivery = 'send',
): ExpressionAttachmentDelivery {
  return defaultDelivery === 'send' ? mediaDelivery : defaultDelivery;
}

/**
 * The portable expression attachment (`COMPOSER_EXPRESSION_ATTACHMENT_V1`) for a pack asset or a linked GIF.
 * It carries the exact reference only: no bytes, no URLs.
 */
export function buildExpressionAttachment(
  expression: PackAssetExpressionRefV1 | LinkedGifExpressionRefV1,
  typeLabel: string,
  expressionItemType?: Parameters<typeof buildComposerExpressionAttachmentV1>[3],
): PortableComposerAttachmentV1 {
  return buildComposerExpressionAttachmentV1(expression, randomUUID(), typeLabel, expressionItemType);
}
