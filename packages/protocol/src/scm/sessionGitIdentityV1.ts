import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { deriveBoxPublicKeyFromSeed, deriveBoxSecretKeyFromSeed, openBoxBundleWithSecretKey, sealBoxBundle } from '../crypto/boxBundle.js';
import { deriveSessionGitIdentitySeedV1 } from '../crypto/keyDerivation.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ScmGitIdentitySchema, type ScmGitIdentity, type SessionGitIdentityKeyV1 } from './gitIdentity.js';

/** Which message of whom, in which Session, the name belongs to. */
type SessionGitIdentityBindingV1 = Readonly<{ sessionId: string; accountId: string; messageId: string }>;

const PURPOSE = 'happier.session-git-identity.v1';
const PlaintextSchema = lazyZodSchema(() => z.strictObject({
  purpose: z.literal(PURPOSE), sessionId: z.string(), accountId: z.string(), messageId: z.string(), identity: ScmGitIdentitySchema,
}));

/** The computer that runs the Session, the Home it belongs to, and the Session. */
type SessionGitIdentityHostV1 = Readonly<{ installationPrivateKey: Uint8Array; homeId: string; sessionId: string }>;

export function deriveSessionGitIdentityKeyV1(host: SessionGitIdentityHostV1): SessionGitIdentityKeyV1 {
  return { v: 1, publicKey: encodeBase64(deriveBoxPublicKeyFromSeed(deriveSessionGitIdentitySeedV1(host)), 'base64url') };
}

/** Null when the Session's key can't be sealed to. */
export function sealSessionGitIdentityV1(input: SessionGitIdentityBindingV1 & Readonly<{
  key: SessionGitIdentityKeyV1; identity: ScmGitIdentity;
  /** Fresh each time: a message sent again brings the value it was first sent with. */
  randomBytes: (length: number) => Uint8Array;
}>): string | null {
  const { sessionId, accountId, messageId, identity, randomBytes } = input;
  const plaintext = JSON.stringify({ purpose: PURPOSE, sessionId, accountId, messageId, identity: { name: identity.name, email: identity.email } });
  try {
    return encodeBase64(sealBoxBundle({ recipientPublicKey: decodeBase64(input.key.publicKey, 'base64url'), plaintext: new TextEncoder().encode(plaintext), randomBytes }), 'base64url');
  } catch { return null; }
}

/** Null when it isn't for this computer, or was taken from another message, person or Session. */
export function openSessionGitIdentityV1(input: SessionGitIdentityHostV1 & SessionGitIdentityBindingV1 & Readonly<{
  sealed: string;
}>): ScmGitIdentity | null {
  try {
    const bytes = openBoxBundleWithSecretKey({ bundle: decodeBase64(input.sealed, 'base64url'),
      recipientSecretKey: deriveBoxSecretKeyFromSeed(deriveSessionGitIdentitySeedV1(input)) });
    const opened = bytes ? PlaintextSchema.parse(JSON.parse(new TextDecoder().decode(bytes))) : null;
    return opened && opened.sessionId === input.sessionId && opened.accountId === input.accountId
      && opened.messageId === input.messageId ? opened.identity : null;
  } catch { return null; }
}
