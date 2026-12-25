import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { openXWingBoxV1, sealXWingBoxV1, type XWingDraft11Recipient } from '../crypto/xWingBoxV1.js';
import { loadXWingDraft11 } from '../crypto/xWingDraft11.js';
import type { RunnerClaimPayloadV1 } from './endpoint.js';

/** What a creator seals to its Runner. The Home relays both and can open neither. */
export type RunnerSealedPacketV1 = 'launch-manifest' | 'runtime-bootstrap';

/** The whole signed claim is bound, so a packet opens only for the activation and installation it was made for. */
function packetContext(packet: RunnerSealedPacketV1, claim: RunnerClaimPayloadV1): Uint8Array {
  return new TextEncoder().encode(createCanonicalJsonSigningInput({ v: 1, packet, claim }));
}

/** Seals to the installation key in the claim. The caller passes a claim its activation key has verified. */
export async function sealRunnerPacketV1(input: Readonly<{
  packet: RunnerSealedPacketV1;
  claim: RunnerClaimPayloadV1;
  value: unknown;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<string> {
  const plaintext = new TextEncoder().encode(JSON.stringify(input.value));
  try {
    return encodeBase64(sealXWingBoxV1({
      plaintext, recipientPublicKey: decodeBase64(input.claim.installation.installationXWingPublicKey, 'base64url'),
      purpose: 'runner-launch', context: packetContext(input.packet, input.claim),
      kem: await loadXWingDraft11(), randomBytes: input.randomBytes,
    }), 'base64url');
  } finally { plaintext.fill(0); }
}

/** Null when the packet isn't for this claim, this installation or this step. */
export async function openRunnerPacketV1(input: Readonly<{
  packet: RunnerSealedPacketV1;
  claim: RunnerClaimPayloadV1;
  sealed: string;
  recipient: XWingDraft11Recipient;
}>): Promise<unknown> {
  const kem = await loadXWingDraft11();
  let plaintext: Uint8Array | null = null;
  try {
    plaintext = openXWingBoxV1({ envelope: decodeBase64(input.sealed, 'base64url'), recipient: input.recipient,
      purpose: 'runner-launch', context: packetContext(input.packet, input.claim), kem });
    return plaintext ? JSON.parse(new TextDecoder().decode(plaintext)) : null;
  } catch { return null; }
  finally { plaintext?.fill(0); }
}
