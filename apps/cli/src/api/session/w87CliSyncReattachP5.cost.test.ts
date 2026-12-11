import { describe, expect, it, vi } from 'vitest';
import {
    accountWakeNeedsHostChangesRead,
    registerAccountWakeConsumer,
    runSessionChangesSyncOnConnect,
} from './sessionChangesSyncOnConnect';
import {
    adoptLiveDaemonSessionsFromProcesses,
    adoptSessionsFromMarkers,
} from '@/daemon/reattach';
import * as sessionRegistry from '@/daemon/sessionRegistry';
import { configuration } from '@/configuration';
import { projectPath } from '@/projectPath';
import { legacyPidSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';

vi.mock('@/daemon/sessionRegistry', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/daemon/sessionRegistry')>();
    return {
        ...actual,
        writeSessionMarker: vi.fn(async () => {}),
    };
});

describe('W87 P5 CLI real-time wake & daemon startup reattach cost contracts', () => {
    it('accountWakeNeedsHostChangesRead parses pushed rows once across 100 consumers on one Account and isolates Accounts', () => {
        const tokenA = 'w87-wake-token-a';
        const tokenB = 'w87-wake-token-b';
        const releases: Array<() => void> = [];
        try {
            for (let i = 0; i < 100; i += 1) {
                releases.push(registerAccountWakeConsumer(tokenA, {
                    sessionId: `sess-a-${i}`,
                    receivesWakes: () => true,
                    sessionPushesCurrent: () => true,
                }));
            }
            releases.push(registerAccountWakeConsumer(tokenB, {
                sessionId: 'sess-b-0',
                receivesWakes: () => true,
                sessionPushesCurrent: () => true,
            }));

            let rowsGetterReads = 0;
            const rowsPayload = {
                v: 1,
                after: 10,
                page: {
                    nextCursor: 11,
                    full: false,
                    changes: [
                        { cursor: 11, kind: 'session', entityId: 'sess-a-99', changedAt: 1000 },
                    ],
                },
            };
            const body: Record<string, unknown> = {
                t: 'account-change',
                changeKinds: ['session'],
                entityIds: ['sess-a-99'],
            };
            Object.defineProperty(body, 'rows', {
                enumerable: true,
                get() {
                    rowsGetterReads += 1;
                    return rowsPayload;
                },
            });
            const wake = { body };

            expect(accountWakeNeedsHostChangesRead({ token: tokenA, wake })).toBe(true);
            expect(rowsGetterReads).toBeLessThanOrEqual(2);

            const nonPushedWake = {
                body: { t: 'account-change', changeKinds: ['session'], entityIds: ['sess-a-99'] },
            };
            expect(accountWakeNeedsHostChangesRead({ token: tokenB, wake: nonPushedWake })).toBe(false);

            const malformedWake = {
                body: { t: 'account-change', changeKinds: ['machine'], entityIds: ['m1'], rows: { v: 1, after: 'bad' } },
            };
            expect(accountWakeNeedsHostChangesRead({ token: tokenB, wake: malformedWake })).toBe(true);
        } finally {
            for (const release of releases) release();
        }
    });

    it('runSessionChangesSyncOnConnect coalesces 40 contiguous held pushed pages in linear pass', async () => {
        const token = 'w87-coalesce-token';
        const release = registerAccountWakeConsumer(token, {
            sessionId: 'sess-coalesce',
            receivesWakes: () => true,
            sessionPushesCurrent: () => false,
        });
        try {
            for (let c = 1; c <= 40; c += 1) {
                const wake = {
                    body: {
                        t: 'account-change',
                        changeKinds: ['session'],
                        entityIds: ['sess-coalesce'],
                        rows: {
                            v: 1,
                            after: c - 1,
                            page: {
                                nextCursor: c,
                                full: false,
                                changes: [{ cursor: c, kind: 'session', entityId: 'sess-coalesce', changedAt: 100 + c }],
                            },
                        },
                    },
                };
                expect(accountWakeNeedsHostChangesRead({ token, wake })).toBe(true);
            }
            let writtenCursor = 0;
            let snapshotCalls = 0;
            await runSessionChangesSyncOnConnect({
                reason: 'live',
                token,
                sessionId: 'sess-coalesce',
                lastObservedMessageSeq: 0,
                getAccountId: async () => 'acc-1',
                readChangesCursor: async () => 0,
                writeChangesCursor: async (_acc, cursor) => { writtenCursor = cursor; },
                catchUpSessionMessages: async () => {},
                syncSessionSnapshotFromServer: async () => { snapshotCalls += 1; return true; },
                onDebug: () => {},
            });
            expect(writtenCursor).toBe(40);
            expect(snapshotCalls).toBe(1);
        } finally {
            release();
        }
    });

    it('adoptLiveDaemonSessionsFromProcesses overlaps readProcessIdentityByPid across unmarked processes', async () => {
        const count = 12;
        let inFlight = 0;
        let peakInFlight = 0;
        const ownedCmd = `${projectPath()}/src/index.ts codex --started-by daemon`;
        const scopeEnv = {
            HAPPIER_HOME_DIR: configuration.happyHomeDir,
            HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: process.env.HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID || configuration.activeServerId,
        };
        const processes = Array.from({ length: count }, (_, i) => ({
            pid: 5000 + i,
            type: 'daemon-spawned-session' as const,
            command: ownedCmd,
            daemonOwnershipEnvironmentVariables: scopeEnv,
        }));
        const tracked = new Map<SessionTrackingKey, TrackedSession>();
        const adopted = await adoptLiveDaemonSessionsFromProcesses({
            happyProcesses: processes,
            markedPids: new Set(),
            trackedSessionsByKey: tracked,
            readProcessIdentityByPidFn: async (pid) => {
                inFlight += 1;
                peakInFlight = Math.max(peakInFlight, inFlight);
                await new Promise((r) => setTimeout(r, 15));
                inFlight -= 1;
                return {
                    pid,
                    command: ownedCmd,
                    processStartTimeMs: 1000 + pid,
                };
            },
        });
        expect(adopted).toBe(count);
        expect(tracked.size).toBe(count);
        expect(peakInFlight).toBeGreaterThanOrEqual(6);
    });

    it('adoptSessionsFromMarkers avoids redundant command hashing and rejects corrupt markers cleanly', async () => {
        const count = 10;
        const happyProcesses = [];
        const processIdentityByPid = new Map();
        const markers = [];

        for (let i = 0; i < count; i += 1) {
            const pid = 7000 + i;
            const sessionId = `sess-reattach-${i}`;
            const command = `happier codex --started-by daemon --existing-session ${sessionId}`;
            const cmdHash = sessionRegistry.hashProcessCommand(command);
            happyProcesses.push({ pid, command, type: 'daemon-spawned-session' as const });
            processIdentityByPid.set(pid, { pid, command, processStartTimeMs: 2000 + i });
            // Marker without processStartTimeMs hits the precomputed hash path (previously re-hashed on line 284)
            markers.push({
                trackingKey: legacyPidSessionTrackingKey(pid),
                pid,
                happySessionId: sessionId,
                happyHomeDir: '/tmp/happy-home',
                createdAt: 1,
                updatedAt: 1,
                startedBy: 'daemon' as const,
                cwd: '/workspace',
                processCommandHash: cmdHash,
                respawn: {
                    version: 1 as const,
                    directory: '/workspace',
                    backendTarget: { kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const },
                },
            });
        }
        const corruptPid = 7999;
        const corruptCmd = 'happier codex --started-by daemon --existing-session corrupt';
        happyProcesses.push({ pid: corruptPid, command: corruptCmd, type: 'daemon-spawned-session' as const });
        processIdentityByPid.set(corruptPid, { pid: corruptPid, command: corruptCmd, processStartTimeMs: 9999 });
        markers.push({
            trackingKey: legacyPidSessionTrackingKey(corruptPid),
            pid: corruptPid,
            happySessionId: 'sess-corrupt',
            happyHomeDir: '/tmp/happy-home',
            createdAt: 1,
            updatedAt: 1,
            startedBy: 'daemon' as const,
            cwd: '/workspace',
            processStartTimeMs: 9999,
            processCommandHash: sessionRegistry.hashProcessCommand(corruptCmd),
            respawn: { version: 999, invalid: true } as any,
        });

        let commandReads = 0;
        for (const [pid, ident] of processIdentityByPid.entries()) {
            const rawCmd = ident.command;
            const wrapped = { pid: ident.pid, processStartTimeMs: ident.processStartTimeMs };
            Object.defineProperty(wrapped, 'command', {
                enumerable: true,
                get() { commandReads += 1; return rawCmd; },
            });
            processIdentityByPid.set(pid, wrapped);
        }

        const tracked = new Map<SessionTrackingKey, TrackedSession>();
        const res = await adoptSessionsFromMarkers({
            markers,
            happyProcesses,
            processIdentityByPid,
            trackedSessionsByKey: tracked,
        });

        expect(res.adopted).toBe(count);
        expect(tracked.size).toBe(count);
        expect(tracked.has(legacyPidSessionTrackingKey(corruptPid))).toBe(false);
        // Previously read .command twice per identity in happyPidToCommandHash + re-hash on line 284 + line 313 (> 4 per marker).
        // With cached hash reuse, <= 3 reads per marker (once for initial map filter+hash, once for processCommand).
        expect(commandReads).toBeLessThanOrEqual(count * 3 + 3);
    });
});
