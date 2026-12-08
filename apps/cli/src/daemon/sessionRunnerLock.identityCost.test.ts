import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ProcessCensusInput, ProcessCensusSnapshot } from '@/processes/census/processCensus';

const censusCalls: ProcessCensusInput[] = [];

vi.mock('@/processes/census/processCensus', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/processes/census/processCensus')>();
    return {
        ...actual,
        readProcessCensus: vi.fn(async (input: ProcessCensusInput): Promise<ProcessCensusSnapshot> => {
            censusCalls.push(input);
            return {
                status: 'ok',
                capturedAtMs: Date.now(),
                logicalCpus: 4,
                rows: [
                    {
                        pid: process.pid,
                        ppid: 1,
                        start: { startTimeMs: 1_700_000_000_000 },
                        principal: { kind: 'uid', value: '1000' },
                        name: 'node',
                        argv: ['node', 'happier', 'session-host'],
                        memory: null,
                        cpuTimeUs: null,
                        state: 'running',
                    },
                    {
                        pid: 424242,
                        ppid: process.pid,
                        start: { startTimeMs: 1_700_000_005_000 },
                        principal: { kind: 'uid', value: '1000' },
                        name: 'node',
                        argv: ['node', 'happier', 'runner'],
                        memory: null,
                        cpuTimeUs: null,
                        state: 'running',
                    },
                ],
            };
        }),
    };
});

import { acquireSessionRunnerLock, readSessionRunnerLockStatus } from './sessionRunnerLock';
import { persistAcceptedSpawnMarker } from './spawn/persistAcceptedSpawnMarker';
import { readSessionMarker } from './sessionRegistry';
import { readOrCreateDeviceLocalSecretStorage } from './deviceLocalSecretStorage';
import { legacyPidSessionTrackingKey } from './sessions/sessionTrackingKey';

describe('session runner lock and spawn marker process identity cost contracts', () => {
    it('reuses this process lifetime identity across repeated acquireSessionRunnerLock calls instead of re-running process census per session', async () => {
        const home = await mkdtemp(join(tmpdir(), 'happier-runner-lock-cost-'));
        censusCalls.length = 0;
        try {
            const lock1 = await acquireSessionRunnerLock({ sessionId: 'warm-session-1', happyHomeDir: home });
            const lock2 = await acquireSessionRunnerLock({ sessionId: 'warm-session-2', happyHomeDir: home });
            const lock3 = await acquireSessionRunnerLock({ sessionId: 'warm-session-3', happyHomeDir: home });

            expect(lock1.ok).toBe(true);
            expect(lock2.ok).toBe(true);
            expect(lock3.ok).toBe(true);

            // Process birth and command for `process.pid` are immutable for its lifetime:
            // 3 hosted session lock acquisitions must issue at most 1 narrow census read.
            expect(censusCalls).toHaveLength(1);
            expect(censusCalls[0]?.fields).toEqual(['argv']);

            const status3 = await readSessionRunnerLockStatus({ sessionId: 'warm-session-3', happyHomeDir: home });
            expect(status3.ok).toBe(true);
            if (!status3.ok) throw new Error('expected lock status');
            expect(status3.lock.processStartTimeMs).toBe(1_700_000_000_000);
            expect(status3.lock.processCommandHash).toMatch(/^[a-f0-9]{64}$/);

            if (lock1.ok) await lock1.release();
            if (lock2.ok) await lock2.release();
            if (lock3.ok) await lock3.release();
        } finally {
            await rm(home, { recursive: true, force: true });
        }
    });

    it('requests narrow argv-only census fields when persistAcceptedSpawnMarker observes a spawned process', async () => {
        const home = await mkdtemp(join(tmpdir(), 'happier-spawn-marker-cost-'));
        vi.stubEnv('HAPPIER_HOME_DIR', home);
        censusCalls.length = 0;
        try {
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(home, 'fixture-secret.key') });
            const tracked = {
                trackingKey: legacyPidSessionTrackingKey(424242),
                pid: 424242,
                startedBy: 'daemon' as const,
                happySessionId: 'session-narrow-1',
                spawnOptions: {
                    directory: home,
                    backendTarget: { kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const },
                },
            };

            await persistAcceptedSpawnMarker({ trackedSession: tracked, deviceLocalSecretStorage: storage });

            const targetCalls = censusCalls.filter(call => call.pids?.includes(424242));
            expect(targetCalls).toHaveLength(1);
            expect(targetCalls[0]?.fields).toEqual(['argv']);

            const marker = await readSessionMarker(tracked.trackingKey);
            expect(marker).toMatchObject({
                pid: 424242,
                processStartTimeMs: 1_700_000_005_000,
                processCommand: 'node happier runner',
            });
        } finally {
            vi.unstubAllEnvs();
            await rm(home, { recursive: true, force: true });
        }
    });
});
