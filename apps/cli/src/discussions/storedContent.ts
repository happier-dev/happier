import type { StrictSessionStoredMessageContentEnvelope } from '@happier-dev/protocol';
import type { ArtifactPublicLinkReviewDiscussionV1 } from '@happier-dev/protocol/actions/executor/artifactPublicLinkActions';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import { MessageReactionV1Schema } from '@happier-dev/protocol/expressions/reactionsV1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';

import type { ResourceDataKey } from '@/api/encryption/resourceDataKey';
import { openSessionStoredContent, sealSessionStoredContent, type SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionStoredContentCodec';

export function cryptoContext(key: ResourceDataKey): SessionStoredContentCryptoContext {
  return key.mode === 'plain' ? { mode: 'plain', ctx: null }
    : { mode: 'e2ee', ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' } };
}

export function openPayload(crypto: SessionStoredContentCryptoContext | null, content: StrictSessionStoredMessageContentEnvelope): unknown {
  if (!crypto) return null;
  try { return openSessionStoredContent({ ...crypto, content }); } catch { return null; }
}

export function createPublicReviewDiscussionCodec(key: ResourceDataKey): ArtifactPublicLinkReviewDiscussionV1 {
  const crypto = cryptoContext(key);
  return {
    open: async content => openPayload(crypto, content),
    seal: async value => sealSessionStoredContent({ ...crypto, payload: StrictJsonValueSchema.parse(value) }),
    openReaction: async fact => {
      const reaction = MessageReactionV1Schema.safeParse(openPayload(crypto, fact.encryptedPayload));
      if (!reaction.success || deriveMessageReactionEqualityTokenV1(fact, reaction.data, key.dataKey) !== fact.equalityToken) return null;
      return reaction.data;
    },
  };
}
