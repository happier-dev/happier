import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { buildVoiceConversationBirthMetadataV1 } from '@happier-dev/protocol/voice/voiceConversationBirthV1';
import { afterEach, expect, it, vi } from 'vitest';

import { configuration, reloadConfiguration } from '@/configuration';
import { writeExecutionRunMarker } from '@/daemon/executionRunRegistry';
import { listSessionMarkers, writeSessionMarker } from '@/daemon/sessionRegistry';
import { mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { buildTrackedSessionFromMarker } from '@/daemon/sessions/trackedSessionFromMarker';
import type { StoredCredentials } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { logger } from '@/ui/logger';
import { createDaemonSessionMutationCustody } from '../connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import { startDaemonSessionControlRuntime } from './startDaemonSessionControlRuntime';

const launches = vi.hoisted(() => vi.fn(() => { throw new Error('No OS process in this test'); }));
// The listener and OS subprocess launch are external boundaries.
vi.mock('node:child_process', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:child_process')>();
    const blockedLaunches = { spawn: launches, fork: launches, exec: launches, execFile: launches,
        spawnSync: launches, execSync: launches, execFileSync: launches };
    return { ...actual, ...blockedLaunches, default: { ...actual, ...blockedLaunches } };
});
vi.mock('@/daemon/controlServer', () => ({
    startDaemonControlServer: vi.fn(async () => ({ port: 44323, stop: async () => {} })),
}));

const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
afterEach(() => {
    envScope.restore();
    reloadConfiguration();
    vi.restoreAllMocks();
});

it('starts only the Sessions in use again after their computer restarted, not every ended Voice conversation', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-voice-restart-'));
    envScope.patch({ HAPPIER_HOME_DIR: home });
    reloadConfiguration();
    const pid = 2147482912;
    const voice = buildVoiceConversationBirthMetadataV1({ initialVoiceConversation: { scope: { v: 1, kind: 'voice_home' } } });
    const sessions = [
        { id: 'voice-ended-1', metadata: voice, run: 'cancelled' as const },
        { id: 'voice-ended-2', metadata: voice, run: 'cancelled' as const },
        { id: 'voice-in-a-call', metadata: voice, run: 'running' as const },
        { id: 'ordinary', metadata: {}, run: 'cancelled' as const },
    ];
    for (const [index, session] of sessions.entries()) {
        await writeSessionMarker({ trackingKey: mintSessionTrackingKey(), pid, processStartTimeMs: 1000, happySessionId: session.id,
            startedBy: 'daemon', respawn: { version: 1, directory: home },
            metadata: { ...createTestMetadata({ hostPid: pid, flavor: 'claude', happyHomeDir: home }), ...session.metadata } });
        await writeExecutionRunMarker({ pid, runId: `run-${index}`, happySessionId: session.id, callId: `call-${index}`,
            sidechainId: `side-${index}`, intent: 'voice_agent', runClass: 'long_lived', retentionPolicy: 'resumable',
            backendTarget: { kind: 'backend', backendId: 'claude' }, status: session.run, startedAtMs: 1, updatedAtMs: 2,
            ...(session.run === 'running' ? {} : { finishedAtMs: 2 }) });
    }
    const tracked = (await listSessionMarkers()).map(marker => buildTrackedSessionFromMarker({
        marker, startedByFallback: 'daemon', spawnOptions: { directory: home, existingSessionId: marker.happySessionId } }));
    expect(tracked).toHaveLength(sessions.length);
    const trackedSessions = new Map(tracked.map(session => [session.trackingKey, session]));

    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
        if (String(url).endsWith('/v1/account/encryption/currentness')) {
            return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        }
        const id = String(url).split('/').at(-1)!;
        return { status: 200, data: V2SessionByIdResponseSchema.parse({ session: {
            id, seq: 1, createdAt: 1000, updatedAt: 1100, active: false, activeAt: 1000, encryptionMode: 'plain', metadata: '{}',
            metadataVersion: 0, agentState: null, agentStateVersion: 0, dataEncryptionKey: null } }) };
    });
    const debug = vi.spyOn(logger, 'debug');
    const credentials = { token: 'fixture-custodian', encryption: null } satisfies StoredCredentials;
    const mutationCustody = createDaemonSessionMutationCustody({ credentials });
    const runtime = await startDaemonSessionControlRuntime({
        machineId: 'machine-voice-restart', serverId: configuration.activeServerId,
        serverBaseUrl: configuration.apiServerUrl, externalActionAccountId: 'custodian-account',
        credentials, daemonSessionMutationCustody: mutationCustody,
        connectedServicesMaterializationBaseDir: join(home, 'connected-services'),
        api: {} as never,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home-voice-restart', machineId: 'machine-voice-restart' }),
        getConnectedServiceRefreshCoordinator: () => null, getConnectedServiceQuotasCoordinator: () => null,
        trackedSessionsByKey: trackedSessions, spawnAwaiterByKey: new Map(), spawnResultResolverByKey: new Map(),
        spawnWebhookTimeoutByKey: new Map(), getApiMachineForSessions: () => null,
        spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
        connectedServicesRestartRequestedSessions: new Set(),
        startupTerminalRecovery: { disconnectedTerminalHostCandidates: [], unresolvedTerminalHostSessionIds: [] },
        beforeShutdown: async () => {}, onHappySessionWebhook: async () => {}, requestShutdown: () => {},
        processEnv: { HAPPIER_DAEMON_SESSION_RESPAWN_BASE_DELAY_MS: '50', HAPPIER_DAEMON_SESSION_RESPAWN_MAX_DELAY_MS: '50',
            HAPPIER_DAEMON_SESSION_RESPAWN_JITTER_MS: '0', HAPPIER_DAEMON_SESSION_RESPAWN_MAX_ATTEMPTS: '1' },
    });
    try {
        await runtime.onChildExited(pid, { reason: 'process-missing', code: null, signal: null });
        const startedAgain = () => sessions.map(({ id }) => id).filter(id => debug.mock.calls.some(([message]) =>
            String(message).startsWith(`[DAEMON RUN] Respawning runner for session ${id} `)));
        await vi.waitFor(() => expect(startedAgain()).toEqual(expect.arrayContaining(['voice-in-a-call', 'ordinary'])), { timeout: 10_000 });
        expect(startedAgain()).toEqual(['voice-in-a-call', 'ordinary']);
        expect([...trackedSessions.values()].map(session => session.happySessionId)).not.toContain('voice-ended-1');
    } finally {
        await runtime.stopControlServer();
        await mutationCustody.close();
        await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
});
