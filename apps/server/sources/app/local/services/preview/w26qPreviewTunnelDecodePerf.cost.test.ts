import { describe, expect, it, vi } from 'vitest';
import type { LocalServicePreviewResourceV1, PeerTcpTunnelRelayEnvelope } from '@happier-dev/protocol';
import {
    encodePeerTcpTunnelBinaryFrameV2,
    PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
    PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT,
} from '@happier-dev/protocol';

const decodeSpy = vi.hoisted(() => ({ count: 0 }));

vi.mock('@happier-dev/protocol/machines/peer/mediation/tunnel/v2', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/protocol/machines/peer/mediation/tunnel/v2')>();
    return {
        ...actual,
        decodePeerTcpTunnelBinaryFrameV2: (...args: Parameters<typeof actual.decodePeerTcpTunnelBinaryFrameV2>) => {
            decodeSpy.count += 1;
            return actual.decodePeerTcpTunnelBinaryFrameV2(...args);
        },
    };
});

import { FEATURE_ENV_KEYS } from '@/app/features/catalog/featureEnvSchema';
import { peerMediationGrantSigningEnv } from '@/testkit/env';
import { createLocalServicePreviewTunnelOpener } from './tunnel';

const preview: LocalServicePreviewResourceV1 = {
    previewId: 'preview_w26q',
    sessionId: 'session_w26q',
    machineId: 'machine_w26q',
    owner: { kind: 'session', id: 'session_w26q' },
    target: { scheme: 'http', host: '127.0.0.1', port: 5173 },
    initialPath: { pathname: '/', search: '' },
    display: { title: 'Vite App', addressLabel: '127.0.0.1:5173' },
    originMode: 'host',
};

describe('W26-Q server preview tunnel relay decode cost contract', () => {
    it('decodes each incoming binary V2 preview frame exactly once (not twice across tunnel + substream)', async () => {
        const sent: PeerTcpTunnelRelayEnvelope[] = [];
        const handlers = new Set<(envelope: PeerTcpTunnelRelayEnvelope) => void>();
        const openTunnel = createLocalServicePreviewTunnelOpener({
            env: {
                ...peerMediationGrantSigningEnv(),
                [FEATURE_ENV_KEYS.machinesTunnelServerRoutedEnabled]: '1',
                [FEATURE_ENV_KEYS.machinesTunnelAllowedPorts]: '5173',
            },
            resolvePreviewAccountId: () => 'account_w26q',
            createRelayTransport: () => ({
                relaySocketId: 'relay_w26q',
                send: (event, envelope) => {
                    expect(event).toBe(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT);
                    sent.push(envelope);
                },
                subscribe: (handler) => {
                    handlers.add(handler);
                    return () => { handlers.delete(handler); };
                },
                close: () => undefined,
            }),
        });

        const stream = await openTunnel({ preview });
        const frameCount = 25;
        decodeSpy.count = 0;

        let receivedChunks = 0;
        let receivedBytes = 0;
        const readerDone = (async () => {
            for await (const chunk of stream.read()) {
                receivedChunks += 1;
                receivedBytes += chunk.byteLength;
            }
        })();

        const payload = new TextEncoder().encode('hello-preview-chunk');
        for (let seq = 0; seq < frameCount; seq += 1) {
            const envelope: PeerTcpTunnelRelayEnvelope = {
                v: 2,
                scopeUserId: 'account_w26q',
                sender: { kind: 'machine', machineId: preview.machineId },
                recipient: { kind: 'user' },
                encoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
                frame: encodePeerTcpTunnelBinaryFrameV2({
                    header: {
                        version: 2,
                        kind: 'data',
                        tunnelId: stream.tunnelId,
                        substreamId: stream.substreamId,
                        direction: 'daemon_to_client',
                        sequence: seq * payload.byteLength,
                        payloadLength: payload.byteLength,
                    },
                    payload,
                }),
            };
            for (const handler of handlers) handler(envelope);
            await new Promise<void>((resolve) => setImmediate(resolve));
        }

        const closeEnvelope: PeerTcpTunnelRelayEnvelope = {
            v: 2,
            scopeUserId: 'account_w26q',
            sender: { kind: 'machine', machineId: preview.machineId },
            recipient: { kind: 'user' },
            encoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
            frame: encodePeerTcpTunnelBinaryFrameV2({
                header: {
                    version: 2,
                    kind: 'close',
                    tunnelId: stream.tunnelId,
                    substreamId: stream.substreamId,
                    halfClose: true,
                    reasonCode: 'daemon_write_complete',
                    payloadLength: 0,
                },
            }),
        };
        for (const handler of handlers) handler(closeEnvelope);
        await readerDone;

        expect(receivedChunks).toBe(frameCount);
        expect(receivedBytes).toBe(frameCount * payload.byteLength);

        // Cost contract: 1 decode per incoming frame (25 data + 1 close = 26; BEFORE: 2x = 52!).
        expect(decodeSpy.count).toBe(frameCount + 1);

        await stream.close();
    });
});
