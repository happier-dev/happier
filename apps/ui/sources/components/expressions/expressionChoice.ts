import type {
  LinkedGifExpressionRefV1,
  PackAssetExpressionRefV1,
} from '@happier-dev/protocol/expressions/expressionRefV1';
import type { MessageReactionV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import {
  COMPOSER_EXPRESSION_ATTACHMENT_V1,
  PortableComposerAttachmentV1Schema,
  type PortableComposerAttachmentV1,
} from '@happier-dev/protocol/runtime/input/composerAttachmentV1';

import { packAssetKey } from '@/components/store/catalog/resolveAssetPackPickerData';
import { randomUUID } from '@/platform/randomUUID';

/** A reaction pick is directly a `MessageReactionV1`: Unicode or an exact pack emoji. */
export type ReactionExpressionChoice = MessageReactionV1;

/** A compose pick: Unicode is text at the caret; the rest become one portable expression attachment. */
export type ComposeExpressionChoice =
  | ReactionExpressionChoice
  | LinkedGifExpressionRefV1;

/** Custom emoji join the draft. Stickers and GIFs are standalone messages. */
export type ExpressionAttachmentDelivery = 'draft' | 'send';

/**
 * The portable expression attachment (`COMPOSER_EXPRESSION_ATTACHMENT_V1`) for a pack asset or a linked GIF.
 * It carries the exact reference only: no bytes, no URLs.
 */
export function buildExpressionAttachment(
  expression: PackAssetExpressionRefV1 | LinkedGifExpressionRefV1,
  typeLabel: string,
): PortableComposerAttachmentV1 {
  const key =
    expression.kind === 'pack_asset'
      ? `pack:${packAssetKey(expression)}`
      : `gif:${JSON.stringify([expression.providerId, expression.vendorId])}`;
  return PortableComposerAttachmentV1Schema.parse({
    v: 1,
    instanceId: randomUUID(),
    attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1,
    key,
    value: expression,
    presentation: { label: expression.label, typeLabel },
  });
}
