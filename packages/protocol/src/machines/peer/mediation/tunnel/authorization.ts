import { verifyRouteGrantSignature, type DirectRouteGrantTrustRoot } from '../routeGrantSignature.js';
import {
  PeerTcpTunnelRelayAuthorizationV2Schema,
  createPeerTcpTunnelRelayAuthorizationSigningInputV2,
  type VerifyPeerTcpTunnelRelayAuthorizationV2Result,
} from './authorizationSchemas.js';

// Signature verification remains runtime-owned; the wire schemas have one portable owner.
export * from './authorizationSchemas.js';

export function verifyPeerTcpTunnelRelayAuthorizationV2(input: Readonly<{
  authorization: unknown;
  nowMs: number;
  trustRoots: readonly DirectRouteGrantTrustRoot[];
}>): VerifyPeerTcpTunnelRelayAuthorizationV2Result {
  const parsed = PeerTcpTunnelRelayAuthorizationV2Schema.safeParse(input.authorization);
  if (!parsed.success) return { valid: false, reasonCode: 'authorization_invalid' };

  const authorization = parsed.data;
  if (input.nowMs < authorization.payload.iat) {
    return { valid: false, reasonCode: 'authorization_not_yet_valid' };
  }
  if (input.nowMs >= authorization.payload.exp) {
    return { valid: false, reasonCode: 'authorization_expired' };
  }

  const signed = verifyRouteGrantSignature({
    signingInput: createPeerTcpTunnelRelayAuthorizationSigningInputV2(authorization.payload),
    signature: authorization.signature,
    trustRoots: input.trustRoots,
    nowMs: input.nowMs,
  });
  return signed.valid ? { valid: true, payload: authorization.payload } : signed;
}
