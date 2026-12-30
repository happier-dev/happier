import { createHash } from 'node:crypto';
import { z } from 'zod';
import { decodeBase64, readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';

/** The Machine's expected credential, carried only through the private invocation. */
export const ConnectorCredentialExpectationSchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('contentDigest'), contentDigest: z.string().regex(/^[0-9a-f]{64}$/) }),
    z.strictObject({ kind: z.literal('cloudflareTunnel'), tunnelId: z.string().min(1) }),
]);
export type ConnectorCredentialExpectation = z.infer<typeof ConnectorCredentialExpectationSchema>;

export function matchesConnectorCredential(expected: ConnectorCredentialExpectation, token: string, bytes: Uint8Array): boolean {
    if (expected.kind === 'contentDigest') {
        return createHash('sha256').update(bytes).digest('hex') === expected.contentDigest;
    }
    // cloudflared reads a standard base64-encoded JSON token, with the tunnel ID in t.
    const encoded = token.trim().replace(/[\r\n]/g, '');
    if (readCanonicalPaddedBase64DecodedLength(encoded) === null) return false;
    const decoded = decodeBase64(encoded);
    try {
        const payload: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(decoded));
        // cloudflared's JSON decoder also accepts a case-insensitive spelling for this field.
        return typeof payload === 'object' && payload !== null && 't' in payload && !('T' in payload)
            && payload.t === expected.tunnelId;
    } catch { return false; }
    finally { decoded.fill(0); }
}
