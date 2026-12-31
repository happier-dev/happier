import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { TrackedSession } from '../types';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

describe('persistAcceptedSpawnMarker native runner witness', () => {
    it.each([
        { reason: 'ordinary own Session', accountId: 'owner' },
        { reason: 'Session with grant accounts', accountId: null },
        { reason: 'Session without native access', accountId: null },
    ])('retains the Broker requester on re-adoption for a $reason', async ({ accountId }) => {
        const home = await mkdtemp(join(tmpdir(), 'happier-session-delivery-'));
        vi.stubEnv('HAPPIER_HOME_DIR', home);
        vi.resetModules();
        try {
            const { persistAcceptedSpawnMarker } = await import('./persistAcceptedSpawnMarker');
            const { readSessionMarker, writeSessionMarker } = await import('../sessionRegistry');
            const { buildTrackedSessionFromMarker } = await import('../sessions/trackedSessionFromMarker');
            const { readOrCreateDeviceLocalSecretStorage } = await import('../deviceLocalSecretStorage');
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(home, 'fixture-secret.key') });
            const pid = 12345;
            const trackingKey = legacyPidSessionTrackingKey(pid);
            const requesterWorkAttributionV1 = { serverId: 'home', accountId: 'owner', machineId: 'machine', installationId: 'installation' };
            const trackedSession: TrackedSession = {
                trackingKey, happySessionId: 'session', pid, startedBy: 'daemon', spawnOptions: { directory: home },
                requesterWorkAttributionV1, connectedAccountDelivery: { requesterAccountId: accountId },
            };
            await persistAcceptedSpawnMarker({
                trackedSession, deviceLocalSecretStorage: storage,
                readProcessIdentityByPidFn: async () => ({ pid, processStartTimeMs: 42, command: 'runner' }),
            });
            await writeSessionMarker({ trackingKey, pid, happySessionId: 'session', startedBy: 'daemon', processStartTimeMs: 42 });
            const marker = await readSessionMarker(trackingKey);
            expect(marker?.requesterWorkAttributionV1).toEqual(requesterWorkAttributionV1);
            const adopted = buildTrackedSessionFromMarker({ marker: marker!, startedByFallback: 'reattached' });
            expect(adopted.connectedAccountDelivery ?? {
                requesterAccountId: adopted.requesterWorkAttributionV1?.accountId ?? null,
                sessionId: adopted.happySessionId,
            }).toEqual({ requesterAccountId: accountId, sessionId: 'session' });
        } finally {
            vi.unstubAllEnvs();
            vi.resetModules();
            await rm(home, { recursive: true, force: true });
        }
    });

    it('keeps only explicit start variables across successive stops and preserves the full crash environment', async () => {
        const home = await mkdtemp(join(tmpdir(), 'happier-stopped-launch-'));
        vi.stubEnv('HAPPIER_HOME_DIR', home);
        vi.resetModules();
        try {
            const { persistAcceptedSpawnMarker } = await import('./persistAcceptedSpawnMarker');
            const { forgetStoppedSessionLaunchEnvironment, readSessionMarker, readRetainedSessionLaunchEnvironment, removeSessionMarker } = await import('../sessionRegistry');
            const { buildSpawnSessionOptionsFromRespawnDescriptorV1 } = await import('../processSupervision/sessionRunnerRespawnDescriptor');
            const { readOrCreateDeviceLocalSecretStorage } = await import('../deviceLocalSecretStorage');
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(home, 'fixture-secret.key') });
            const owner = { serverId: 'home', accountId: 'person', machineId: 'computer' };
            const happySessionId = 'kept-environment';
            const original = { A: '1' };
            const launches: Record<string, string>[] = [
                { PRESET: 'old', PROJECT: 'old-project', CODEX_HOME: 'old-setting', ACCOUNT_ROUTE: 'old-account' },
                { PRESET: 'new', PROJECT: 'new-project', CODEX_HOME: 'new-setting', ACCOUNT_ROUTE: 'new-account' },
                { PROJECT: 'next-project', CODEX_HOME: 'next-setting', ACCOUNT_ROUTE: 'next-account' },
            ];
            let launchEnvironment: Record<string, string> | undefined = original;
            for (const [index, resolved] of launches.entries()) {
                const pid = 12345 + index;
                const trackingKey = legacyPidSessionTrackingKey(pid);
                const trackedSession: TrackedSession = {
                    trackingKey, happySessionId, pid, startedBy: 'daemon',
                    spawnOptions: { directory: home, environmentVariables: { ...resolved, ...launchEnvironment } },
                };
                await persistAcceptedSpawnMarker({
                    respawnEnvironmentOwner: owner, explicitLaunchEnvironment: index === 0 ? original : undefined,
                    trackedSession, deviceLocalSecretStorage: storage,
                    readProcessIdentityByPidFn: async () => ({ pid, processStartTimeMs: 42, command: 'runner' }),
                });
                const marker = await readSessionMarker(trackingKey);
                expect(marker?.respawn).toBeDefined();
                expect(buildSpawnSessionOptionsFromRespawnDescriptorV1(marker!.respawn!, { deviceLocalSecretStorage: storage }).environmentVariables)
                    .toEqual({ ...resolved, ...original });
                expect(buildSpawnSessionOptionsFromRespawnDescriptorV1(marker!.respawn!).environmentVariables)
                    .toEqual({ CODEX_HOME: resolved.CODEX_HOME });
                expect(JSON.stringify(marker)).not.toContain('"A":"1"');
                // Guard can finish while the old runner marker still owes Home retirement.
                expect(await readRetainedSessionLaunchEnvironment({
                    sessionId: happySessionId, owner, deviceLocalSecretStorage: storage,
                })).toEqual(original);
                await removeSessionMarker(trackingKey);
                launchEnvironment = await readRetainedSessionLaunchEnvironment({ sessionId: happySessionId, owner, deviceLocalSecretStorage: storage });
                expect(launchEnvironment).toEqual(original);
            }
            expect(await readRetainedSessionLaunchEnvironment({ sessionId: happySessionId, owner: { ...owner, accountId: 'other' },
                deviceLocalSecretStorage: storage })).toBeUndefined();
            await forgetStoppedSessionLaunchEnvironment(happySessionId, owner);
            expect(await readRetainedSessionLaunchEnvironment({ sessionId: happySessionId, owner, deviceLocalSecretStorage: storage }))
                .toBeUndefined();
        } finally {
            vi.unstubAllEnvs();
            vi.resetModules();
            await rm(home, { recursive: true, force: true });
        }
    });

    it('persists the runner generation rather than a distinct native wrapper, preserving explicit custody overrides', async () => {
        const home = await mkdtemp(join(tmpdir(), 'happier-runner-marker-'));
        vi.stubEnv('HAPPIER_HOME_DIR', home);
        vi.resetModules();
        try {
            const { persistAcceptedSpawnMarker } = await import('./persistAcceptedSpawnMarker');
            const { readProcessIdentityByPid } = await import('../processIdentity');
            const { readSessionMarker } = await import('../sessionRegistry');
            const { readOrCreateDeviceLocalSecretStorage } = await import('../deviceLocalSecretStorage');
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(home, 'fixture-secret.key') });
            // Genuine procfs boundary: wrapper and runner have different native births.
            const linuxBoundary = {
                readdir: async () => [String(process.pid), '1111', '2222'],
                readlink: async () => '/usr/bin/node',
                readFile: async (path: string) => {
                    if (path === '/proc/self/auxv') return Buffer.alloc(0);
                    const pid = Number(/^\/proc\/(\d+)\//u.exec(path)?.[1]);
                    if (path.endsWith('/stat')) return `${pid} (node) S 1 ${pid} ${pid} 0 -1 0 0 0 0 0 10 5 0 0 20 0 1 0 ${pid === 2222 ? 456 : 123} 4096 1`;
                    if (path.endsWith('/status')) return `Name:\tnode\nUid:\t1000\t1000\t1000\t1000\n`;
                    if (path.endsWith('/cmdline')) return `node\0${pid === 2222 ? 'runner' : 'wrapper'}`;
                    if (path.endsWith('/environ')) return '';
                    if (path.endsWith('/cgroup')) return '0::/user.slice';
                    throw new Error(`Unexpected procfs read ${path}`);
                },
            };
            const materializedStateObservationBinding: NonNullable<TrackedSession['materializedStateObservationBinding']> = {
                    agentId: 'external-agent', pluginId: 'external-plugin',
                    sourceCustody: { kind: 'development', registeredRootId: 'external-plugin-root' },
                    nativeHomeRoot: join(home, 'materialized'),
                    entries: [{ entryPath: 'projects', sourceEntryRoot: join(home, 'native', 'projects'),
                        materializedEntryPath: join(home, 'materialized', 'projects') }],
                };
            const commandSecretCustody = { kind: 'local' as const, accountId: 'person', stateRoot: join(home, 'session-command-secrets') };
            const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(1111), commandSecretCustody, pid: 1111, sessionRunnerPid: 2222, startedBy: 'daemon', happySessionId: 's1',
                linuxLaunchUnit: 'happier-session-0123456789ab.session-0123456789abcdef0123456789abcdef.scope',
                spawnOptions: { directory: home, backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } } };
            const readIdentity: typeof readProcessIdentityByPid = pid => readProcessIdentityByPid(pid, { platform: 'linux', linuxBoundary });
            const wrapperIdentity = await readIdentity(tracked.pid);
            tracked.processStartTimeMs = wrapperIdentity!.processStartTimeMs;
            const { createSpawnLifecycleCallbacks } = await import('./createSpawnLifecycleCallbacks');
            const callbacks = createSpawnLifecycleCallbacks({
                connectedServicesBindingsRaw: null, catalogAgentId: null, materializationKey: 'session-materialization',
                materializedStateObservationBinding,
                hasConnectedServiceAuth: () => false,
                onTrackedSessionRegistered: () => {
                    expect(tracked.materializedStateObservationBinding).toBe(materializedStateObservationBinding);
                },
                getSpawnResourceCleanupOnExit: () => null, onSpawnResourceCleanupArmed: () => {},
                spawnResourceCleanupByKey: new Map(), getSessionAttachCleanup: () => null,
                setSessionAttachCleanup: () => {}, sessionAttachCleanupByKey: new Map(),
                persistAcceptedSpawnMarker: async trackedSession => {
                    await persistAcceptedSpawnMarker({ trackedSession, deviceLocalSecretStorage: storage, readProcessIdentityByPidFn: readIdentity });
                },
            });
            callbacks.onTrackedSessionRegistered?.(tracked);
            await callbacks.persistAcceptedSpawnMarker(tracked);
            expect(tracked.materializedStateObservationBinding).toBe(materializedStateObservationBinding);
            const marker = await readSessionMarker(tracked.trackingKey);
            expect(marker).toMatchObject({ pid: 2222, processStartTimeMs: 4560, linuxLaunchUnit: tracked.linuxLaunchUnit });
            const { buildTrackedSessionFromMarker } = await import('../sessions/trackedSessionFromMarker');
            expect(buildTrackedSessionFromMarker({ marker: marker!, startedByFallback: 'reattached' }).linuxLaunchUnit).toBe(tracked.linuxLaunchUnit);
            expect(buildTrackedSessionFromMarker({ marker: marker!, startedByFallback: 'reattached' }).materializedStateObservationBinding)
                .toEqual(tracked.materializedStateObservationBinding);
            const { writeSessionMarker } = await import('../sessionRegistry');
            const invalidBinding = { ...materializedStateObservationBinding,
                sourceCustody: { kind: 'development' as const, registeredRootId: 'external-plugin-root', authority: 'untrusted-extension' } };
            await expect(writeSessionMarker({ trackingKey: tracked.trackingKey, pid: 2222, happySessionId: 's1', startedBy: 'daemon', processStartTimeMs: 4560,
                materializedStateObservationBinding: invalidBinding })).rejects.toBeDefined();
            await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: 2222, happySessionId: 's1', startedBy: 'daemon', processStartTimeMs: 4560 });
            expect(await readSessionMarker(tracked.trackingKey)).toHaveProperty('linuxLaunchUnit', tracked.linuxLaunchUnit);
            expect(await readSessionMarker(tracked.trackingKey)).toHaveProperty('materializedStateObservationBinding', tracked.materializedStateObservationBinding);
            expect(await readSessionMarker(tracked.trackingKey)).toHaveProperty('commandSecretCustody', commandSecretCustody);
            await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: 2222, happySessionId: 's1', startedBy: 'daemon', processStartTimeMs: 9990 });
            const replacement = await readSessionMarker(tracked.trackingKey);
            expect(replacement).not.toHaveProperty('materializedStateObservationBinding');
            expect(replacement).not.toHaveProperty('commandSecretCustody');
            expect(buildTrackedSessionFromMarker({ marker: replacement!, startedByFallback: 'reattached' }))
                .not.toHaveProperty('materializedStateObservationBinding');
            expect(replacement?.pid).toBe(2222);
            expect(tracked.processStartTimeMs).toBe(1230);
            await persistAcceptedSpawnMarker({ trackedSession: tracked, processPid: 1111, deviceLocalSecretStorage: storage, readProcessIdentityByPidFn: readIdentity });
            expect(await readSessionMarker(tracked.trackingKey)).toMatchObject({ pid: 1111, processStartTimeMs: 1230 });
        } finally {
            vi.unstubAllEnvs();
            vi.resetModules();
            await rm(home, { recursive: true, force: true });
        }
    });
});
