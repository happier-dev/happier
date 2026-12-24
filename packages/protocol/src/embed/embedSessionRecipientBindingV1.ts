import { sha256 } from '@noble/hashes/sha2.js';

import { ApiTokenXWingContentPublicKeySchema } from '../auth/accountApiTokenCredentialV1.js';
import { encodeBase64 } from '../crypto/base64.js';
import { encodeCanonicalLengthDelimited } from '../crypto/canonicalDigest.js';
import { ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '../crypto/encryptedDataKeyEnvelopeV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

/**
 * The owner's proof that they made this Embed key and chose what it may open.
 *
 * A host holding the Account content root seals this digest when it creates the key or changes the
 * scope, and requires it before it seals a Session key to that Embed. A replaced recovery key
 * replaces the content root too, so older proofs stop counting.
 */
const PURPOSE = 'embed-session-recipient-binding';

export const EmbedSessionRecipientBindingV1Schema = lazyZodSchema(() => z.string().check(z.refine(
  value => readEncryptedDataKeyEnvelopeV1Base64Tag(value) === ENCRYPTED_DATA_KEY_SELF_TAG,
)));

/** Version 2 is `embedSessionRecipientBindingV2`'s readable statement: `v2.<payload>.<signature>`. */
export const EmbedSessionRecipientBindingV2StringSchema = lazyZodSchema(() => z.string().check(z.regex(/^v2\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{86}$/u)));
export const EmbedSessionRecipientBindingSchema = lazyZodSchema(() => z.union([
  EmbedSessionRecipientBindingV1Schema, EmbedSessionRecipientBindingV2StringSchema,
]));

const TargetIdSchema = lazyZodSchema(() => z.string().check(z.minLength(1)));
/** An API-token grant's targets; null means everything the Account can open. */
export const EmbedSessionTargetsV1Schema = lazyZodSchema(() => z.nullable(z.strictObject({
  sessions: z.array(TargetIdSchema),
  machines: z.array(TargetIdSchema),
  environments: z.optional(z.array(TargetIdSchema)),
})));
export type EmbedSessionTargetsV1 = z.infer<typeof EmbedSessionTargetsV1Schema>;

/** What the Home stores about the key of one Embed or limited token. An older key has no binding. */
export const EmbedSessionRecipientStateV1Schema = lazyZodSchema(() => z.strictObject({
  publicKey: ApiTokenXWingContentPublicKeySchema,
  binding: z.optional(EmbedSessionRecipientBindingSchema),
}));
export type EmbedSessionRecipientStateV1 = z.infer<typeof EmbedSessionRecipientStateV1Schema>;

export type EmbedSessionRecipientBindingTargetV1 = Readonly<{
  homeId: string;
  accountId: string;
  embedTokenId: string;
  recipientPublicKey: string;
  targets: EmbedSessionTargetsV1;
}>;

function bindingDigest(input: EmbedSessionRecipientBindingTargetV1): Uint8Array {
  const { targets } = input;
  const listed = (kind: string, ids: readonly string[] = []) => {
    const chosen = [...new Set(ids)].sort();
    return [kind, String(chosen.length), ...chosen];
  };
  return sha256(encodeCanonicalLengthDelimited([
    `happier:${PURPOSE}`, '1', input.homeId, input.accountId, input.embedTokenId, input.recipientPublicKey,
    ...(targets === null ? ['all'] : ['listed', ...listed('sessions', targets.sessions),
      ...listed('machines', targets.machines), ...listed('environments', targets.environments)]),
  ]));
}

export function sealEmbedSessionRecipientBindingV1(input: Readonly<{
  target: EmbedSessionRecipientBindingTargetV1;
  contentRoot: Uint8Array;
  randomBytes(length: number): Uint8Array;
}>): string {
  return encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: PURPOSE, contentRoot: input.contentRoot,
    dataKey: bindingDigest(input.target), randomBytes: input.randomBytes }));
}

export function verifyEmbedSessionRecipientBindingV1(input: Readonly<{
  binding: unknown;
  expected: EmbedSessionRecipientBindingTargetV1;
  contentRoot: Uint8Array;
}>): boolean {
  const binding = EmbedSessionRecipientBindingV1Schema.safeParse(input.binding);
  const envelope = binding.success ? decodeEncryptedDataKeyEnvelopeV1Base64(binding.data) : null;
  const opened = envelope && openEncryptedDataKeyEnvelopeV1({ envelope, purpose: PURPOSE, contentRoot: input.contentRoot });
  if (!opened) return false;
  const expected = bindingDigest(input.expected);
  return opened.length === expected.length && opened.every((byte, index) => byte === expected[index]);
}

/**
 * The binding for an Embed's changed scope. It continues from the current one; without that the
 * Embed keeps no binding and needs a new key.
 */
export function resealEmbedSessionRecipientBindingV1(input: Readonly<{
  recipient: EmbedSessionRecipientStateV1;
  current: Omit<EmbedSessionRecipientBindingTargetV1, 'recipientPublicKey'>;
  targets: EmbedSessionTargetsV1;
  contentRoot: Uint8Array;
  randomBytes(length: number): Uint8Array;
}>): string | null {
  const current = { ...input.current, recipientPublicKey: input.recipient.publicKey };
  if (!verifyEmbedSessionRecipientBindingV1({ binding: input.recipient.binding, expected: current, contentRoot: input.contentRoot })) return null;
  return sealEmbedSessionRecipientBindingV1({ target: { ...current, targets: input.targets },
    contentRoot: input.contentRoot, randomBytes: input.randomBytes });
}
