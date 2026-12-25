import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { afterEach, expect, it, vi } from 'vitest';

import { configuration, reloadConfiguration } from '@/configuration';
import { readOrCreateInstallationIdentitySync } from '@/daemon/identity/store';
import type { StoredCredentials } from '@/persistence';
import { writeSessionMarker } from '@/daemon/sessionRegistry';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { logger } from '@/ui/logger';
import { createDaemonSessionMutationCustody } from '../connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import type { TrackedSession } from '../types';
import { startDaemonSessionControlRuntime } from './startDaemonSessionControlRuntime';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

const launches = vi.hoisted(() => vi.fn(() => { throw new Error('Unexpected OS process launch'); }));
// The listener and OS subprocess launch are external boundaries. Never launch a
// real Agent if the composed respawn preflight regresses.
vi.mock('node:child_process', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:child_process')>();
    const blockedLaunches = { spawn: launches, fork: launches, exec: launches, execFile: launches,
        spawnSync: launches, execSync: launches, execFileSync: launches };
    return { ...actual, ...blockedLaunches, default: { ...actual, ...blockedLaunches } };
});
vi.mock('@/daemon/controlServer', () => ({
    startDaemonControlServer: vi.fn(async () => ({ port: 44322, stop: async () => {} })),
}));

const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
afterEach(() => {
    envScope.restore();
    reloadConfiguration();
    vi.restoreAllMocks();
    launches.mockClear();
});

it.each(['custodian', 'foreign-requester', 'gives-up', 'guest-message-waits'] as const)('checks the retained startup failure under %s Account custody before respawn', async (account) => {
    const home = await mkdtemp(join(tmpdir(), 'happier-startup-failure-'));
    envScope.patch({ HAPPIER_HOME_DIR: home });
    reloadConfiguration();
    const sessionId = 'session-startup-dependency-' + account;
    const pid = 2147482911;
    const tracked: TrackedSession = {
        trackingKey: legacyPidSessionTrackingKey(pid), pid, startedBy: 'daemon', happySessionId: sessionId, processStartTimeMs: 1000,
        spawnOptions: { directory: home, existingSessionId: sessionId },
        happySessionMetadataFromLocalWebhook: createTestMetadata({ hostPid: pid, flavor: 'claude', happyHomeDir: home }),
        ...(account === 'foreign-requester' ? { requesterWorkAttributionV1: {
            accountId: 'foreign-account', serverId: configuration.activeServerId,
            machineId: 'machine-startup-failure', installationId: 'foreign-installation',
        } } : {}),
    };
    const waitingMessage = { requestId: 'waiting-message', requestedAt: 1050 };
    const { installationId } = readOrCreateInstallationIdentitySync();
    const messageAccountId = account === 'guest-message-waits' ? 'guest-account' : 'custodian-account';
    if (account === 'guest-message-waits') {
        // Another person's Session without their sign-in here: this Machine holds only the start their Home signed.
        const target = { serverIdentityId: 'home-startup-failure', accountId: messageAccountId, machineId: 'machine-startup-failure', installationId };
        tracked.scopedSessionRequester = { homeServerIdentityId: target.serverIdentityId, sessionKeyDigest: 'c'.repeat(64),
            attribution: { serverId: target.serverIdentityId, accountId: target.accountId, machineId: target.machineId, installationId },
            start: { v: 1, token: 'signed-start', binding: { ...target, actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 },
                accountEncryptionMode: 'plain', custodianAccountId: 'custodian-account', requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43),
                restrictedTarget: true, target: { kind: 'machine', machineId: target.machineId } } } };
        await writeSessionMarker({ trackingKey: tracked.trackingKey, pid, processStartTimeMs: 1000, happySessionId: sessionId,
            respawn: { version: 1, directory: home }, scopedSessionRequester: tracked.scopedSessionRequester });
    }
    const trackedSessions = new Map([[legacyPidSessionTrackingKey(pid), tracked]]);
    const sessionResponse = V2SessionByIdResponseSchema.parse({ session: {
        id: sessionId, seq: 1, createdAt: 1000, updatedAt: 1100, active: false, activeAt: 1000,
        encryptionMode: 'plain', metadata: '{}', metadataVersion: 0, agentState: null, agentStateVersion: 0, dataEncryptionKey: null,
        latestTurnStatus: 'failed', lastRuntimeIssue: {
            v: 1, scope: 'primary_session', status: 'failed', source: 'dependency_failure',
            code: 'profile_missing', occurredAt: 1100, sanitizedPreview: 'Prompt context could not be prepared.',
            failureCause: { phase: 'client_start', failureReason: 'unknown', providerErrorCode: 'EACCES',
                providerErrorMessage: 'PRIVATE_RETAINED_STARTUP_RESPONSE' },
        },
        ...(account === 'gives-up' || account === 'guest-message-waits' ? { pendingCount: 1, pendingVersion: 1, pendingActivationAuthorization: { ...waitingMessage, status: 'waiting',
            admittedTarget: { homeId: 'home-startup-failure', accountId: messageAccountId, sessionId,
                machineId: 'machine-startup-failure', installationId } } } : {}),
    }, ...(account === 'guest-message-waits' ? { accessKey: { machineEnvelope: null }, restrictedRuntimeAdmission: { v: 1 } } : {}) });
    let exited = false;
    const homeReads = vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
        if (String(url).endsWith('/v1/account/encryption/currentness')) {
            return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null,
                contentKeyFingerprint: null, updatedAt: 1 } };
        }
        // The Home is out of reach for the one allowed try, and back when the daemon gives up.
        if (exited && account === 'gives-up' && !warnings.mock.calls.some(([message]) => String(message).includes('max_restarts_exceeded'))) {
            throw new Error('Home out of reach');
        }
        // The Home shows another person's Session only beside the start it signed.
        const signed = EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER in (options?.headers ?? {});
        if (account === 'guest-message-waits' && !signed) return { status: 404, data: { error: 'Session not found' } };
        if (String(url).endsWith('/v2/sessions/' + sessionId)) return { status: 200, data: sessionResponse };
        throw new Error('Unexpected Home read: ' + String(url));
    });
    const reports = vi.spyOn(axios, 'post').mockImplementation(async (url) => {
        if (String(url).endsWith('/pending/activation/fail')) return { status: 200, data: { ok: true, didFail: true } };
        throw new Error('Unexpected Home write: ' + String(url));
    });
    const diagnostics = vi.spyOn(logger, 'debug');
    const warnings = vi.spyOn(logger, 'warn');
    const startupDiagnostics = vi.spyOn(logger, 'infoFile').mockImplementation(() => undefined);
    const credentials = { token: 'fixture-custodian', encryption: null } satisfies StoredCredentials;
    const mutationCustody = createDaemonSessionMutationCustody({ credentials });
    const recoverWaitingSessionStart = vi.fn(async () => {});
    const runtime = await startDaemonSessionControlRuntime({
        machineId: 'machine-startup-failure', serverId: configuration.activeServerId,
        serverBaseUrl: configuration.apiServerUrl, externalActionAccountId: 'custodian-account',
        credentials, daemonSessionMutationCustody: mutationCustody,
        connectedServicesMaterializationBaseDir: join(home, 'connected-services'),
        api: {} as never,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home-startup-failure', machineId: 'machine-startup-failure' }),
        getConnectedServiceRefreshCoordinator: () => null, getConnectedServiceQuotasCoordinator: () => null,
        trackedSessionsByKey: trackedSessions, spawnAwaiterByKey: new Map(), spawnResultResolverByKey: new Map(),
        spawnWebhookTimeoutByKey: new Map(), getApiMachineForSessions: () => null,
        spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
        connectedServicesRestartRequestedSessions: new Set(),
        startupTerminalRecovery: { disconnectedTerminalHostCandidates: [], unresolvedTerminalHostSessionIds: [] },
        recoverWaitingSessionStart,
        beforeShutdown: async () => {}, onHappySessionWebhook: async () => {}, requestShutdown: () => {},
        processEnv: { HAPPIER_DAEMON_SESSION_RESPAWN_BASE_DELAY_MS: '50', HAPPIER_DAEMON_SESSION_RESPAWN_MAX_DELAY_MS: '50',
            HAPPIER_DAEMON_SESSION_RESPAWN_JITTER_MS: '0',
            // This Machine can't start a guest's Session again by itself, so it doesn't use up tries first: 0 has no limit.
            HAPPIER_DAEMON_SESSION_RESPAWN_MAX_ATTEMPTS: account === 'guest-message-waits' ? '0' : '1' },
    });
    try {
        launches.mockClear();
        await runtime.onChildExited(pid, { reason: 'process-exited', code: 1, signal: null });
        exited = true;
        expect(trackedSessions.has(legacyPidSessionTrackingKey(pid))).toBe(false);
        if (account === 'custodian') {
            await vi.waitFor(() => expect(warnings.mock.calls.some(([message]) => (
                message === `[DAEMON RUN] Respawn suppressed for session ${sessionId} (startup dependency: profile_missing)`
            ))).toBe(true));
            expect(startupDiagnostics).toHaveBeenCalledWith('[DAEMON RUN] Session construction failure',
                expect.objectContaining({ sessionId, failureCode: 'profile_missing', providerErrorCode: 'EACCES' }));
            expect(JSON.stringify(startupDiagnostics.mock.calls)).not.toContain('PRIVATE_RETAINED_STARTUP_RESPONSE');
            expect(homeReads.mock.calls.some(([url, options]) => (
                String(url).endsWith('/v2/sessions/' + sessionId)
                && options?.headers?.Authorization === 'Bearer fixture-custodian'
            ))).toBe(true);
        } else if (account === 'guest-message-waits') {
            // The message is left to the one start that can answer it: nothing tells the person that it was given up.
            await vi.waitFor(() => expect(recoverWaitingSessionStart.mock.calls).toEqual([[sessionId, undefined]]));
            await vi.waitFor(() => expect(warnings.mock.calls.concat(diagnostics.mock.calls).some(([message]) => (
                String(message).includes(`Session ${sessionId} starts again with its person's message`)
            ))).toBe(true));
            expect(reports).not.toHaveBeenCalled();
        } else if (account === 'gives-up') {
            // The message nobody took reads why, and can be sent again.
            await vi.waitFor(() => expect(reports.mock.calls.filter(([url]) => String(url).endsWith('/v2/sessions/' + sessionId + '/pending/activation/fail'))
                .map(([, body]) => body)).toEqual([{ ...waitingMessage, failureCode: 'runtime_start_failed' }]));
        } else {
            await vi.waitFor(() => expect(warnings.mock.calls.some(([message]) => (
                String(message).includes(`Session ${sessionId} crashed; respawn suppressed (max_restarts_exceeded`)
            ))).toBe(true));
            expect(diagnostics.mock.calls.some(([message, error]) => (
                message === `[DAEMON RUN] Failed to evaluate respawn preflight for session ${sessionId}`
                && error instanceof Error && error.message === 'requester_session_not_current'
            ))).toBe(true);
            expect(homeReads.mock.calls.some(([url]) => String(url).includes('/sessions/'))).toBe(false);
            expect(reports).not.toHaveBeenCalled();
        }
        expect(launches).not.toHaveBeenCalled();
    } finally {
        await runtime.stopControlServer();
        await mutationCustody.close();
        await rm(home, { recursive: true, force: true });
    }
});
