import { describe, expect, it } from 'vitest';
import { deriveMlDsa65PublicKey, signMlDsa65 } from '../../../../crypto/mlDsa65.js';
import { verifyPeerTcpTunnelRelayAuthorizationV2 } from './authorization.js';
import * as tunnelRelayModule from './index.js';

type TunnelRelayModule = typeof import('./index');

async function loadTunnelRelayModule(): Promise<TunnelRelayModule | null> {
  return tunnelRelayModule;
}

describe('peer TCP tunnel relay protocol', () => {
  it.each(['team', null])('admits the initial resource-test revision for %s while rejecting invalid revisions and expanded authority', (teamId) => {
    const binding = {
      v: 1, kind: 'resource_test', teamId, resourceId: 'resource',
      requestId: 'request', actorAccountId: 'actor', expectedResourceRevision: 0,
      application: { agentTargetKey: 'agent:happier.agent.codex/codex',
        implementationIdentity: { pluginId: 'happier.provider.openai', localId: 'openai' },
        endpointTemplateId: 'responses', protocol: 'openai-responses' },
      source: { v: 1, kind: 'provider_connection', connectionId: 'connection',
        connectionSecurityFingerprint: 'connection-security:v1:initial', credentialSlotId: 'apiKey' },
    };
    const schema = tunnelRelayModule.ProviderBrokerResourceTestRelayBindingV1Schema;
    expect(schema.safeParse(binding).success).toBe(true);
    for (const expectedResourceRevision of [-1, 0.5, NaN, Infinity]) {
      expect(schema.safeParse({ ...binding, expectedResourceRevision }).success).toBe(false);
    }
    expect(schema.safeParse({ ...binding, extraAuthority: true }).success).toBe(false);
    expect(schema.safeParse({ ...binding, application: { ...binding.application, extraAuthority: true } }).success).toBe(false);
    expect(schema.safeParse({ ...binding, source: { ...binding.source, extraAuthority: true } }).success).toBe(false);
  });

  it('binds Provider-broker relay authorization to an application request without a TCP destination', async () => {
    const mod = await loadTunnelRelayModule();
    const parsed = mod?.PeerTcpTunnelRelayAuthorizationPayloadV2Schema.safeParse({
      v: 2,
      grantId: 'relay_grant_provider_1',
      accountId: 'custodian_1',
      targetMachineId: 'machine_1',
      flowKind: 'provider_broker',
      routeKind: 'server_relay',
      tunnelId: 'tun_provider_1',
      providerBroker: {
        v: 1,
        kind: 'external_api_key',
        teamId: 'team_1',
        resourceId: 'resource_1',
        requestId: 'request_1',
        externalApiKeyId: '550e8400-e29b-41d4-a716-446655440000',
        operationId: '550e8400-e29b-41d4-a716-446655440001',
        brokerPlacementFingerprint: 'a'.repeat(64),
        assignedAccountId: 'account_1',
        assignedTeamMembershipId: 'membership_1',
      },
      relaySocketId: 'relay_socket_1',
      capProfileId: 'provider_broker',
      maxFrameBytes: 64 * 1024,
      maxIdleMs: 300_000,
      maxDurationMs: 300_000,
      maxTotalBytes: 16 * 1024 * 1024,
      iat: 1_000,
      exp: 301_000,
      aud: 'happier-tcp-tunnel-relay-authorization',
    });

    expect(parsed?.success).toBe(true);
    expect(parsed?.success ? parsed.data : null).not.toHaveProperty('destination');
  });
  it('parses server relay envelopes without reusing transfer relay envelopes', async () => {
    const mod = await loadTunnelRelayModule();
    const parsed = mod?.PeerTcpTunnelRelayEnvelopeV1Schema.safeParse({
      v: 1,
      scopeUserId: 'user_1',
      sender: { kind: 'user' },
      recipient: { kind: 'machine', machineId: 'machine_1' },
      frame: {
        v: 1,
        kind: 'abort',
        tunnelId: 'tun_1',
        reasonCode: 'relay_disabled_by_server_policy',
      },
    });

    expect(parsed?.success).toBe(true);
    expect(mod?.PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT).toBe('peer:tunnel:v1');
  });

  it('parses same-event binary relay envelopes for negotiated V2 tunnel frames', async () => {
    const mod = await loadTunnelRelayModule();
    const binaryFrame = new Uint8Array([0, 0, 0, 2, 123, 125]);

    const parsed = mod?.PeerTcpTunnelRelayBinaryEnvelopeV2Schema.safeParse({
      v: 2,
      scopeUserId: 'user_1',
      sender: { kind: 'user' },
      recipient: { kind: 'machine', machineId: 'machine_1' },
      encoding: 'binary_frame_v2',
      frame: binaryFrame,
    });

    expect(parsed?.success).toBe(true);
    expect(mod?.PeerTcpTunnelRelayEnvelopeSchema.safeParse(parsed?.success ? parsed.data : null).success).toBe(true);
    expect(mod?.PeerTcpTunnelRelayBinaryEnvelopeV2Schema.safeParse({
      v: 2,
      scopeUserId: 'user_1',
      sender: { kind: 'user' },
      recipient: { kind: 'machine', machineId: 'machine_1' },
      encoding: 'binary_frame_v2',
      frame: Buffer.from(binaryFrame),
    }).success).toBe(true);
    const browserArrayBuffer = binaryFrame.buffer.slice(
      binaryFrame.byteOffset,
      binaryFrame.byteOffset + binaryFrame.byteLength,
    );
    const browserParsed = mod?.PeerTcpTunnelRelayBinaryEnvelopeV2Schema.safeParse({
      v: 2,
      scopeUserId: 'user_1',
      sender: { kind: 'machine', machineId: 'machine_1' },
      recipient: { kind: 'user' },
      encoding: 'binary_frame_v2',
      frame: browserArrayBuffer,
    });
    expect(browserParsed?.success).toBe(true);
    expect(browserParsed?.success ? browserParsed.data.frame : null).toBeInstanceOf(Uint8Array);
    expect(mod?.PeerTcpTunnelRelayBinaryEnvelopeV2Schema.safeParse({
      v: 2,
      scopeUserId: 'user_1',
      sender: { kind: 'user' },
      recipient: { kind: 'machine', machineId: 'machine_1' },
      encoding: 'binary_frame_v2',
      frame: 'not-binary',
    }).success).toBe(false);
  });

  it('requires server relay opens to carry authorization bound to the tunnel and destination', async () => {
    const mod = await loadTunnelRelayModule();
    const authorization = {
      payload: {
        v: 2,
        grantId: 'relay_grant_1',
        accountId: 'user_1',
        targetMachineId: 'machine_1',
        flowKind: 'tcp_tunnel',
        routeKind: 'server_relay',
        tunnelId: 'tun_1',
        relaySocketId: 'relay_socket_1',
        destination: { host: '127.0.0.1', port: 3000 },
        capProfileId: 'interactive',
        maxFrameBytes: 64 * 1024,
        iat: 1_000,
        exp: 301_000,
        aud: 'happier-tcp-tunnel-relay-authorization',
      },
      signature: {
        keyId: 'relay_key_1',
        alg: 'ml-dsa-65',
        valueBase64Url: 'AbCdEf012_-',
      },
    } as const;

    const openEnvelope = {
      v: 1,
      scopeUserId: 'user_1',
      sender: { kind: 'user' },
      recipient: { kind: 'machine', machineId: 'machine_1' },
      frame: {
        v: 1,
        kind: 'open',
        open: {
          v: 1,
          kind: 'open',
          tunnelId: 'tun_1',
          targetMachineId: 'machine_1',
          routeKind: 'server_relay',
          destination: { host: '127.0.0.1', port: 3000 },
          relayAuthorization: authorization,
        },
      },
    } as const;

    expect(mod?.PeerTcpTunnelRelayEnvelopeV1Schema.safeParse(openEnvelope).success).toBe(true);
    expect(mod?.PeerTcpTunnelRelayEnvelopeV1Schema.safeParse({
      ...openEnvelope,
      frame: {
        ...openEnvelope.frame,
        open: {
          ...openEnvelope.frame.open,
          relayAuthorization: undefined,
        },
      },
    }).success).toBe(false);
    expect(mod?.PeerTcpTunnelRelayEnvelopeV1Schema.safeParse({
      ...openEnvelope,
      frame: {
        ...openEnvelope.frame,
        open: {
          ...openEnvelope.frame.open,
          destination: { host: '127.0.0.1', port: 5173 },
        },
      },
    }).success).toBe(false);
  });

  it('strictly verifies V2 relay authorizations with the relay socket id inside the signature', async () => {
    const mod = await loadTunnelRelayModule();
    if (!mod) throw new Error('Expected the tunnel relay module');

    const keyPair = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(12)), secretKey: new Uint8Array(32).fill(12) };
    const payload = {
      v: 2,
      grantId: 'relay_grant_v2_1',
      accountId: 'user_1',
      targetMachineId: 'machine_1',
      flowKind: 'tcp_tunnel',
      routeKind: 'server_relay',
      tunnelId: 'tun_v2_1',
      relaySocketId: 'relay_socket_a',
      destination: { host: '127.0.0.1', port: 3000 },
      capProfileId: 'interactive',
      maxFrameBytes: 64 * 1024,
      iat: 1_000,
      exp: 301_000,
      aud: 'happier-tcp-tunnel-relay-authorization',
    } as const;
    const authorization = {
      payload,
      signature: {
        keyId: 'relay_key_1',
        alg: 'ml-dsa-65',
        valueBase64Url: Buffer.from(signMlDsa65(
          new TextEncoder().encode(mod.createPeerTcpTunnelRelayAuthorizationSigningInputV2(payload)),
          keyPair.secretKey,
        )).toString('base64url'),
      },
    } as const;
    const trustRoots = [{
      keyId: 'relay_key_1',
      publicKey: Buffer.from(keyPair.publicKey).toString('base64url'),
    }];

    expect(verifyPeerTcpTunnelRelayAuthorizationV2({
      authorization,
      nowMs: 2_000,
      trustRoots,
    })).toEqual({ valid: true, payload });
    expect(verifyPeerTcpTunnelRelayAuthorizationV2({
      authorization,
      nowMs: 2_000,
      trustRoots: [{ ...trustRoots[0], expiresAt: 2_000 }],
    })).toEqual({ valid: false, reasonCode: 'unknown_key' });
    expect(verifyPeerTcpTunnelRelayAuthorizationV2({
      authorization: {
        ...authorization,
        payload: { ...payload, relaySocketId: 'relay_socket_b' },
      },
      nowMs: 2_000,
      trustRoots,
    })).toEqual({ valid: false, reasonCode: 'bad_signature' });
    expect(mod.PeerTcpTunnelRelayAuthorizationV2Schema.safeParse({
      ...authorization,
      payload: { ...payload, unexpected: true },
    }).success).toBe(false);
    expect(mod.PeerTcpTunnelRelayAuthorizationV2Schema.safeParse({
      ...authorization,
      payload: { ...payload, destination: { ...payload.destination, unexpected: true } },
    }).success).toBe(false);
    expect(mod.PeerTcpTunnelRelayAuthorizationV2Schema.safeParse({
      ...authorization,
      payload: { ...payload, relaySocketId: 's'.repeat(mod.PEER_TCP_TUNNEL_RELAY_SOCKET_ID_MAX_LENGTH + 1) },
    }).success).toBe(false);
    expect(verifyPeerTcpTunnelRelayAuthorizationV2({
      authorization: {
        ...authorization,
        payload: { ...payload, v: 1 },
      },
      nowMs: 2_000,
      trustRoots,
    })).toEqual({ valid: false, reasonCode: 'authorization_invalid' });
  });

  it('accepts only application-bound Voice media relay authority', async () => {
    const mod = await loadTunnelRelayModule();

    const parsed = mod?.PeerTcpTunnelRelayEnvelopeV1Schema.safeParse({
      v: 1,
      scopeUserId: 'user_1',
      sender: { kind: 'user' },
      recipient: { kind: 'machine', machineId: 'machine_1' },
      frame: {
        v: 1,
        kind: 'open',
        open: {
          v: 1,
          kind: 'open',
          tunnelId: 'voice-media:machine_1:request_1',
          targetMachineId: 'machine_1',
          routeKind: 'server_relay',
          destination: { host: '127.0.0.1', port: 3000 },
          relayAuthorization: {
            payload: {
              v: 2,
              grantId: 'relay_grant_voice_1',
              accountId: 'user_1',
              targetMachineId: 'machine_1',
              flowKind: 'voice_media',
              routeKind: 'server_relay',
              tunnelId: 'voice-media:machine_1:request_1',
              applicationKind: 'speech_transcription',
              applicationAttemptId: 'request_1',
              applicationAuthorityDigest: `sha256:${'ab'.repeat(32)}`,
              relaySocketId: 'relay_socket_1',
              destination: { host: '127.0.0.1', port: 3000 },
              capProfileId: 'machine_live_stream_relay_caps_v1',
              maxFrameBytes: 32_000,
              maxIdleMs: 30_000,
              maxDurationMs: 60_000,
              maxTotalBytes: 128_000,
              iat: 1_000,
              exp: 61_000,
              aud: 'happier-tcp-tunnel-relay-authorization',
            },
            signature: {
              keyId: 'relay_key_1',
              alg: 'ml-dsa-65',
              valueBase64Url: 'AbCdEf012_-',
            },
          },
        },
      },
    });

    expect(parsed?.success).toBe(true);
    expect(mod?.PeerTcpTunnelRelayAuthorizationPayloadV2Schema.safeParse({
      ...(parsed?.success ? parsed.data.frame.kind === 'open'
        ? parsed.data.frame.open.relayAuthorization?.payload
        : {}
      : {}),
      applicationKind: undefined,
    }).success).toBe(false);
  });
});
