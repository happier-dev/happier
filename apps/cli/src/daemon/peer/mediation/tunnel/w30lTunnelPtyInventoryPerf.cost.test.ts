import { afterEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import {
    createPeerTcpTunnelRelayAuthorizationSigningInputV2,
    encodePeerTcpTunnelBinaryFrameV2,
    PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
    PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT,
} from '@happier-dev/protocol';

import { registerPeerTcpTunnelRelayTerminator } from './relay';
import { parseWindowsNetstatTcpListeners } from '../../../local/services/inventory/platform/windows';
import { normalizeLocalServiceScan } from '../../../local/services/inventory/scanner';
import { createTerminalUrlDetector } from '../../../../terminal/pty/urlDetection';

const relayKeyPair = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(41));
const trustRoots = [{
    keyId: 'w30l_cli_key_1',
    publicKeyBase64Url: Buffer.from(relayKeyPair.publicKey).toString('base64url'),
}] as const;

function signRelayAuth(tunnelId: string) {
    const payload = {
        v: 2 as const,
        grantId: `cli_grant_${tunnelId}`,
        accountId: 'user_1',
        targetMachineId: 'machine_1',
        flowKind: 'provider_broker' as const,
        routeKind: 'server_relay' as const,
        tunnelId,
        relaySocketId: 'relay_sock_1',
        providerBroker: {
            v: 1 as const,
            kind: 'external_api_key' as const,
            teamId: 'team_1',
            resourceId: 'res_1',
            requestId: 'req_1',
            externalApiKeyId: '11111111-1111-4111-8111-111111111111',
            operationId: null,
            brokerPlacementFingerprint: 'a'.repeat(64),
            assignedAccountId: 'user_1',
            assignedTeamMembershipId: 'mem_1',
        },
        capProfileId: 'provider_broker_application_v1',
        maxFrameBytes: 64 * 1024,
        iat: 1_000,
        exp: 61_000,
        aud: 'happier-tcp-tunnel-relay-authorization' as const,
    };
    const sig = tweetnacl.sign.detached(
        Buffer.from(createPeerTcpTunnelRelayAuthorizationSigningInputV2(payload), 'utf8'),
        relayKeyPair.secretKey,
    );
    return {
        payload,
        signature: {
            keyId: 'w30l_cli_key_1',
            alg: 'Ed25519' as const,
            valueBase64Url: Buffer.from(sig).toString('base64url'),
        },
    };
}

describe('W30-L CLI tunnel, local-service inventory & PTY URL detector hot-path cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('C1: daemon relay terminator decodes each binary tunnel frame once instead of 3 times', async () => {
        const handlers = new Map<string, (payload?: unknown) => Promise<void> | void>();
        const socket = {
            on: vi.fn((event: string, handler: (payload?: unknown) => Promise<void> | void) => {
                handlers.set(event, handler);
            }),
            emit: vi.fn(),
        };
        const writtenChunks: Uint8Array[] = [];
        const terminator = registerPeerTcpTunnelRelayTerminator({
            accountId: 'user_1',
            machineId: 'machine_1',
            socket,
            nowMs: () => 2_000,
            resolveRelayAuthorizationTrustRoots: () => trustRoots,
            resolveProviderBrokerApplicationTarget: async () => ({ port: 4100, localCapability: 'c'.repeat(64) }),
            connectTcp: async () => ({
                write: async (chunk: Uint8Array) => {
                    writtenChunks.push(chunk);
                },
                end: async () => {},
                close: async () => {},
                destroy: () => {},
                onData: () => () => {},
                onEnd: () => () => {},
                onError: () => () => {},
                onClose: () => () => {},
            }),
        });

        const onRelay = handlers.get(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT)!;
        await onRelay({
            v: 1,
            scopeUserId: 'user_1',
            sender: { kind: 'user', socketId: 'relay_sock_1' },
            recipient: { kind: 'machine', machineId: 'machine_1' },
            frame: {
                v: 1,
                kind: 'open',
                open: {
                    v: 1,
                    kind: 'open',
                    tunnelId: 'tunnel_cli_w30l_1',
                    targetMachineId: 'machine_1',
                    routeKind: 'server_relay',
                    selectedEncoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
                    relayAuthorization: signRelayAuth('tunnel_cli_w30l_1'),
                },
            },
        });
        writtenChunks.length = 0;

        const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
        const frames = Array.from({ length: 30 }, (_, idx) => encodePeerTcpTunnelBinaryFrameV2({
            header: {
                version: 2,
                kind: 'data',
                tunnelId: 'tunnel_cli_w30l_1',
                direction: 'client_to_daemon',
                sequence: idx * payload.byteLength,
                payloadLength: payload.byteLength,
            },
            payload,
        }));

        const parseSpy = vi.spyOn(JSON, 'parse');
        for (const frame of frames) {
            await onRelay({
                v: 2,
                scopeUserId: 'user_1',
                sender: { kind: 'user', socketId: 'relay_sock_1' },
                recipient: { kind: 'machine', machineId: 'machine_1' },
                encoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
                frame,
            });
        }

        // Cost contract: 1 decode (1 JSON.parse) per binary frame instead of 3 (90 -> 30).
        expect(parseSpy).toHaveBeenCalledTimes(30);
        // Real-behavior control: every payload chunk reached the TCP destination.
        expect(writtenChunks).toHaveLength(30);
        await terminator.dispose();
    });

    it('C2: parseWindowsNetstatTcpListeners indexes connection stats in O(L+S) with zero per-listener filter scans', () => {
        const lines: string[] = ['Active Connections', '  Proto  Local Address  Foreign Address  State  PID'];
        for (let i = 0; i < 60; i += 1) {
            const port = 3000 + i;
            const host = i % 3 === 0 ? '0.0.0.0' : i % 3 === 1 ? '127.0.0.1' : '[::]';
            lines.push(`  TCP    ${host}:${port}    0.0.0.0:0    LISTENING    ${1000 + i}`);
            for (let c = 0; c < 5; c += 1) {
                const connHost = i % 3 === 2 ? '[::1]' : '127.0.0.1';
                const state = c < 2 ? 'ESTABLISHED' : 'TIME_WAIT';
                lines.push(`  TCP    ${connHost}:${port}    127.0.0.1:${50000 + i * 10 + c}    ${state}    ${2000 + i}`);
            }
        }
        // Add one localized unknown-state listener to verify fail-closed null behavior.
        lines.push('  TCP    127.0.0.1:9999    0.0.0.0:0    ABHOEREN    9999');
        lines.push('  TCP    127.0.0.1:9999    127.0.0.1:60000    VERBUNDEN    9999');
        const output = lines.join('\r\n');

        const filterSpy = vi.spyOn(Array.prototype, 'filter');
        const result = parseWindowsNetstatTcpListeners(output);

        // Cost contract: O(L+S) port index instead of O(L*S) nested Array.filter scans.
        expect(filterSpy).toHaveBeenCalledTimes(0);
        // Real-behavior controls: wildcard, loopback, IPv6 wildcard, and localized unknown state.
        expect(result).toHaveLength(61);
        expect(result[0]?.establishedConnections).toBe(2);
        expect(result[1]?.establishedConnections).toBe(2);
        expect(result[2]?.establishedConnections).toBe(2);
        expect(result[60]?.port).toBe(9999);
        expect(result[60]?.establishedConnections).toBeNull();
    });

    it('C3: normalizeLocalServiceScan skips discarded cwd workspace matching when ownership already supplies workspacePath', () => {
        let workspacePathReads = 0;
        const workspaces = Array.from({ length: 30 }, (_, i) => {
            const p = `/repo/project-${i}`;
            return {
                id: `ws-${i}`,
                get path() {
                    workspacePathReads += 1;
                    return p;
                },
            };
        });
        const listeners = Array.from({ length: 40 }, (_, i) => ({
            address: '127.0.0.1',
            port: 4000 + i,
            protocol: 'tcp' as const,
            pid: 5000 + i,
            establishedConnections: 1,
        }));
        const processes = new Map(listeners.map((l) => [l.pid, {
            pid: l.pid,
            command: 'vite --port ' + l.port,
            cwd: '/repo/project-5/apps/web',
        }]));
        const ownership = listeners.map((l) => ({
            pid: l.pid,
            start: { startTimeMs: 1 },
            owner: { kind: 'session' as const, sessionId: `sess-${l.pid}` },
            ownerEnded: false,
            level: 'proven' as const,
            evidence: [],
            chain: [],
            workspacePath: '/repo/project-5',
        }));

        const sortSpy = vi.spyOn(Array.prototype, 'sort');
        const snapshot = normalizeLocalServiceScan({
            machineId: 'machine_1',
            now: 10_000,
            previous: null,
            listeners,
            processes,
            workspaces,
            ownership,
            internalProcessPids: Array.from({ length: 20 }, (_, i) => 9000 + i),
        });

        // Cost contract: owned listeners with workspacePath never run matchWorkspaceAssociation
        // (only the 1 final snapshot output sort runs, down from 41).
        expect(workspacePathReads).toBe(0);
        expect(sortSpy).toHaveBeenCalledTimes(1);
        expect(snapshot.entries).toHaveLength(40);
        expect(snapshot.entries[0]?.provenance?.workspace).toEqual({
            path: '/repo/project-5',
            association: 'process_tree',
        });

        // Real-behavior control: an unowned listener STILL resolves cwd_containment workspace.
        const unowned = normalizeLocalServiceScan({
            machineId: 'machine_1',
            now: 10_000,
            previous: null,
            listeners: [{ address: '127.0.0.1', port: 4999, protocol: 'tcp', pid: 7777 }],
            processes: new Map([[7777, { pid: 7777, command: 'vite', cwd: '/repo/project-5/sub' }]]),
            workspaces,
            ownership: [],
        });
        expect(unowned.entries[0]?.provenance?.workspace).toEqual({
            id: 'ws-5',
            path: '/repo/project-5',
            association: 'cwd_containment',
        });
    });

    it('C4: createTerminalUrlDetector skips OSC regex on CSI-only PTY chunks while preserving OSC/CSI URL detection', () => {
        const detector = createTerminalUrlDetector({ bufferLimit: 4096 });
        const replaceSpy = vi.spyOn(String.prototype, 'replace');

        for (let i = 0; i < 100; i += 1) {
            const urls = detector.ingest(`\u001b[32mPASS\u001b[0m src/module-${i}.test.ts (12ms)\n`);
            expect(urls).toHaveLength(0);
        }

        // Cost contract: only 1 CSI replace per chunk (100 total), zero OSC replaces (was 200).
        expect(replaceSpy).toHaveBeenCalledTimes(100);

        // Real-behavior control: OSC + CSI wrapped URLs and chunk-split URLs still detected.
        const detected1 = detector.ingest('\u001b]8;;https://example.com/auth\u0007Open https://example.com/oauth/login?code=1\u001b]8;;\u0007 ');
        expect(detected1.map((u) => u.url)).toEqual(['https://example.com/oauth/login?code=1']);
        expect(detector.ingest('Visit https://local.dev/')).toEqual([]);
        expect(detector.ingest('dashboard now\n').map((u) => u.url)).toEqual(['https://local.dev/dashboard']);
    });
});
