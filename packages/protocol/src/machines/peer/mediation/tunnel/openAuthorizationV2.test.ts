import { describe, expect, it } from 'vitest';

import { PEER_TCP_TUNNEL_OPEN_PATH_V2, PeerTcpTunnelOpenV2Schema } from './openAuthorizationV2';

const digest = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE';
const publicKey = 'A'.repeat(2603);
const signature = 'A'.repeat(4412);
const open = {
  v: 2, kind: 'open', tunnelId: 'tunnel-1', targetMachineId: 'machine-1', routeKind: 'loopback_direct',
  destination: { host: '127.0.0.1', port: 12_345 },
  grant: {
    payload: {
      v: 2, grantId: 'grant-1', accountId: 'account-1', machineId: 'machine-1', flowKind: 'tcp_tunnel',
      routeKind: 'loopback_direct', scope: { kind: 'tcp_tunnel', tunnelId: 'tunnel-1', allowedPorts: [12_345], },
      iat: 1_000, exp: 2_000, aud: 'happier-daemon-route-grant', endpointFingerprint: 'endpoint-1',
      proofKind: 'ephemeral_ml_dsa_65', ephemeralPublicKeyBase64Url: publicKey,
    },
    signature: { keyId: 'server-key', alg: 'ml-dsa-65', valueBase64Url: signature },
  },
  proof: { v: 2, kind: 'ephemeral_ml_dsa_65', signedGrantDigestBase64Url: digest, nonceBase64Url: 'AwMDAwMDAwMDAwMDAwMDAw', signatureBase64Url: signature },
} as const;

describe('PeerTcpTunnelOpenV2', () => {
  it('carries the same signed destination scope on the native Iroh carrier', () => {
    const targetEndpointId = 'b'.repeat(64);
    const nativeOpen = {
      ...open,
      routeKind: 'iroh_peer',
      grant: { ...open.grant, payload: {
        ...open.grant.payload,
        routeKind: 'iroh_peer',
        endpointFingerprint: targetEndpointId,
        iroh: {
          initiator: { kind: 'account_client', endpointId: 'a'.repeat(64) },
          target: { machineId: open.targetMachineId, endpointId: targetEndpointId },
          operationKind: 'tcp_tunnel',
        },
      } },
    };
    expect(PeerTcpTunnelOpenV2Schema.safeParse(nativeOpen).success).toBe(true);
  });
  it('uses a strict proof-authorized open path without changing tunnel framing', () => {
    expect(PEER_TCP_TUNNEL_OPEN_PATH_V2).toBe('/peer-mediation/v2/tunnel/open');
    expect(PeerTcpTunnelOpenV2Schema.parse(open).v).toBe(2);
  });
  it('rejects unknown fields and mixed authorization versions', () => {
    expect(PeerTcpTunnelOpenV2Schema.safeParse({ ...open, extra: true }).success).toBe(false);
    expect(PeerTcpTunnelOpenV2Schema.safeParse({ ...open, grant: { ...open.grant, payload: { ...open.grant.payload, v: 1 } } }).success).toBe(false);
    expect(PeerTcpTunnelOpenV2Schema.safeParse({ ...open, proof: { ...open.proof, v: 1 } }).success).toBe(false);
  });
});
