import { describe, expect, it } from 'vitest';

import {
  PEER_MEDIATION_RECEIPTS,
  PeerLoopbackEndpointCandidateV1Schema,
  PeerLoopbackProbeResponseV1Schema,
} from './index';

describe('PeerLoopbackEndpointV1', () => {
  it('accepts only loopback endpoint candidates without URL secrets or fragments', () => {
    expect(PeerLoopbackEndpointCandidateV1Schema.parse({
      v: 1,
      routeKind: 'loopback_direct',
      url: 'http://127.0.0.1:3000',
      endpointFingerprint: 'loopback_endpoint_1',
      expiresAt: 10_000,
    })).toMatchObject({
      url: 'http://127.0.0.1:3000',
    });


    for (const url of [
      'http://192.168.1.20:3000',
      'http://0.0.0.0:3000',
      'http://daemon.localhost:3000',
      'http://user:pass@127.0.0.1:3000',
      'http://127.0.0.1:3000?grant=secret',
      'http://127.0.0.1:3000#secret',
      'http://127.0.0.1:3000/peer-mediation/v1/probe',
      'http://127.0.0.1:3000/another-endpoint',
    ]) {
      expect(PeerLoopbackEndpointCandidateV1Schema.safeParse({
        v: 1,
        routeKind: 'loopback_direct',
        url,
        endpointFingerprint: 'loopback_endpoint_1',
        expiresAt: 10_000,
      }).success).toBe(false);
    }
  });

  it('uses the canonical loopback predicate for equivalent IPv6 loopback text', () => {
    expect(PeerLoopbackEndpointCandidateV1Schema.safeParse({
      v: 1,
      routeKind: 'loopback_direct',
      url: 'http://[0:0:0:0:0:0:0:1]:3000',
      endpointFingerprint: 'endpoint-a',
      expiresAt: 123,
    }).success).toBe(true);
  });

  it('validates probe response receipts through the peer-mediation catalog', () => {
    expect(PeerLoopbackProbeResponseV1Schema.parse({
      v: 1,
      ok: true,
      receipt: PEER_MEDIATION_RECEIPTS.routeSelected,
      routeKind: 'loopback_direct',
      flowKind: 'bounded_transfer',
      endpointFingerprint: 'loopback_endpoint_1',
    }).receipt).toBe('peer.route.selected');

    expect(PeerLoopbackProbeResponseV1Schema.parse({
      v: 1,
      ok: false,
      receipt: PEER_MEDIATION_RECEIPTS.routeFallback,
      reasonCode: 'grant_endpoint_mismatch',
    }).receipt).toBe('peer.route.fallback');
  });
});
