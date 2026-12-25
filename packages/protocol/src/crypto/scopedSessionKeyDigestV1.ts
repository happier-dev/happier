import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

/** Names a Session's key without revealing it. Computers keep this value, so it never changes for a key. */
export function digestScopedSessionKey(sessionId: string, key: Uint8Array): string {
  return bytesToHex(sha256.create().update(utf8ToBytes(JSON.stringify(['happier.scoped-session-key.v1', sessionId]))).update(key).digest());
}
