import { once } from 'node:events';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deriveMlDsa65PublicKey, signMlDsa65 } from '@happier-dev/protocol/crypto/mlDsa65';
import { describe, expect, it } from 'vitest';
import { FeaturesResponseSchema, type ActionExecutorContext, type MachineLiveStreamStartRequestV1, type SimulatorDeviceResourceV1 } from '@happier-dev/protocol';
import { simulatorCaptureStreamFamilyV1 } from '@happier-dev/protocol/devices/simulator/v1';
import { SimulatorPreviewActionResultV1Schema } from '@happier-dev/protocol/devices/simulator/runtimeV1';
import { createMachineLiveStreamRelayAuthorizationSigningInputV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import { DaemonMachineLiveStreamSourceAdmitResponseV1Schema } from '@happier-dev/protocol/machines/peer/mediation/stream/relayStartRpcV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import type { RpcHandler, RpcHandlerContext } from '@/api/rpc/types';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { projectPath } from '@/projectPath';
import { registerDaemonLiveStreamRelayHandlers } from '@/rpc/handlers/daemonLiveStreamRelay';
import { spawnTestProcess } from '@/testkit/process/spawn';
import { resolveCliTsxTsconfigPath } from '@/utils/spawnHappyCLI';
import { createDaemonMachineLiveStreamCaptureAdapter } from '../../peer/mediation/stream/captureAdapter';
import { createMachineLiveStreamCaptureRegistry } from '../../peer/mediation/stream/captureRegistry';
import { createMachineLiveStreamRelayTerminator } from '../../peer/mediation/stream/relay';
import { registerMachineLiveStreamSourceAdmissionHandler } from '../../peer/mediation/stream/sourceAdmission';
import { createComposedSimulatorPreviewAdapter } from './adapter';
import { createSimulatorDaemonRuntimeActionExecutor } from './actions/runtimeActionExecutor';
import { createSimulatorCaptureRegistryReconciler } from './captureRegistration';
import { createSimulatorDaemonFeatureGate } from './featureGate';
import { createSimulatorPreviewDaemonRuntime } from './runtime';

const localDevice = {
    v: 1, simulatorId: 'local', deviceId: 'native', platform: 'android', displayName: 'Local Pixel',
    capture: { status: 'available', sourceId: 'local-source', supportedCodecs: ['image.mjpeg'], inputMode: 'exclusive' },
} satisfies SimulatorDeviceResourceV1;

const pluginId = 'acme.fixture-device-pool';
const fixtureDevice = {
    ...localDevice, displayName: 'Fixture Pixel', supportedDeviceOperations: ['screenshot'],
    capture: { ...localDevice.capture, supportedInputKinds: ['tap', 'pinch'] },
} satisfies SimulatorDeviceResourceV1;

const fixtureModule = `
const events = [];
let mode = 'ok';
export const readEvents = () => [...events];
export const setMode = value => { mode = value; };
export function activate(api) {
    api.devicePools.register('pool', {
        async list() {
            events.push('list');
            if (mode === 'offline') throw new Error('Pool is offline');
            return mode === 'empty' ? [] : [${JSON.stringify(fixtureDevice)}];
        },
        async acquire({ deviceId, requester, expiresAtMs }) {
            events.push({ acquire: deviceId, requester, expiresAtMs });
            if (mode === 'busy') {
                throw Object.assign(new Error('Every device in this pool is in use'), {
                    failureCause: { phase: 'device_pool.acquire', errorClass: 'Error',
                        errorCode: null, httpStatus: null, nativeErrorCode: 'fixture_pool_busy' },
                });
            }
            return {
                capture: { async start() {
                    if (mode === 'fail') {
                        return { ok: false, reasonCode: 'fixture_attach_failed',
                            failureCause: { phase: 'device_pool.capture', errorClass: 'Error',
                                errorCode: null, httpStatus: null, nativeErrorCode: 'fixture_attach_failed' },
                            nativeErrorText: 'Device offline (token=private-fixture-token)' };
                    }
                    return { ok: true, session: {
                        stop() { events.push('stop'); },
                        applyControl() {
                            throw Object.assign(new Error('Control unavailable (token=private-fixture-token)'), {
                                failureCause: { phase: 'device_pool.control', errorClass: 'Error',
                                    errorCode: null, httpStatus: null, nativeErrorCode: 'fixture_control_failed' },
                            });
                        },
                        applySidebandControl(control) { events.push(control.kind); return { ok: true }; },
                    } };
                } },
                screenshot: async () => Buffer.from('pool-image'),
            };
        },
        async release() {
            events.push('release');
            if (mode === 'fail') throw new Error('release failed');
        },
    });
}
`;

describe('Device Pool installed fixture', () => {
    it('demands only on list, attaches as the shared requester, and releases every returned allocation once', async () => {
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
            coldStart: true,
            plugins: [{ manifest: { schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Device Pool Fixture',
                engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 }, entrypoints: { daemon: './daemon.mjs' },
                contributes: { devicePools: [{ id: 'pool', partOf: 'devices', platform: 'android', displayName: 'Fixture Pool' }] },
            }, files: { 'daemon.mjs': fixtureModule } }],
            async resolveContributes(happyHomeDir) {
                return createResolvedContributionRegistry(projectLoadedPluginContributes({
                    loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external',
                }));
            },
        });
        const keys = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(101)), secretKey: new Uint8Array(32).fill(101) };
        const machineId = 'machine';
        const accountId = 'guest';
        const installation = await readOrCreateInstallationIdentity(join(fixture.happyHomeDir, 'installation-identity.json'));
        const { installationId } = installation;
        const captureRegistry = createMachineLiveStreamCaptureRegistry();
        const relay = createMachineLiveStreamRelayTerminator({ machineId, accountId: 'owner', sourceMachineInstallationId: installationId,
            resolveRelayAuthorizationTrustRoots: () => [{ keyId: 'home-key', publicKey: Buffer.from(keys.publicKey).toString('base64url') }],
            captureAdapter: createDaemonMachineLiveStreamCaptureAdapter(captureRegistry), nowMs: () => 2_000, emitEnvelope() {},
        });
        const adapter = createComposedSimulatorPreviewAdapter({
            platforms: [{ platform: 'android', listResources: () => ({ refreshState: 'idle', resources: [localDevice] }),
                listDiagnostics: () => [], dispatchAction: () => undefined, stop() {} }],
            loadPools: () => fixture.registry.resolveDevicePools!(installationId),
        });
        const runtime = createSimulatorPreviewDaemonRuntime({ machineId, adapter,
            captureReconciler: createSimulatorCaptureRegistryReconciler({ registry: captureRegistry, createAdapter: adapter.resolveCaptureAdapter }),
        });
        const features = FeaturesResponseSchema.parse({
            features: {
                devices: { enabled: true, simulatorPreview: { enabled: true } },
                machines: { enabled: true, liveStream: { enabled: true } },
                browser: { enabled: true, viewTargets: { enabled: true } },
            }, capabilities: {},
        });
        const featureGate = createSimulatorDaemonFeatureGate({ env: {},
            resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }),
        });
        await featureGate.refresh();
        const execute = createSimulatorDaemonRuntimeActionExecutor({ routes: runtime.routes, featureGate });
        const handlers = new Map<string, RpcHandler<unknown, unknown>>();
        const rpc = { registerHandler: ((method, handler) => {
            // The test observes both sides of the Machine RPC wire while preserving the ingress handler.
            handlers.set(method, handler as RpcHandler<unknown, unknown>);
        }) satisfies import('@/api/rpc/types').RpcHandlerRegistrar['registerHandler'] };
        registerDaemonLiveStreamRelayHandlers(rpc, { relay });
        registerMachineLiveStreamSourceAdmissionHandler(rpc, {
            machineId, resolveComputer: () => null, resolveCaptureRegistry: () => captureRegistry,
            readInstallationIdentity: () => installation, readHomeServerIdentityId: () => 'home',
        });
        const rpcContext: RpcHandlerContext = { signal: new AbortController().signal, callerAuthority: 'present_user',
            machineAdmission: { actorAccountId: accountId, custodianAccountId: 'owner', machineId, installationId, role: 'use', encryptionMode: 'plain' },
        };
        try {
            const namespace = fixture.modulesByPluginId.get(pluginId);
            const readEvents = namespace?.readEvents;
            const setMode = namespace?.setMode;
            if (typeof readEvents !== 'function' || typeof setMode !== 'function') throw new Error('Device Pool fixture observer is unavailable');
            expect(readEvents()).toEqual([]);
            const snapshot = await runtime.routes.getSnapshot();
            expect(snapshot.resources).toEqual(expect.arrayContaining([expect.objectContaining({ deviceId: localDevice.deviceId })]));
            const pooled = snapshot.resources.find(resource => resource.pool?.displayName === 'Fixture Pool');
            if (!pooled || pooled.capture.status !== 'available') throw new Error(JSON.stringify(snapshot));
            const { sourceId } = pooled.capture;
            expect(pooled).toMatchObject({ platform: 'android', displayName: 'Fixture Pixel' });
            expect(pooled.deviceId).not.toBe(localDevice.deviceId);
            const streamFamily = simulatorCaptureStreamFamilyV1(sourceId);
            if (!streamFamily) throw new Error('Device Pool stream family is unavailable');
            const admitted = DaemonMachineLiveStreamSourceAdmitResponseV1Schema.parse(
                await handlers.get(RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT)?.({
                    protocolVersion: 1, machineId, sourceId, streamFamily,
                }, rpcContext),
            ).result;
            if (!admitted.ok) throw new Error(JSON.stringify(admitted));
            const start = (streamId: string, maxDurationMs?: number) => {
                const payload = {
                    v: 2 as const, grantId: `grant-${streamId}`, accountId: 'owner', sourceMachineId: machineId, targetMachineId: machineId,
                    flowKind: 'live_stream' as const, routeKind: 'server_relay' as const, streamId, streamFamily, sourceId,
                    viewerSocketId: 'viewer', viewerAccountId: accountId, sourceMachineInstallationId: installationId,
                    personalSourceAdmission: admitted.sourceAdmission.payload.liveStreamSourceAdmission,
                    ...(maxDurationMs === undefined ? {} : { maxDurationMs }),
                    iat: 1_000, exp: 60_000, aud: 'happier-live-stream-relay-authorization' as const,
                };
                const startRequest: MachineLiveStreamStartRequestV1 = {
                    v: 1, streamId, streamFamily, sourceId, sourceMachineId: machineId, targetMachineId: machineId,
                    routeKind: 'server_relay', viewerSocketId: 'viewer',
                    ...(maxDurationMs === undefined ? {} : { maxDurationMs }),
                    authorization: { payload, signature: { keyId: 'home-key', alg: 'ml-dsa-65',
                        valueBase64Url: Buffer.from(signMlDsa65(Buffer.from(
                            createMachineLiveStreamRelayAuthorizationSigningInputV1(payload),
                        ), keys.secretKey)).toString('base64url') } },
                };
                return handlers.get(RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_PERSONAL_RELAY_START)?.({
                    protocolVersion: 1, machineId, startRequest,
                }, rpcContext);
            };
            const streamId = 'stream';
            await expect(start(streamId)).resolves.toMatchObject({ result: { ok: true } });
            const requesterWorkAttributionV1 = { accountId, serverId: 'home', machineId, installationId };
            const agent: ActionExecutorContext = {
                surface: 'agent', actionCaller: { kind: 'session', sessionId: 'guest-session', starterDepth: 0, turnDepth: 0 },
                requesterWorkAttributionV1,
            };
            const acquire = { type: 'simulator.lease.acquire', simulatorId: pooled.simulatorId,
                sourceId, streamId, viewerId: 'agent-viewer' } as const;
            const inputLease = SimulatorPreviewActionResultV1Schema.parse(await execute({
                actionId: 'devices.simulator.lease.acquire', input: acquire, context: agent,
            }));
            expect(inputLease.status).toBe('accepted');
            if (inputLease.status !== 'accepted' || !inputLease.lease) throw new Error('Guest Session input lease missing');
            let leaseId = inputLease.lease.leaseId;
            const anotherPerson = { ...agent, requesterWorkAttributionV1: {
                ...requesterWorkAttributionV1, accountId: 'another-person',
            } };
            for (const mode of ['offline', 'empty']) {
                setMode(mode);
                expect((await runtime.routes.getSnapshot()).resources.map(resource => resource.deviceId)).toEqual([localDevice.deviceId]);
                const renewed = SimulatorPreviewActionResultV1Schema.parse(await execute({ actionId: 'devices.simulator.lease.renew',
                    input: { ...acquire, type: 'simulator.lease.renew', leaseId }, context: agent }));
                expect(renewed).toMatchObject({ status: 'accepted', lease: { streamId, sourceId, holderId: acquire.viewerId } });
                if (renewed.status !== 'accepted' || !renewed.lease) throw new Error('Guest Session renewal missing');
                leaseId = renewed.lease.leaseId;
                const inputTarget = { v: 1, sourceId, streamId, leaseId } as const;
                const control = { type: 'simulator.control.send', control: { ...inputTarget, kind: 'tap',
                    eventId: `tap-${mode}`, x: 0.3, y: 0.4 } } as const;
                await expect(execute({ actionId: 'devices.simulator.input.tap', input: control, context: anotherPerson }))
                    .resolves.toMatchObject({ status: 'rejected', reasonCode: 'input_lease_mismatch' });
                await expect(execute({ actionId: 'devices.simulator.input.tap', input: control, context: agent }))
                    .resolves.toMatchObject({ status: 'accepted' });
                await expect(execute({ actionId: 'devices.simulator.input.pinch', context: agent, input: {
                    type: 'simulator.control.send', control: { ...inputTarget, kind: 'pinch', eventId: `pinch-${mode}`,
                        centerX: 0.5, centerY: 0.5, startDistance: 0.2, endDistance: 0.4 },
                } })).resolves.toMatchObject({ status: 'accepted' });
                await expect(adapter.executeDeviceOperation({ operation: 'screenshot', deviceId: pooled.deviceId,
                    platform: pooled.platform, sessionId: 'guest-session' }, agent)).resolves.toEqual({ ok: true, png: Buffer.from('pool-image') });
            }
            const release = { simulatorId: pooled.simulatorId, streamId, sourceId, leaseId, type: 'simulator.lease.release' } as const;
            await expect(execute({ actionId: 'devices.simulator.lease.release', input: release, context: anotherPerson }))
                .resolves.toMatchObject({ status: 'rejected', reasonCode: 'input_lease_mismatch' });
            await expect(execute({ actionId: 'devices.simulator.lease.release', input: release, context: agent }))
                .resolves.toMatchObject({ status: 'accepted' });
            await expect(execute({ actionId: 'devices.simulator.lease.acquire', input: acquire, context: agent }))
                .resolves.toMatchObject({ status: 'accepted' });
            await expect(start('unlisted-stream')).resolves.toMatchObject({ result: { ok: false, reasonCode: 'capture_source_unavailable' } });
            const failedControl = relay.applyControl({
                v: 1, sourceMachineId: machineId, targetMachineId: machineId, viewerSocketId: 'viewer',
                message: { kind: 'control', control: { v: 1, streamId, kind: 'pause', reasonCode: 'backpressure_window_exhausted' } },
            });
            expect(failedControl).toMatchObject({ ok: false, reasonCode: 'fixture_control_failed',
                failureCause: { nativeErrorCode: 'fixture_control_failed' }, nativeErrorText: expect.stringContaining('Control unavailable') });
            expect(JSON.stringify(failedControl)).not.toContain('private-fixture-token');
            setMode('ok');
            await runtime.routes.getSnapshot();
            await relay.stop(streamId);
            await relay.stop(streamId);
            const reopenedStreamId = 'reopened-stream';
            await expect(start(reopenedStreamId, 120_000)).resolves.toMatchObject({ result: { ok: true } });
            await expect(execute({ actionId: 'devices.simulator.lease.acquire',
                input: { ...acquire, streamId: reopenedStreamId }, context: agent,
            })).resolves.toMatchObject({ status: 'accepted' });
            await relay.stop(reopenedStreamId);
            setMode('fail');
            const failed = await start('failed-stream');
            expect(failed).toMatchObject({ result: { ok: false, reasonCode: 'fixture_attach_failed',
                failureCause: { nativeErrorCode: 'fixture_attach_failed' },
                nativeErrorText: expect.stringContaining('Device offline') } });
            expect(JSON.stringify(failed)).not.toContain('private-fixture-token');
            setMode('busy');
            await expect(start('busy-stream')).resolves.toMatchObject({ result: { ok: false, reasonCode: 'fixture_pool_busy',
                failureCause: { nativeErrorCode: 'fixture_pool_busy' }, nativeErrorText: 'Every device in this pool is in use' } });
            expect(readEvents()).toEqual(['list', { acquire: localDevice.deviceId, requester: { accountId }, expiresAtMs: undefined },
                'list', 'tap', 'pinch', 'list', 'tap', 'pinch', 'list', 'stop', 'release',
                { acquire: localDevice.deviceId, requester: { accountId }, expiresAtMs: 122_000 },
                'stop', 'release', { acquire: localDevice.deviceId, requester: { accountId }, expiresAtMs: undefined }, 'release',
                { acquire: localDevice.deviceId, requester: { accountId }, expiresAtMs: undefined }]);
        } finally {
            await relay.dispose();
            await runtime.stop();
            await fixture.dispose();
        }
    });

    it('lets the provider expire its allocation after the capture process is lost', async ({ onTestFinished }) => {
        // The parent process represents the remote provider. Its clock and allocation
        // remain available after the child holding the real daemon adapter is killed.
        const cliRoot = projectPath();
        const adapterUrl = pathToFileURL(join(import.meta.dirname, 'devicePool.ts')).href;
        const source = `
            import { createDevicePoolAdapter } from ${JSON.stringify(adapterUrl)};
            const send = (message) => new Promise((resolve, reject) => {
                process.send(message, error => error ? reject(error) : resolve());
            });
            process.on('message', () => {});
            const adapter = createDevicePoolAdapter({
                installationId: 'installation',
                contribution: { pluginId: ${JSON.stringify(pluginId)}, family: 'devicePools', localId: 'pool' },
                platform: 'android', displayName: 'Fixture Pool', retirementSignal: new AbortController().signal,
                runtime: {
                    async list() { return [${JSON.stringify(fixtureDevice)}]; },
                    async acquire({ expiresAtMs }) {
                        await send({ kind: 'acquire', expiresAtMs });
                        return { capture: { async start() { return { ok: true, session: { stop() {} } }; } } };
                    },
                    async release() { await send({ kind: 'release' }); },
                },
            });
            const { resources: [resource] } = await adapter.listResources();
            const started = await adapter.createCaptureAdapter(resource).start({
                streamId: 'stream', startRequest: { sourceId: resource.capture.sourceId,
                    authorization: { payload: { v: 2, viewerAccountId: 'guest',
                        personalSourceAdmission: { sourceId: resource.capture.sourceId } } } },
                startedAtMs: 2_000, expiresAtMs: 60_000, caps: {},
            });
            if (!started.ok) throw new Error(started.reasonCode);
            await send({ kind: 'attached' });
        `;
        const child = spawnTestProcess(process.execPath, [
            '--conditions=happier-source', '--import', pathToFileURL(join(cliRoot, '../../packages/cli-common/registerSourceRuntime.mjs')).href,
            '--input-type=module', '-e', source,
        ], { cwd: cliRoot, env: { ...process.env, TSX_TSCONFIG_PATH: resolveCliTsxTsconfigPath() },
            stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
        const closed = once(child, 'close');
        onTestFinished(async () => {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
            await closed;
        });
        const events: unknown[] = [];
        let providerNow = 2_000;
        let allocatedUntil: number | undefined;
        const providerLeaseDurationMs = 120_000;
        const occupied = () => allocatedUntil !== undefined && providerNow < allocatedUntil;
        let diagnostics = '';
        child.stderr?.setEncoding('utf8').on('data', chunk => { diagnostics += chunk; });
        const attached = new Promise<boolean>(resolve => child.on('message', message => {
            events.push(message);
            if (!message || typeof message !== 'object' || !('kind' in message)) return;
            if (message.kind === 'acquire') {
                const requestedMax = 'expiresAtMs' in message && typeof message.expiresAtMs === 'number'
                    ? message.expiresAtMs : Infinity;
                allocatedUntil = Math.min(requestedMax, providerNow + providerLeaseDurationMs);
            } else if (message.kind === 'release') allocatedUntil = undefined;
            else if (message.kind === 'attached') resolve(true);
        }));
        expect(await Promise.race([attached, closed.then(() => false)]), diagnostics).toBe(true);
        expect(occupied()).toBe(true);
        expect(child.kill('SIGKILL')).toBe(true);
        expect(await closed).toEqual([null, 'SIGKILL']);
        expect(events).toEqual([{ kind: 'acquire' }, { kind: 'attached' }]);
        providerNow = 2_000 + providerLeaseDurationMs - 1;
        expect(occupied()).toBe(true);
        providerNow += 1;
        expect(occupied()).toBe(false);
    });
});
