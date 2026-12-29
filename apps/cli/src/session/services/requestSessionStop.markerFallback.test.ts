import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { SessionMetadataOwnerPatchV1Schema, SessionMetadataTuplePatchSuccessV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { markRpcRequestDisposition } from '@happier-dev/sync-client/rpc/rpcDisposition';

import { configuration, reloadConfiguration } from '@/configuration';
import { closeDaemonControlHttpDispatcher } from '@/daemon/controlHttp';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { readProcessIdentityByPid } from '@/daemon/processIdentity';
import { listSessionMarkers, writeSessionMarker } from '@/daemon/sessionRegistry';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { waitForTrackedRunnerProcessesExit } from '@/daemon/sessions/waitForTrackedRunnerProcessesExit';
import { persistAcceptedSpawnMarker } from '@/daemon/spawn/persistAcceptedSpawnMarker';
import { readDaemonState, writeDaemonState } from '@/persistence';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';

import { requestSessionStop } from './requestSessionStop';

// The launcher blocks in a real pipe read so its exited child remains in procfs until Stop returns.
const HOLD_UNREAPED_RUNNER = `
    const { spawn } = require('node:child_process');
    const { readSync, writeSync } = require('node:fs');
    const runner = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    writeSync(1, String(runner.pid));
    readSync(0, Buffer.alloc(1));
    if (runner.exitCode === null && runner.signalCode === null) runner.kill();
`;

describe('local Session Stop with a persisted runner marker', () => {
    let homeDirectory: string;

    beforeEach(async () => {
        homeDirectory = await createTempDir('happier-stop-marker-');
        vi.stubEnv('HAPPIER_HOME_DIR', homeDirectory);
        reloadConfiguration();
    });

    afterEach(async () => {
        await closeDaemonControlHttpDispatcher();
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        reloadConfiguration();
        await removeTempDir(homeDirectory);
    });

    it('reports a missing daemon from the low-level daemon stop-session command', async () => {
        const { handleDaemonControlCliCommand } = await import('@/cli/commands/daemonControl');
        const log = vi.spyOn(console, 'log').mockImplementation(() => {});
        const args = ['daemon', 'stop-session', 'saved-session'];
        await handleDaemonControlCliCommand({ args, rawArgv: args, terminalRuntime: null });
        expect(log).toHaveBeenCalledWith(expect.stringContaining('No daemon running'));
    });

    const stopModes = ['missing daemon', 'crashed daemon', 'recycled PID', 'lost daemon response', 'terminal-launched runner',
        ...(process.platform === 'linux' ? ['unreaped runner'] as const : [])] as const;
    it.each(stopModes)(
        'handles a plain runner with a %s', async mode => {
            const sessionId = '40190274-058d-4c95-9348-5bd4a8f09f21';
            const unreapedRunner = mode === 'unreaped runner';
            const recycledPid = mode === 'recycled PID';
            const child = unreapedRunner
                ? spawn(process.execPath, ['-e', HOLD_UNREAPED_RUNNER], { stdio: ['pipe', 'pipe', 'ignore'] })
                : spawn(process.execPath, ['-e', "process.send('ready'); setInterval(() => {}, 1000)"], {
                    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
                });
            const exited = once(child, 'exit');
            let daemon: ChildProcess | undefined;
            let daemonExited: ReturnType<typeof once> | undefined;
            try {
                let pid: number | undefined;
                if (unreapedRunner) {
                    const [report] = await once(child.stdout!, 'data');
                    pid = Number(report.toString());
                } else {
                    await once(child, 'message');
                    pid = child.pid;
                }
                if (!pid) throw new Error('Runner PID unavailable');
                const processStartTimeMs = (await readProcessIdentityByPid(pid))?.processStartTimeMs;
                if (processStartTimeMs === undefined) throw new Error('Runner process generation unavailable');
                const trackingKey = legacyPidSessionTrackingKey(pid);
                if (mode === 'terminal-launched runner') {
                    await writeSessionMarker({ pid, trackingKey, happySessionId: sessionId, startedBy: 'terminal',
                        processStartTimeMs });
                } else {
                    const deviceLocalSecretStorage = await readOrCreateDeviceLocalSecretStorage({
                        path: configuration.deviceLocalSecretKeyFile,
                    });
                    await persistAcceptedSpawnMarker({ deviceLocalSecretStorage, trackedSession: {
                        pid, trackingKey, happySessionId: sessionId, startedBy: 'daemon',
                        spawnOptions: { directory: homeDirectory, terminal: { mode: 'plain' },
                            backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } },
                    }, ...(mode === 'recycled PID' ? { readProcessIdentityByPidFn: async () => ({
                        pid, processStartTimeMs: processStartTimeMs - 60_000, command: '',
                    }) } : {}) });
                }
                expect(await listSessionMarkers()).toEqual([expect.objectContaining({
                    trackingKey, happySessionId: sessionId,
                    ...(mode === 'terminal-launched runner' ? {} : {
                        respawn: expect.objectContaining({ terminal: expect.objectContaining({ mode: 'plain' }) }),
                    }),
                })]);
                expect(await readDaemonState()).toBeNull();
                if (unreapedRunner) {
                    expect(process.kill(pid, 'SIGTERM')).toBe(true);
                    await expect.poll(async () => (await readFile(`/proc/${pid}/stat`, 'utf8')).split(') ').at(-1)?.[0])
                        .toBe('Z');
                    expect(process.kill(pid, 0)).toBe(true);
                    await expect(waitForTrackedRunnerProcessesExit({ runners: [{ pid }], timeoutMs: 0, pollIntervalMs: 0 }))
                        .resolves.toBe(true);
                }
                if (mode === 'crashed daemon' || mode === 'lost daemon response') {
                    // This control endpoint exits only after receiving the complete Stop request.
                    daemon = spawn(process.execPath, ['-e', `
                        const server = require('node:http').createServer(async request => {
                            let body = '';
                            for await (const chunk of request) body += chunk;
                            const receivedStop = request.method === 'POST' && request.url === '/stop-session'
                                && JSON.parse(body).sessionId === process.argv[1];
                            process.exit(receivedStop ? 73 : 74);
                        });
                        server.listen(0, '127.0.0.1', () => process.send(server.address().port));
                    `, sessionId], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
                    daemonExited = once(daemon, 'exit');
                    const [port] = await once(daemon, 'message');
                    if (typeof port !== 'number' || daemon.pid === undefined) throw new Error('Daemon fixture unavailable');
                    writeDaemonState({
                        pid: daemon.pid,
                        httpPort: port,
                        startedAt: Date.now(),
                        startedWithCliVersion: configuration.currentCliVersion,
                        controlToken: 'stop-marker-fixture',
                    });
                    if (mode === 'crashed daemon') {
                        daemon.kill('SIGKILL');
                        await daemonExited;
                        expect(await readDaemonState()).toMatchObject({ httpPort: port });
                    }
                }

                // Stub Home HTTP only. The Session becomes inactive only after the real runner exits.
                const accountId = 'stop-marker-account';
                const machineId = 'stop-marker-local-machine';
                const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`;
                const credentials = { token, encryption: null };
                await updateMachineRegistration(() => ({ machineId, accountId, machineIdByAccountId: { [accountId]: machineId } }));
                const initial = buildSessionMetadataEnvelopeFields({
                    credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
                    writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
                    metadata: { machineId, path: homeDirectory, host: 'stop-marker-host', terminal: { mode: 'plain' } },
                    agentState: null,
                });
                let metadata = initial.sharedMetadata.ciphertext;
                let ownerMetadata = initial.ownerMetadata;
                let metadataVersion = 1;
                let agentStateVersion = 0;
                vi.spyOn(axios, 'get').mockImplementation(async (url) => {
                    if (String(url).endsWith('/v1/account/encryption/currentness')) {
                        return { status: 200, data: { mode: 'plain', version: 1, updatedAt: 1,
                            signingKeyFingerprint: null, contentKeyFingerprint: null } };
                    }
                    expect(String(url)).toMatch(new RegExp(`/v[12]/sessions/${sessionId}$`));
                    // After retirement the fixture relay's inactive update follows the runner exit event.
                    // The unreaped runner's launcher stays alive until Stop returns.
                    if (!unreapedRunner && !recycledPid && ownerMetadata.t === 'plain' && ownerMetadata.v.runtime?.lifecycleState === 'stopped') {
                        await exited;
                    }
                    return { status: 200, data: V2SessionByIdResponseSchema.parse({ session: {
                        id: sessionId, machineId, seq: 0, createdAt: 1, updatedAt: 1, activeAt: 1,
                        active: recycledPid
                            ? ownerMetadata.t !== 'plain' || ownerMetadata.v.runtime?.lifecycleState !== 'stopped'
                            : !unreapedRunner && child.exitCode === null && child.signalCode === null,
                        encryptionMode: 'plain', metadata, metadataVersion, ownerMetadata,
                        metadataLayoutVersion: initial.metadataLayoutVersion,
                        agentState: null, agentStateVersion, dataEncryptionKey: null, share: null,
                    } }) };
                });
                vi.spyOn(axios, 'patch').mockImplementation(async (url, body: unknown) => {
                    expect(String(url)).toMatch(new RegExp(`/v2/sessions/${sessionId}$`));
                    const patch = SessionMetadataOwnerPatchV1Schema.parse(body);
                    expect(patch.sharedMetadata.expectedVersion).toBe(metadataVersion);
                    expect(patch.expectedOwnerMetadata).toEqual(ownerMetadata);
                    expect(patch.agentState.expectedVersion).toBe(agentStateVersion);
                    metadata = patch.sharedMetadata.ciphertext;
                    ownerMetadata = patch.ownerMetadata;
                    metadataVersion++;
                    agentStateVersion++;
                    return { status: 200, data: SessionMetadataTuplePatchSuccessV1Schema.parse({
                        success: true, metadataLayoutVersion: initial.metadataLayoutVersion,
                        sharedMetadata: { version: metadataVersion }, agentState: { version: agentStateVersion },
                    }) };
                });

                const outcome = await requestSessionStop({
                    credentials,
                    stopIntent: 'explicit_stop',
                    idOrPrefix: sessionId,
                    invokeMachineRpc: async () => {
                        throw markRpcRequestDisposition(new Error('Fixture Machine is disconnected'), 'notSent');
                    },
                });
                if (mode === 'missing daemon' || mode === 'crashed daemon' || unreapedRunner || recycledPid) {
                    expect(outcome, JSON.stringify(outcome.ok ? outcome.stopOutcome : outcome)).toMatchObject({
                        ok: true, sessionId, stopped: true,
                    });
                    if (unreapedRunner) {
                        expect(process.kill(pid, 0)).toBe(true);
                        child.stdin!.end();
                    }
                    if (recycledPid) {
                        expect(child.exitCode).toBeNull();
                        expect(child.signalCode).toBeNull();
                        expect(process.kill(pid, 0)).toBe(true);
                    } else {
                        await exited;
                    }
                    expect(await listSessionMarkers()).toEqual([]);
                } else {
                    expect(outcome).toMatchObject({
                        ok: true, sessionId, stopped: false, stopOutcome: {
                            status: 'physical_stop_unconfirmed',
                            reason: mode === 'terminal-launched runner' ? 'missing_topology_proof' : 'transport_ambiguous',
                        },
                    });
                    expect(child.exitCode).toBeNull();
                    expect(child.signalCode).toBeNull();
                    expect(await listSessionMarkers()).toEqual([expect.objectContaining({ trackingKey })]);
                    if (daemonExited) expect(await daemonExited).toEqual([73, null]);
                }
            } finally {
                if (daemon?.exitCode === null && daemon.signalCode === null) daemon.kill('SIGKILL');
                if (unreapedRunner) child.stdin!.end();
                else if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
                await daemonExited;
                await exited;
            }
        },
    );
});
