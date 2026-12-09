import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { encodeBase64 } from '../crypto/base64.js';
import type { MessageReactionV1, ReactionFactV1 } from './reactionsV1.js';

export type ReactionIdentityV1 = Pick<ReactionFactV1, 'targetKind' | 'targetId' | 'actorId'>;

const encoder = new TextEncoder();

/** Equality is scoped to the target and actor. The pack label is presentation. */
export function deriveMessageReactionEqualityTokenV1(
  identity: ReactionIdentityV1,
  reaction: MessageReactionV1,
  contentKey: Uint8Array | null,
): string {
  const expression = reaction.kind === 'unicode' ? [reaction.kind, reaction.emoji]
    : [reaction.kind, reaction.packId, reaction.assetId, reaction.version];
  const input = encoder.encode(JSON.stringify([
    'happier.message-reaction-equality.v1', identity.targetKind, identity.targetId, identity.actorId, expression,
  ]));
  return encodeBase64(contentKey === null ? sha256(input) : hmac(sha256, contentKey, input), 'base64url');
}
